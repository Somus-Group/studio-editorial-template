import {env} from 'cloudflare:workers';
import {all, db, get, Problem, save, type RecordItem} from './store';
import {assertBufferPublicationEnabled, query, storedKey, verifyBuffer} from './buffer';
import {bufferQueueTarget, canSetPublicationTime, nextPublicationSlot, saoPauloDateTime} from './publication-policy';
import {automationEnabled, studioOrigin} from './runtime-policy';
import {cleanCaption} from './caption-policy';
import {instagramImageMetadata} from './instagram-disclosure';

const providerFields = 'id status dueAt sentAt channelId schedulingType externalLink';
type ProviderPost = {
  id: string;
  status: string;
  channelId: string;
  dueAt?: string;
  sentAt?: string;
  schedulingType?: string;
  externalLink?: string;
};

function assertEligible(post: RecordItem, records: RecordItem[]) {
  const d = post.data;
  if (!['feed', 'story'].includes(d.format) || !d.mediaUrl || !d.headline || (d.format === 'feed' && !d.caption)) {
    throw new Problem('A peça precisa de arte, texto e legenda de feed antes do envio.');
  }
  if (d.format === 'feed' && d.caption.length > 2200) throw new Problem('A legenda excede 2.200 caracteres.');
  if (d.memberId) {
    const member = records.find(row => row.kind === 'member' && row.id === d.memberId);
    const approvedState = d.status === 'approved' || (d.buffer?.id && canSetPublicationTime(d));
    if (!member?.data.active || !member.data.usageApproved || !d.approvedAt || !d.approvedBy || d.checks?.team !== true || !approvedState) {
      throw new Problem('A peça com equipe precisa da aprovação desta versão.', 409);
    }
  } else if (!canSetPublicationTime(d)) {
    throw new Problem('A peça ainda precisa receber a arte final e passar pela conferência editorial.', 409);
  }
}

async function verifyMedia(post: RecordItem, records: RecordItem[]) {
  const path = post.data.mediaUrl;
  const match = typeof path === 'string' && path.match(/^\/api\/media\/([a-z0-9-]+)$/i);
  const photo = match && records.find(row => row.id === match[1] && row.kind === 'photo'
    && row.data.postId === post.id && !row.data.memberId && row.data.view === 'creative');
  if (!photo || !photo.data.key || !/^image\/(png|jpeg|webp)$/i.test(photo.data.mime || '')) {
    throw new Problem('Use uma imagem do acervo da própria peça.');
  }
  const object = await env.BUCKET?.head(photo.data.key);
  if (!object?.size) throw new Problem('O arquivo da peça está indisponível no acervo.', 409);
  return studioOrigin() + path;
}

function studioStatus(post: ProviderPost) {
  if (post.status === 'draft') return 'draft';
  if (post.status === 'sent') return 'published';
  if (post.status === 'scheduled' && post.schedulingType === 'automatic') return 'scheduled';
  if (post.status === 'sending') return 'sending';
  return 'error';
}

async function recordConfirmation(row: RecordItem, post: ProviderPost, channelId: string, actor: string) {
  if (!post.id || post.channelId !== channelId) throw new Problem('O Buffer não confirmou o canal da publicação.', 502);
  const status = studioStatus(post);
  const at = status === 'draft' ? '' : post.sentAt || post.dueAt || row.data.plannedAt;
  return save(row.id, 'post', {
    ...row.data,
    status,
    plannedAt: at,
    buffer: {...row.data.buffer, id: post.id, channelId, status: post.status, dueAt: post.dueAt, sentAt: post.sentAt, link: post.externalLink, confirmedAt: new Date().toISOString(), error: status === 'error' ? 'Confira a publicação no Buffer.' : null},
  }, row.version, actor, status === 'published' ? 'Publicação confirmada pelo Buffer' : 'Retorno do Buffer registrado');
}

// Serialize allocation and submission per channel. A lease expiring is safe for a
// different post because the claimed post itself remains locked after ambiguity.
export async function acquireLease(id = 'buffer-publication-lease') {
  const holder = crypto.randomUUID();
  const now = Date.now();
  const result = await db().prepare(`INSERT INTO records(id,kind,data,version,updated_at)
    VALUES(?, 'lease', ?, 1, ?) ON CONFLICT(id) DO UPDATE SET data=excluded.data, updated_at=excluded.updated_at
    WHERE records.kind='lease' AND json_extract(records.data,'$.expires') < ?`)
    .bind(id, JSON.stringify({holder, expires: now + 90_000, deleted: true}), new Date(now).toISOString(), now).run();
  if (!result.meta.changes) throw new Problem('Outro envio está em andamento. Aguarde e confira a fila.', 409);
  return async () => db().prepare("DELETE FROM records WHERE id=? AND json_extract(data,'$.holder')=?").bind(id, holder).run();
}

export async function sendPublication(id: string, actor: string, options: {expectedVersion?: number; scheduledAt?: string; manual?: boolean} = {}) {
  assertBufferPublicationEnabled();
  const release = await acquireLease();
  try {
    const records = await all();
    const row = records.find(record => record.kind === 'post' && record.id === id);
    if (!row) throw new Problem('Peça não encontrada.', 404);
    row.data = {...row.data, caption:cleanCaption(row.data.caption || '')};
    if (row.data.buffer?.id && !options.scheduledAt) return row;
    if (row.data.status === 'sending') throw new Problem('Envio anterior sem confirmação. Confira no Buffer antes de repetir.', 409);
    if (row.data.status === 'published' || (row.data.status === 'scheduled' && !row.data.buffer?.id)) throw new Problem('A peça já tem confirmação de outro publicador.', 409);
    if (options.expectedVersion !== undefined && options.expectedVersion !== row.version) throw new Problem('A peça foi alterada. Atualize antes de enviar.', 409);
    assertEligible(row, records);
    const key = await storedKey();
    const connection = await verifyBuffer(actor, undefined, true);
    if (connection.status !== 'connected' || connection.queuePaused || !connection.channelId) throw new Problem('O canal do Instagram precisa estar conectado e com fila ativa.', 409);
    if (options.scheduledAt && row.data.buffer?.id) {
      return await scheduleBufferPost(row, key, connection, options.scheduledAt, actor, options.manual === true);
    }
    if (!options.manual && connection.queued >= bufferQueueTarget) throw new Problem('A fila já tem oito publicações.', 409);
    const url = await verifyMedia(row, records);
    const occupied = [...connection.queue.map((post: ProviderPost) => post.dueAt), ...records.filter(record => record.id !== id && record.kind === 'post' && ['sending','scheduled'].includes(record.data.status)).map(record => record.data.plannedAt)];
    const requestedAt = row.data.plannedAt;
    const plannedAt = options.scheduledAt || (requestedAt && Date.parse(requestedAt) > Date.now() + 5 * 60_000 && !occupied.some(date => Date.parse(date) === Date.parse(requestedAt)) ? requestedAt : nextPublicationSlot(row.data.format, occupied));
    if (row.data.daily && (Date.parse(plannedAt) !== Date.parse(row.data.daily.at) || Date.parse(plannedAt) <= Date.now() || occupied.some(date => Date.parse(date) === Date.parse(plannedAt)))) {
      throw new Problem('A vaga desta peça mudou. Confira a reposição diária antes de enviar.', 409);
    }
    const claimed = await save(id, 'post', {...row.data, status: 'sending', plannedAt, buffer: {attemptedAt: new Date().toISOString(), channelId: connection.channelId}}, row.version, actor, 'Envio ao Buffer iniciado');
    const input = {
      text: row.data.format === 'story' ? '' : cleanCaption(row.data.caption),
      channelId: connection.channelId,
      schedulingType: 'automatic',
      mode: 'customScheduled',
      dueAt: new Date(plannedAt).toISOString(),
      needsApproval: false,
      saveToDraft: false,
      aiAssisted: row.data.aiGenerated === true,
      metadata: {instagram: instagramImageMetadata(row.data.format)},
      assets: [{image: {url}}],
      source: 'Studio Editorial',
    };
    const response = await query(key, `mutation($input: CreatePostInput!) { createPost(input:$input) { ... on PostActionSuccess { post { ${providerFields} } } ... on MutationError { message } } }`, {input});
    const result = response?.createPost;
    if (result?.post?.id) {
      const confirmed = await recordConfirmation(claimed, result.post, connection.channelId, actor);
      if (options.scheduledAt) assertScheduled(result.post, options.scheduledAt);
      return confirmed;
    }
    if (typeof result?.message === 'string') {
      await save(id, 'post', {...row.data, buffer: {error: result.message.slice(0, 350)}}, claimed.version, actor, 'Buffer recusou a publicação');
      throw new Problem(result.message.slice(0, 350), 422);
    }
    throw new Problem('O Buffer não retornou confirmação. Confira a fila antes de tentar novamente.', 502);
  } finally {
    await release().catch(() => undefined);
  }
}

export async function schedulePublication(id: string, expectedVersion: unknown, localTime: unknown, actor: string) {
  if (typeof expectedVersion !== 'number' || !Number.isInteger(expectedVersion) || expectedVersion < 1) {
    throw new Problem('Atualize a peça antes de agendar.', 409);
  }
  const date = typeof localTime === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(localTime)
    ? new Date(`${localTime}:00-03:00`) : new Date(NaN);
  if (!Number.isFinite(date.getTime()) || saoPauloDateTime(date) !== localTime || date.getTime() <= Date.now()) {
    throw new Problem('Escolha uma data e um horário futuros em São Paulo.');
  }
  return sendPublication(id, actor, {expectedVersion, scheduledAt: date.toISOString(), manual: true});
}

function assertScheduled(post: ProviderPost, dueAt: string) {
  if (studioStatus(post) !== 'scheduled' || Date.parse(post.dueAt || '') !== Date.parse(dueAt)) {
    throw new Problem('O Buffer não confirmou a publicação automática no horário escolhido. Confira o estado da peça e tente novamente.', 409);
  }
}

async function scheduleBufferPost(row: RecordItem, key: string, connection: {channelId: string; queued: number}, dueAt: string, actor: string, manual: boolean) {
  const {id, channelId} = row.data.buffer;
  if (channelId !== connection.channelId) throw new Problem('A peça pertence a outro canal do Buffer.', 409);
  const current = (await query(key, `query($id:PostId!) { post(input:{id:$id}) { ${providerFields} } }`, {id}))?.post;
  if (!current || current.id !== id || current.channelId !== channelId) {
    throw new Problem('O Buffer não encontrou a peça no canal configurado.', 409);
  }
  if (studioStatus(current) === 'scheduled' && Date.parse(current.dueAt) === Date.parse(dueAt)) {
    if (row.data.status === 'scheduled' && Date.parse(row.data.plannedAt) === Date.parse(dueAt)) return row;
    return recordConfirmation(row, current, channelId, actor);
  }
  if (!['draft', 'scheduled'].includes(current.status)) {
    await recordConfirmation(row, current, channelId, actor);
    throw new Problem('O estado da peça mudou no Buffer. Confira o status atualizado.', 409);
  }
  if (current.status === 'draft' && !manual && connection.queued >= bufferQueueTarget) throw new Problem('A fila já tem oito publicações.', 409);
  const edit = `mutation($input:EditPostInput!) { editPost(input:$input) { ... on PostActionSuccess { post { ${providerFields} } } ... on MutationError { message } } }`;
  const input = {id, mode:'customScheduled', dueAt, schedulingType:'automatic', saveToDraft:false};
  let result = (await query(key, edit, {input}))?.editPost;
  if (!result?.post && /must have either text or media|instagram posts require a type/i.test(result?.message || '')) {
    // Some Buffer API versions validate Instagram edits against the whole input.
    const url = studioOrigin() + row.data.mediaUrl;
    result = (await query(key, edit, {input:{...input,
      text: row.data.format === 'story' ? '' : cleanCaption(row.data.caption),
      assets: [{image:{url}}],
      metadata:{instagram:instagramImageMetadata(row.data.format)},
    }}))?.editPost;
  }
  if (result?.post?.id !== id || result.post.channelId !== channelId) {
    throw new Problem(result?.message || 'O Buffer não confirmou o agendamento. Você pode tentar novamente.', 409);
  }
  const confirmed = await recordConfirmation(row, result.post, channelId, actor);
  assertScheduled(result.post, dueAt);
  return confirmed;
}

export async function refreshPublication(id: string, actor: string) {
  const row = await get(id);
  if (row?.kind !== 'post' || !row.data.buffer?.id) throw new Problem('A peça não tem ID confirmado no Buffer.', 404);
  const post = (await query(await storedKey(), `query($id:PostId!) { post(input:{id:$id}) { ${providerFields} } }`, {id: row.data.buffer.id}))?.post;
  if (!post || post.id !== row.data.buffer.id) throw new Problem('O Buffer não retornou a publicação.', 502);
  if (row.data.buffer.status === post.status && row.data.buffer.dueAt === post.dueAt && row.data.buffer.sentAt === post.sentAt) return row;
  return recordConfirmation(row, post, row.data.buffer.channelId, actor);
}

export async function cleanPendingCaptions(actor: string) {
  assertBufferPublicationEnabled();
  const candidates = (await all()).filter(row => row.kind === 'post' && row.data.status !== 'published'
    && typeof row.data.caption === 'string' && cleanCaption(row.data.caption) !== row.data.caption);
  const connection = candidates.some(row => row.data.buffer?.id) ? await verifyBuffer(actor, undefined, true) : null;
  const results: {id:string; status:string; error?:string}[] = [];
  for (const candidate of candidates) {
    const release = await acquireLease();
    try {
      const row = await get(candidate.id);
      if (!row || row.data.status === 'published') continue;
      let caption = cleanCaption(row.data.caption);
      if (!caption) throw new Problem('A legenda precisa ter conteúdo além do aviso.');
      if (row.data.buffer?.id) {
        if (connection?.status !== 'connected' || connection.channelId !== row.data.buffer.channelId) {
          throw new Problem('A peça pertence a outro canal do Buffer.', 409);
        }
        const key = await storedKey();
        const fields = `${providerFields} text assets { id source }`;
        const current = (await query(key, `query($id:PostId!) { post(input:{id:$id}) { ${fields} } }`, {id:row.data.buffer.id}))?.post;
        if (current?.id !== row.data.buffer.id || current.channelId !== row.data.buffer.channelId
          || !['scheduled', 'draft'].includes(current.status) || typeof current.text !== 'string') {
          throw new Problem('O estado da publicação mudou no Buffer.', 409);
        }
        caption = cleanCaption(current.text);
        if (!caption) throw new Problem('A legenda precisa ter conteúdo além do aviso.');
        let updated = current;
        if (caption !== current.text) {
          const input: Record<string, unknown> = {id:current.id, text:caption};
          const mutation = `mutation($input:EditPostInput!) { editPost(input:$input) { ... on PostActionSuccess { post { ${fields} } } ... on MutationError { message } } }`;
          let result = (await query(key, mutation, {input}))?.editPost;
          if (!result?.post && /instagram posts require a type|must have either text or media/i.test(result?.message || '')) {
            result = (await query(key, mutation, {input:{...input,
              metadata:{instagram:instagramImageMetadata(row.data.format)},
            }}))?.editPost;
          }
          if (!result?.post) throw new Problem(result?.message || 'O Buffer não confirmou a legenda.', 502);
          updated = result.post;
        }
        if (updated.id !== current.id || updated.channelId !== current.channelId
          || updated.text !== caption || updated.status !== current.status
          || updated.dueAt !== current.dueAt
          || JSON.stringify(updated.assets) !== JSON.stringify(current.assets)) {
          throw new Problem('O Buffer retornou uma alteração inesperada. Confira a peça.', 409);
        }
      }
      await save(row.id, 'post', {...row.data, caption}, row.version, actor, 'Aviso de produção retirado da legenda');
      results.push({id:row.id, status:'updated'});
    } catch (error) {
      results.push({id:candidate.id, status:'error', error:error instanceof Error?error.message:'Falha ao atualizar a legenda.'});
    } finally {
      await release().catch(() => undefined);
    }
  }
  return results;
}

export async function dispatchReady(row: RecordItem, actor: string) {
  if (!automationEnabled() || row.data.daily) return row;
  if (!['ready', 'approved'].includes(row.data.status)) return row;
  try {
    return await sendPublication(row.id, actor, {expectedVersion: row.version});
  } catch (error) {
    const current = await get(row.id) || row;
    // Keep the saved artwork and surface the provider error without replaying writes.
    return {...current, publicationNotice: error instanceof Error ? error.message : 'Não foi possível enviar ao Buffer.'};
  }
}

export async function unschedulePublication(id: string, actor: string) {
  assertBufferPublicationEnabled();
  const release = await acquireLease();
  try {
    const row = await get(id);
    const providerId = row?.data.buffer?.id;
    const channelId = row?.data.buffer?.channelId;
    if (row?.kind !== 'post' || !providerId || !channelId) {
      throw new Problem('Agendamento do Buffer não encontrado.', 404);
    }
    const connection = await verifyBuffer(actor, undefined, true);
    if (connection.status !== 'connected' || connection.channelId !== channelId) throw new Problem('A peça pertence a outro canal do Buffer.', 409);
    const key = await storedKey();
    const current = (await query(key, `query($id:PostId!) { post(input:{id:$id}) { ${providerFields} } }`, {id: providerId}))?.post;
    if (!current || current.id !== providerId || current.channelId !== channelId) {
      throw new Problem('Não foi possível confirmar a publicação no canal configurado.', 409);
    }
    let draft = current;
    if (current.status === 'scheduled') {
      const response = await query(key, `mutation($input: EditPostInput!) { editPost(input:$input) { ... on PostActionSuccess { post { ${providerFields} } } ... on MutationError { message } } }`, {input: {id: providerId, saveToDraft: true, text: row.data.format === 'story' ? '' : cleanCaption(row.data.caption), assets: [{image: {url: studioOrigin() + row.data.mediaUrl}}], metadata: {instagram: instagramImageMetadata(row.data.format)}}});
      draft = response?.editPost?.post;
      if (!draft) throw new Problem(response?.editPost?.message || 'O Buffer não confirmou o desagendamento.', 502);
    }
    if (draft.id !== providerId || draft.channelId !== channelId || draft.status !== 'draft') {
      throw new Problem('O Buffer não confirmou a conversão em rascunho.', 409);
    }
    if (row.data.status === 'draft' && row.data.buffer.status === 'draft') return row;
    return await save(id, 'post', {...row.data, status: 'draft', plannedAt: '', buffer: {...row.data.buffer, status: 'draft', dueAt: null, previousDueAt: row.data.plannedAt, confirmedAt: new Date().toISOString()}}, row.version, actor, 'Desagendado e preservado como rascunho no Buffer');
  } finally {
    await release().catch(() => undefined);
  }
}
