const assert = require('node:assert/strict');
const fs = require('node:fs');
const {test} = require('node:test');
const ts = require('typescript');

function load(file, modules = {}) {
  const exports = {};
  const {outputText} = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022},
  });
  new Function('require', 'exports', outputText)(name => modules[name], exports);
  return exports;
}

const policy = load('lib/publication-policy.ts');
const env = {};
const runtimePolicy = {studioOrigin: () => 'https://editorial.example', automationEnabled: () => false};
const visualPolicy = load('lib/feed-visual-policy.ts', {'cloudflare:workers': {env}, './runtime-policy': runtimePolicy});
const {feedSignature} = visualPolicy;
const topics = load('lib/feed-topics.ts', {'./publication-policy':policy});
const {dailyFeedSlots} = load('lib/daily-refill.ts', {'./publication-policy':policy, './runtime-policy':runtimePolicy, './feed-topics':topics, './feed-visual-policy':visualPolicy});

test('fills open slots and preserves the theme of each scheduled day', () => {
  const now = new Date('2026-05-04T17:45:00Z');
  const queue = [
    {id:'crm', dueAt:'2026-05-04T21:00:00Z'},
    {id:'marca', dueAt:'2026-05-05T15:00:00Z'},
    {id:'arquitetura', dueAt:'2026-05-07T15:00:00Z'},
  ];
  const records = [{id:'crm', kind:'post', data:{service:'crm', format:'feed', buffer:{id:'crm'}}}, {id:'marca', kind:'post', data:{purpose:'institucional', format:'feed', buffer:{id:'marca'}}}];
  const results = dailyFeedSlots(queue, records, now);
  assert.deepEqual(results.map(slot => slot.id), ['daily-2026-05-05-gancho', 'daily-2026-05-06-respiro']);
  assert.deepEqual(results[0].avoidTopics, ['marca']);
});

test('reserves both weekend slots and leaves unconfirmed sends alone', () => {
  const now = new Date('2026-05-08T21:30:00Z');
  const slots = dailyFeedSlots([], [], now);
  assert.deepEqual(slots.map(slot => slot.at), ['2026-05-09T12:00:00-03:00', '2026-05-09T18:00:00-03:00']);
  const sending = [{id:slots[0].id, kind:'post', data:{status:'sending'}}];
  assert(!dailyFeedSlots([], sending, now).some(slot => slot.id === slots[0].id));
});

test('keeps signatures off until configured and then spaces them by ten feed slots', () => {
  assert.equal(feedSignature('2027-01-05T18:00:00-03:00'), 'sem assinatura');
  env.STUDIO_SIGNATURE_START = '2027-01-05T18:00:00-03:00';
  try {
    const start = Date.parse('2027-01-01T12:00:00-03:00');
    for (let block = 0; block < 3; block++) {
      const signed = [];
      for (let slot = 0; slot < 10; slot++) {
        const at = new Date(start + (block * 5 + Math.floor(slot / 2)) * 86_400_000 + (slot % 2) * 21_600_000);
        if (feedSignature(at.toISOString()) === 'monograma') signed.push(slot + 1);
      }
      assert.deepEqual(signed, [10]);
    }
    assert.equal(feedSignature('2026-12-31T18:00:00-03:00'), 'sem assinatura');
  } finally {
    delete env.STUDIO_SIGNATURE_START;
  }
});

test('treats Instagram content and content planning as the same subject in nearby hooks', () => {
  const planned = (id,date,role,topic) => ({id, kind:'post', data:{format:'feed',status:'scheduled',plannedAt:`${date}T${policy.dailyFeedTimes[role]}:00-03:00`,daily:{role,topic}}});
  const rows = [planned('17','2026-05-05','gancho','trafego'),planned('18-noon','2026-05-06','respiro','ia'),planned('19','2026-05-07','gancho','estrategia')];
  const slot = {id:'18',date:'2026-05-06',role:'gancho',at:'2026-05-06T18:00:00-03:00',avoidTopics:[]};
  const plan = topics.topicPlan(slot, rows);
  assert(plan.avoidTopics.includes('conteudo'));
  assert(plan.avoidTopics.includes('estrategia'));
  assert(plan.avoidTopics.includes('trafego'));
  assert(plan.avoidTopics.includes('ia'));
  assert(plan.recommendedTopics.some(topic=>topic.id==='mensuracao'));
});
