const assert=require('node:assert/strict');
const fs=require('node:fs');
const ts=require('typescript');
const {webcrypto}=require('node:crypto');
const code=ts.transpileModule(fs.readFileSync('lib/buffer.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
let saved,encrypted,mode='ok',calls=[];
class Problem extends Error{constructor(message,status=400){super(message);this.status=status;}}
const db={prepare(sql){
  return {bind(...args){
    return {first:async()=>encrypted?{encrypted}:null,run:async()=>{encrypted=args[1];return {meta:{changes:1}};}};
  }};
}};
const store={Problem,db:()=>db,get:async()=>saved,save:async(id,kind,data,version)=>{saved={id,kind,data,version:version+1};return saved;}};
const env={
  INTEGRATION_ENCRYPTION_KEY: 'a'.repeat(64),
  STUDIO_INSTAGRAM_PROFILE: 'editorial.teste',
};
const runtimePolicy={
  bufferPublicationEnabled: () => false,
  automationEnabled: () => false,
};
const fakeFetch=async(url,options)=>{assert.equal(url,'https://api.buffer.com');const {query}=JSON.parse(options.body);assert(!query.includes('mutation'));calls.push(query);if(mode==='failure')return new Response('{}',{status:401});if(query.includes('account {'))return Response.json({data:{account:{organizations:[{id:'org'}]}}});if(query.includes('channels(input'))return Response.json({data:{channels:[{id:'channel',name:mode==='other'?'other.account':'editorial.teste',service:'instagram',isDisconnected:false,isQueuePaused:false}]}});return Response.json({data:{posts:{edges:[{node:{id:'post',status:'scheduled',dueAt:'2026-11-01T12:00:00Z'}}],pageInfo:{hasNextPage:false}}}});};
const exportsObject={};new Function('require','exports','crypto','fetch',code)(name=>name==='cloudflare:workers'?{env}:name==='./runtime-policy'?runtimePolicy:name==='./publication-policy'?{bufferQueueTarget:8,dailyCadence:'2 feeds por dia'}:store,exportsObject,webcrypto,fakeFetch);
(async()=>{
 const key='test-secret-buffer-key-that-is-not-real';
 const targetProfile = env.STUDIO_INSTAGRAM_PROFILE;
 delete env.STUDIO_INSTAGRAM_PROFILE;
 try {
  await assert.rejects(exportsObject.verifyBuffer('test', key), /perfil de Instagram da nova operação/);
  assert.equal(calls.length, 0, 'Missing clone profile cannot contact Buffer');
  assert.equal(encrypted, undefined, 'No API key is persisted before the clone profile is configured');
 } finally {
  env.STUDIO_INSTAGRAM_PROFILE = targetProfile;
 }
 assert.throws(() => exportsObject.assertBufferPublicationEnabled(), Problem);
 const initial = await exportsObject.bufferStatus();
 assert.equal(initial.publishingEnabled, false);
 assert.equal(initial.automationActive, false);
 const result=await exportsObject.verifyBuffer('test',key);assert.equal(result.status,'connected');assert.equal(result.queued,1);assert.equal(result.automationActive,false);assert(!encrypted.includes(key));assert(!JSON.stringify(saved).includes(key));assert.equal(calls.length,3);
 saved.data.checkedAt='2020-01-01T00:00:00Z';await exportsObject.verifyBuffer('test');assert.equal(calls.length,6);
 await exportsObject.verifyBuffer('test');assert.equal(calls.length,6,'Repeated verification must respect cache');
 const priorCipher=encrypted;mode='failure';await assert.rejects(exportsObject.verifyBuffer('test','invalid-key-which-must-never-be-stored'));assert.equal(encrypted,priorCipher,'Invalid key must not replace valid key');
 mode='other';const other=await exportsObject.verifyBuffer('test',key);assert.equal(other.status,'channel_pending');assert.equal(other.queued,null);
 assert(!JSON.stringify(await exportsObject.bufferStatus()).includes(key));
 console.log('Passed: API-only reads, exact profile, queue count, encrypted storage, decryption, cache, invalid-key preservation, secret exclusion.');
})().catch(e=>{console.error(e);process.exitCode=1;});
