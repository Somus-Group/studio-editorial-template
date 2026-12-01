const assert = require('node:assert/strict');
const fs = require('node:fs');
const {test} = require('node:test');
const ts = require('typescript');

function load(file, dependencies = {}) {
  const output = {};
  const {outputText} = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022},
  });
  new Function('require', 'exports', outputText)(name => dependencies[name], output);
  return output;
}

const policy = load('lib/publication-policy.ts');
const captions = load('lib/caption-policy.ts');
const disclosure = load('lib/instagram-disclosure.ts');
const studioOrigin = 'https://editorial.example';
const runtimePolicy = {
  studioOrigin: () => studioOrigin,
  automationEnabled: () => true,
  bufferPublicationEnabled: () => true,
};

test('schedules the existing Instagram draft at the exact São Paulo time', async () => {
  const id = 'local-editorial-post';
  const dueAt = new Date(Math.ceil((Date.now() + 86400000) / 60000) * 60000);
  const localTime = policy.saoPauloDateTime(dueAt);
  const draft = {id: 'provider-draft', channelId: 'editorial-channel', status: 'draft'};
  let row = {id, kind: 'post', version: 4, data: {status: 'draft', format: 'feed', headline: 'Acompanhe cada proposta', caption: 'Legenda', mediaUrl: '/api/media/example-image', buffer: draft}};
  let provider = draft;
  const edits = [];
  const connection = {status: 'connected', channelId: 'editorial-channel', queued: 3};
  const store = {
    all: async () => [row],
    db: () => ({prepare: () => ({bind: () => ({run: async () => ({meta: {changes: 1}})})})}),
    Problem: Error,
    save: async (id, kind, data, version) => (row = {id, kind, data, version: version + 1}),
  };
  const buffer = {
    assertBufferPublicationEnabled: () => {},
    storedKey: async () => 'fake-key',
    verifyBuffer: async () => connection,
    query: async (_key, query, {input}) => {
      if (query.includes('query(')) return {post: provider};
      assert.match(query, /editPost\(input:/);
      edits.push(input);
      if (!input.assets) return {editPost: {message: 'Post must have either text or media'}};
      provider = {...draft, dueAt: input.dueAt, status: 'scheduled', schedulingType: 'automatic'};
      return {editPost: {post: provider}};
    },
  };
  const {schedulePublication, sendPublication} = load('lib/publication.ts', {'./store': store, './buffer': buffer, './publication-policy': policy, './caption-policy':captions,'./runtime-policy':runtimePolicy,'./instagram-disclosure':disclosure});

  await assert.rejects(schedulePublication(id, 4, '2026-02-30T17:00', 'Owner'), /horário futuros/);
  await assert.rejects(schedulePublication(id, 3, localTime, 'Owner'), /peça foi alterada/);
  row.data.memberId = 'unapproved';
  await assert.rejects(schedulePublication(id, 4, localTime, 'Owner'), /aprovação/);
  delete row.data.memberId;
  assert.equal(edits.length, 0);
  connection.queued = 8;
  await assert.rejects(sendPublication(id, 'Owner', {expectedVersion: 4, scheduledAt: dueAt.toISOString()}), /oito publicações/);

  const scheduled = await schedulePublication(id, 4, localTime, 'Owner');
  assert.equal(scheduled.data.status, 'scheduled');
  assert.equal(scheduled.data.buffer.id, draft.id);
  assert.equal(scheduled.data.plannedAt, dueAt.toISOString());
  assert.deepEqual(edits[0], {id: draft.id, mode: 'customScheduled', schedulingType: 'automatic', saveToDraft: false, dueAt: dueAt.toISOString()});
  assert.equal(edits[1].text, 'Legenda');
  assert.equal(edits[1].metadata.instagram.type, 'post');
  assert.equal(edits[1].assets[0].image.url, `${studioOrigin}/api/media/example-image`);

  await schedulePublication(id, scheduled.version, localTime, 'Owner');
  assert.equal(edits.length, 2, 'A confirmed time is not sent again');
});

test('removes production credits and retains service content about AI', () => {
  const content = 'A IA recebe as primeiras mensagens.\n\nA equipe organiza esse atendimento.';
  for (const notice of [
    'Imagem conceitual gerada com IA.',
    'Cena conceitual criada com IA.',
    'Cena conceitual gerada com IA; não representa um cliente real.',
    'Estudo visual conceitual criado com IA.',
  ]) assert.equal(captions.cleanCaption(content + '\n\n' + notice), content);
  assert.equal(captions.cleanCaption(content), content);
});

test('cleans pending provider captions using live text, keeping artwork and schedule', async () => {
  const dueAt = '2026-12-20T21:00:00Z';
  let row = {id:'draft',kind:'post',version:1,data:{
    status:'scheduled',caption:'Legenda antiga.\n\nImagem conceitual gerada com IA.',
    buffer:{id:'provider',channelId:'editorial-channel'},plannedAt:dueAt,
  }};
  const published = {id:'published',kind:'post',data:{status:'published',caption:row.data.caption}};
  let provider = {id:'provider',channelId:'editorial-channel',status:'scheduled',dueAt,text:'Legenda editada pela equipe.\n\nImagem conceitual gerada com IA.',assets:[{id:'art',source:'https://image.test/art.jpg'}]};
  let edits = 0;
  const store = {
    all:async()=>[row,published], get:async()=>row,
    db:()=>({prepare:()=>({bind:()=>({run:async()=>({meta:{changes:1}})})})}),
    Problem:Error,
    save:async(id,kind,data,version)=>(row={id,kind,data,version:version+1}),
  };
  const buffer = {
    assertBufferPublicationEnabled: () => {},
    storedKey:async()=>'test',
    verifyBuffer:async()=>({status:'connected',channelId:'editorial-channel'}),
    query:async(_key, query, vars)=>{
      if(query.startsWith('query')) return {post:provider};
      assert.deepEqual(vars.input,{id:'provider',text:'Legenda editada pela equipe.'});
      edits++;
      provider={...provider,text:vars.input.text};
      return {editPost:{post:provider}};
    },
  };
  const {cleanPendingCaptions} = load('lib/publication.ts', {'./store':store,'./buffer':buffer,'./publication-policy':policy,'./caption-policy':captions,'./runtime-policy':runtimePolicy,'./instagram-disclosure':disclosure});
  const results = await cleanPendingCaptions('Owner');
  assert.deepEqual(results,[{id:'draft',status:'updated'}]);
  assert.equal(row.data.caption,'Legenda editada pela equipe.');
  assert.equal(row.data.plannedAt,dueAt);
  assert.equal(provider.assets[0].id,'art');
  assert.equal(published.data.caption.endsWith('Imagem conceitual gerada com IA.'),true);
  assert.deepEqual(await cleanPendingCaptions('Owner'),[]);
  assert.equal(edits,1);
});
