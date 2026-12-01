import {env} from 'cloudflare:workers';
import {assertBufferPublicationEnabled, verifyBuffer} from './buffer';
import {acquireLease, refreshPublication, sendPublication} from './publication';
import {bufferQueueTarget, dailyFeedTimes, saoPauloDateTime, type DailyRole} from './publication-policy';
import {all, get, Problem, save, str, type RecordItem} from './store';
import {automationEnabled, studioOrigin} from './runtime-policy';
import editorial from './editorial-daily.json';
import {feedSignature, monogramUrl, sceneFamilies} from './feed-visual-policy';
import {feedTopics, isFeedTopic, knownFeedTopic, topicPlan} from './feed-topics';

type QueuePost = {id: string; dueAt: string; status: string};
type Slot = {id: string; date: string; role: DailyRole; at: string; avoidTopics: string[]};
type Batch = {id: string; slots: Slot[]; completedAt?: string};
const batchKey = 'daily-feed-batch';
const finishedStatuses = ['scheduled', 'published'];
const maxImageBytes = 5 * 1024 * 1024;

function assertRefillEnabled() {
  if (!automationEnabled()) throw new Problem('A reposição automática está desativada.', 409);
  assertBufferPublicationEnabled();
}

export function dailyFeedSlots(queue: QueuePost[], records: RecordItem[], now = new Date()): Slot[] {
  const postsByProviderId = new Map(records.filter(row => row.kind === 'post' && row.data.buffer?.id).map(row => [row.data.buffer.id, row]));
  const date = new Date(`${saoPauloDateTime(now).slice(0, 10)}T12:00:00Z`);
  const results: Slot[] = [];
  for (let offset = 0; offset < 14 && results.length < 2; offset++, date.setUTCDate(date.getUTCDate() + 1)) {
    const day = date.toISOString().slice(0, 10);
    const sameDay = queue.filter(post => Date.parse(post.dueAt) && saoPauloDateTime(new Date(post.dueAt)).startsWith(day));
    const existing = sameDay.filter(post => postsByProviderId.get(post.id)?.data.format !== 'story');
    const sent = records.filter(post => post.kind === 'post' && post.data.status === 'published' && post.data.format === 'feed'
      && Number.isFinite(Date.parse(post.data.plannedAt)) && saoPauloDateTime(new Date(post.data.plannedAt)).startsWith(day));
    const topics = [...existing.map(post => knownFeedTopic(postsByProviderId.get(post.id))), ...sent.map(knownFeedTopic)];
    if (topics.length >= 2 || topics.some(topic => !topic)) continue;
    for (const role of ['respiro', 'gancho'] as const) {
      const at = `${day}T${dailyFeedTimes[role]}:00-03:00`;
      if (Date.parse(at) <= now.getTime() + 30 * 60_000 || sameDay.some(post => Date.parse(post.dueAt) === Date.parse(at))) continue;
      const id = `daily-${day}-${role}`;
      const previous = records.find(post => post.id === id);
      if (previous?.data.buffer?.id || ['sending', 'published'].includes(previous?.data.status)) continue;
      results.push({id, date: day, role, at, avoidTopics: topics});
      if (results.length === 2 || topics.length) break;
    }
  }
  return results;
}

function withDeadline(batch: Batch, rows: RecordItem[]) {
  return batch.slots.filter(slot => {
    const post = rows.find(row => row.id === slot.id);
    return !post?.data.buffer?.id && Date.parse(slot.at) > Date.now();
  });
}

function needsSignatureUpdate(post: RecordItem | undefined, at: string) {
  return Boolean(post?.data.visual && ['draft', 'ready'].includes(post.data.status)
    && post.data.visual.signature !== feedSignature(at));
}

function nearbySceneFamilies(slot: Slot, rows: RecordItem[]) {
  const at = Date.parse(slot.at);
  const neighbors = rows.filter(row => row.kind === 'post' && row.id !== slot.id && row.data.visual?.family
    && ['draft', 'ready', 'scheduled', 'published'].includes(row.data.status));
  const ordered = neighbors.sort((a,b) => Date.parse(a.data.plannedAt) - Date.parse(b.data.plannedAt));
  const before = ordered.filter(row => Date.parse(row.data.plannedAt) <= at).slice(-2);
  const after = ordered.filter(row => Date.parse(row.data.plannedAt) > at).slice(0, 2);
  return [...new Set([...before, ...after].map(row => String(row.data.visual.family)))];
}

export async function planDailyRefill(actor: string) {
  assertRefillEnabled();
  const release = await acquireLease('daily-refill-lease');
  try {
    const connection = await verifyBuffer(actor, undefined, true);
    if (connection.status !== 'connected' || connection.queuePaused || !Array.isArray(connection.queue)) {
      throw new Problem('O canal do Instagram precisa estar conectado e com fila ativa.', 409);
    }
    const rows = await all();
    const recentDue = Date.now() - 24 * 60 * 60_000;
    for (const post of rows.filter(row => row.kind === 'post' && row.data.buffer?.id && ['scheduled', 'sending'].includes(row.data.status)
      && Date.parse(row.data.plannedAt) > recentDue && Date.parse(row.data.plannedAt) <= Date.now()).slice(0, 4)) {
      const confirmed = await refreshPublication(post.id, actor).catch(() => null);
      if (confirmed) rows[rows.indexOf(post)] = confirmed;
    }
    const previous = rows.find(row => row.id === batchKey);
    let batch: Batch | undefined = previous?.data;
    let missing = batch && !batch.completedAt ? withDeadline(batch, rows) : [];
    const available = Math.max(0, bufferQueueTarget - connection.queue.length);
    if (missing.length === 0 && available >= 2) {
      const slots = dailyFeedSlots(connection.queue, rows);
      if (slots.length === 2) {
        batch = {id: crypto.randomUUID(), slots};
        await save(batchKey, 'workflow', batch, previous?.version || 0, actor, 'Próxima dupla de feed reservada');
        missing = slots;
      }
    }
    const actionable = Boolean(batch && missing.length && available >= missing.length);
    return {
      queued: connection.queue.length, available, target: bufferQueueTarget, checkedAt: connection.checkedAt,
      editorial: {
        version:editorial.version, signature:editorial.signature, backgrounds:editorial.backgrounds,
        topics:editorial.topicRotation, slots:editorial.slots, references:editorial.references, captionPolicy:editorial.checks, monogramUrl:monogramUrl(), sceneFamilies,
        hookReferenceImages:[],
      },
      batchId: actionable ? batch!.id : null,
      slots: actionable ? batch!.slots.map(slot => {
        const post = rows.find(row => row.id === slot.id);
        const current = needsSignatureUpdate(post, slot.at) ? undefined : post;
        return {...slot, ...topicPlan(slot, rows), signature:feedSignature(slot.at), avoidSceneFamilies:nearbySceneFamilies(slot, rows), status: current?.data.status || 'not_started', topic: current?.data.daily?.topic, visual:current?.data.visual, hasArt: !!current?.data.mediaUrl, brief: current?.data.daily?.brief, title: current?.data.title, headline: current?.data.headline, caption: current?.data.caption};
      }) : [],
      recent: rows.filter(row => row.kind === 'post' && row.data.headline && (row.data.buffer?.id || row.data.daily)).sort((a,b) => Date.parse(b.data.plannedAt || '1970-01-01') - Date.parse(a.data.plannedAt || '1970-01-01')).slice(0,12).map(row => ({title: row.data.title, headline: row.data.headline, topic: knownFeedTopic(row), visual:row.data.visual, at: row.data.plannedAt})),
    };
  } finally {
    await release().catch(() => undefined);
  }
}

async function activeBatch(batchId: string): Promise<Omit<RecordItem, 'data'> & {data: Batch}> {
  const row = await get(batchKey);
  if (!row || row.data.id !== batchId || row.data.completedAt) throw new Problem('Consulte a reposição diária antes de continuar.', 409);
  return row;
}

async function digest(value: string) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function prepareDailyArt(input: Record<string, unknown>, actor: string) {
  assertRefillEnabled();
  const release = await acquireLease('daily-refill-lease');
  try {
    const batch = await activeBatch(str(input.batch_id, 64, true));
    const slot = batch.data.slots.find(item => item.id === input.slot_id);
    if (!slot || Date.parse(slot.at) <= Date.now()) throw new Problem('A vaga já venceu ou pertence a outra dupla.', 409);
    const rows = await all();
    const post = rows.find(row => row.id === slot.id);
    if ((post?.data.mediaUrl && !needsSignatureUpdate(post, slot.at)) || post?.data.buffer?.id || post?.data.status === 'sending') throw new Problem('A arte já foi recebida. Reuse a peça registrada.', 409);
    const topic = str(input.topic, 20, true);
    if (!isFeedTopic(topic) || topicPlan(slot, rows).avoidTopics.some(excluded => excluded === topic) || (topic === 'arquitetura' && slot.role === 'gancho')) {
      throw new Problem('Escolha uma das pautas sugeridas para variar o assunto do dia e dos ganchos vizinhos.');
    }
    const purpose = str(input.purpose, 20, true);
    if (slot.role === 'gancho' ? purpose !== 'comercial' : !['repertorio', 'institucional'].includes(purpose)) {
      throw new Problem('Associe o gancho a uma entrega e o respiro a repertório ou posicionamento.');
    }
    const signature = feedSignature(slot.at);
    const family = str(input.scene_family || '', 40, true);
    if (input.signature !== signature || !(sceneFamilies as readonly string[]).includes(family) || nearbySceneFamilies(slot, rows).includes(family)) {
      throw new Problem(`Use a assinatura prevista (${signature}) e uma família de fundo diferente das vizinhas.`);
    }
    const token = crypto.randomUUID() + crypto.randomUUID();
    const grant = {hash: await digest(token), expires: Date.now() + 30 * 60_000, actor};
    await save(slot.id, 'post', {
      title: str(input.title, 180, true), headline: str(input.headline, 180, true), caption: str(input.caption, 2200, true),
      format: 'feed', purpose, service: feedTopics[topic].service, memberId: '',
      editorialVersion: editorial.version, status: 'draft', plannedAt: slot.at, mediaUrl: '', aiGenerated: true,
      visual: {signature, family, scene:str(input.scene_description, 400, true)},
      daily: {at: slot.at, date: slot.date, role: slot.role, topic, brief: str(input.image_prompt, 3500, true)}, grant,
    }, post?.version || 0, actor, 'Criativo da dupla diária preparado');
    return {id: slot.id, uploadUrl: `${studioOrigin()}/api/daily-art/${slot.id}`, token, expiresInMinutes: 30};
  } finally {
    await release().catch(() => undefined);
  }
}

export async function receiveDailyArt(id: string, request: Request) {
  assertRefillEnabled();
  const token = request.headers.get('authorization')?.match(/^Bearer ([a-f0-9-]{72})$/)?.[1];
  const post = token && await get(id);
  const grant = post && post.data.grant;
  if (!post || !grant || grant.expires <= Date.now() || await digest(token!) !== grant.hash) throw new Problem('Autorização de envio inválida ou expirada.', 403);
  if (needsSignatureUpdate(post, post.data.daily.at)) throw new Problem('A cadência da assinatura mudou. Prepare a arte novamente.', 409);
  if (!env.BUCKET) throw new Problem('Acervo indisponível.', 503);
  const evidence = str(request.headers.get('x-editorial-check'), 900, true);
  const size = Number(request.headers.get('content-length'));
  if (!Number.isInteger(size) || size < 4 || size > maxImageBytes) throw new Problem('Envie um JPEG de até 5 MB.', 413);
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.length !== size || bytes[0] !== 255 || bytes[1] !== 216 || bytes[2] !== 255) throw new Problem('A arte final precisa estar em JPEG.');
  const photoId = crypto.randomUUID();
  const key = `uploads/${photoId}`;
  const url = `/api/media/${photoId}`;
  await env.BUCKET.put(key, bytes, {httpMetadata: {contentType: 'image/jpeg'}});
  try {
    await save(photoId, 'photo', {key, mime:'image/jpeg', url, postId:id, memberId:null, view:'creative', name:'Criativo diário'}, 0, grant.actor, 'Imagem diária recebida');
    const saved = await save(id, 'post', {...post.data, grant:null, status:'ready', mediaUrl:url, daily:{...post.data.daily, evidence}}, post.version, grant.actor, 'Arte diária conferida');
    return {id, status: saved.data.status, mediaUrl: url};
  } catch (error) {
    if ((await get(id))?.data.mediaUrl !== url) await env.BUCKET.delete(key);
    throw error;
  }
}

export async function publishDailyRefill(batchId: string, actor: string) {
  assertRefillEnabled();
  const release = await acquireLease('daily-refill-lease');
  try {
    const batch = await activeBatch(batchId);
    const rows = await all();
    const jobs = batch.data.slots.map(slot => ({slot, row: rows.find(row => row.id === slot.id)}));
    if (jobs.some(({slot, row}) => Date.parse(slot.at) > Date.now() && needsSignatureUpdate(row, slot.at))) {
      throw new Problem('A cadência da assinatura mudou. Prepare novamente a arte afetada.', 409);
    }
    if (jobs.some(({slot, row}) => Date.parse(slot.at) > Date.now() && (!row || (!finishedStatuses.includes(row.data.status) && (row.data.status !== 'ready' || !row.data.daily?.evidence))))) {
      throw new Problem('A dupla precisa ter as artes finais conferidas antes do envio.', 409);
    }
    if (jobs.some(({slot, row}) => row?.data.status === 'ready' && row.data.editorialVersion === editorial.version && topicPlan(slot, rows).avoidTopics.some(topic=>topic===row.data.daily.topic))) {
      throw new Problem('Dois assuntos ficaram próximos demais. Revise a pauta antes de agendar a dupla.', 409);
    }
    const results = [];
    for (const {slot, row} of jobs) {
      if (!row || Date.parse(slot.at) <= Date.now()) continue;
      const saved = finishedStatuses.includes(row.data.status) ? row : await sendPublication(row.id, actor, {expectedVersion:row.version, scheduledAt:slot.at});
      results.push({id:saved.id, status:saved.data.status, bufferId:saved.data.buffer?.id, at:saved.data.plannedAt});
    }
    await save(batch.id, 'workflow', {...batch.data, completedAt:new Date().toISOString()}, batch.version, actor, 'Dupla diária conferida no Buffer');
    return results;
  } finally {
    await release().catch(() => undefined);
  }
}
