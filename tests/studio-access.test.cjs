const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const ts = require('typescript');
const env = {STUDIO_EDITOR_EMAILS:' owner@example.test ', BUCKET:{get:async()=>({body:new Uint8Array([137,80,78,71])})}};
let user = null, mutations = 0, checks = 0, reads = 0;
const record=(id,kind,data)=>({id,kind,data,version:1});
const records=[
 record('p','post',{title:'Public title',caption:'Public caption',headline:'Public headline',format:'feed',service:'trafego',status:'review',plannedAt:'',mediaUrl:'/api/media/art',memberId:'m',editorialVersion:'4.1',notes:'PRIVATE_NOTE',checks:{truth:true},approvedBy:'PRIVATE_EMAIL',buffer:{token:'PRIVATE_TOKEN'}}),
 record('m','member',{name:'Public name',role:'Public role',active:true,notes:'PRIVATE_MEMBER_NOTE',usageApproved:true}),
 record('official','photo',{memberId:'m',source:'https://example.test/assets/equipe/public.webp',url:'/acervo/public.webp',view:'retrato'}),
 record('original','photo',{memberId:'m',key:'private-original',url:'/api/media/original',view:'retrato',mime:'image/png'}),
 record('art','photo',{postId:'p',memberId:null,key:'art-key',url:'/api/media/art',view:'creative',mime:'image/png'}),
 record('prior','photo',{postId:'p',memberId:null,key:'prior-key',url:'/api/media/prior',view:'creative',mime:'image/png'}),
 record('request','request',{brief:'PRIVATE_BRIEF'}),
 record('integration-buffer','integration',{organizationId:'PRIVATE_ORG'}),
 record('deleted','post',{deleted:true,title:'PRIVATE_DELETED'}),
];
class Problem extends Error{constructor(message,status=400){super(message);this.status=status;}}
const store={Problem,all:async()=>{reads++;return records;},history:async()=>[{actor:'PRIVATE_EMAIL'}],mutate:async()=>{mutations++;return {saved:true};},get:async id=>records.find(r=>r.id===id&&!r.data.deleted),save:async()=>{mutations++;},angles:[]};
const modules={
 'cloudflare:workers':{env},
 'node:crypto':crypto,
 '@/app/studio-auth':{getStudioUser:async()=>user},
 '@/lib/store':store,
 '@/lib/buffer':{bufferStatus:async()=>{checks++;return {organizationId:'PRIVATE_ORG'};},verifyBuffer:async()=>{checks++;return {status:'connected'};}},
 '@/lib/editorial-daily.json':{version:'4.5'},
 '@/lib/feed-topics':{feedTopicIds:[]},
 '@/lib/publication':{},
 '@/lib/daily-refill':{},
 '@/lib/publication-policy':{publicationLocked:()=>false},
};
function load(file){const e={};const code=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;new Function('require','exports',code)(name=>{if(!(name in modules))throw new Error('Unexpected module '+name);return modules[name];},e);return e;}
const access=load('lib/studio-access.ts');modules['@/lib/studio-access']=access;
modules['@/lib/runtime-policy']=load('lib/runtime-policy.ts');
modules['@/lib/publication-policy'].canSetPublicationTime=load('lib/publication-policy.ts').canSetPublicationTime;
const studio=load('app/api/studio/route.ts'),buffer=load('app/api/buffer/route.ts'),upload=load('app/api/upload/route.ts'),media=load('app/api/media/[id]/route.ts'),mcp=load('app/mcp/route.ts');
const owner={userId:'site-owner',email:'owner@example.test',displayName:'Owner',fullName:null};
const guest={...owner,userId:'unrelated-user',email:'guest@example.test'};
const request=(path,body={},origin='https://studio.example.test',headers={})=>new Request('https://studio.example.test'+path,{method:'POST',headers:{origin,'Content-Type':'application/json',...headers},body:JSON.stringify(body)});
(async()=>{
 assert.equal(access.canEditStudio(null),false);assert.equal(access.canEditStudio(guest),false);assert.equal(access.canEditStudio(owner),true);assert.equal(access.isEditorEmail(' OWNER@example.test '),true);
 env.STUDIO_EDITOR_EMAILS='';assert.equal(access.canEditStudio(owner),false,'Missing allowlist fails closed');env.STUDIO_EDITOR_EMAILS='owner@example.test';
 for(const identity of [null,guest]){
  user=identity;
  const status=identity?403:401;
  const response=await studio.GET();
  assert.equal(response.status,status);
  assert.equal(response.headers.get('cache-control'),'private, no-store');
  assert.deepEqual(Object.keys(await response.json()),['error']);
  assert.equal((await studio.POST(request('/api/studio',{op:'save_member'}))).status,status);
  assert.equal((await upload.POST(request('/api/upload'))).status,status);
  assert.equal((await buffer.GET()).status,status);
  assert.equal((await buffer.POST(request('/api/buffer',{key:'test'}))).status,status);
  assert.equal((await buffer.POST(request('/api/buffer',{action:'schedule',id:'p',version:1,localTime:'2026-11-16T17:00'}))).status,status);
  const headers=identity?{'oai-authenticated-user-id':identity.userId,'oai-authenticated-user-email':identity.email}:{};
  assert.equal((await mcp.POST(request('/mcp',{method:'tools/call',params:{name:'update_editorial_draft',arguments:{}}},undefined,headers))).status,404);
 }
 assert.equal(mutations,0);assert.equal(reads,0,'Denied calls do not read workspace records');assert.equal(checks,0,'Denied calls do not reach Buffer');
 user=owner;
 const privateData=await (await studio.GET()).json();assert.equal(privateData.canEdit,true);assert.equal(privateData.records.length,records.length);
 assert.equal((await studio.POST(request('/api/studio',{},'https://evil.example.test'))).status,403);
 assert.equal((await buffer.POST(request('/api/buffer',{action:'schedule'},'https://evil.example.test'))).status,403);
 assert.equal((await studio.POST(request('/api/studio'))).status,200);assert.equal(mutations,1);
 assert.equal((await buffer.GET()).status,200);assert.equal((await buffer.POST(request('/api/buffer'))).status,200);assert.equal(checks,3);
 env.STUDIO_AUTOMATION_TOKEN=crypto.randomBytes(32).toString('base64url');
 const mcpRequest=headers=>request('/mcp',{method:'initialize'},undefined,headers);
 assert.equal((await mcp.POST(mcpRequest({'oai-authenticated-user-id':owner.userId,'oai-authenticated-user-email':owner.email}))).status,401);
 assert.equal((await mcp.POST(mcpRequest({authorization:'Bearer '+crypto.randomBytes(32).toString('base64url')}))).status,401);
 const discovery=await mcp.POST(mcpRequest({authorization:'Bearer '+env.STUDIO_AUTOMATION_TOKEN}));
 assert.equal(discovery.status,200);
 assert.equal((await discovery.json()).result.serverInfo.name,'studio-editorial');
 for(const identity of [null,guest]){
  user=identity;
  const getMedia=id=>media.GET(new Request('https://studio.example.test/api/media/'+id),{params:Promise.resolve({id})});
  const post=records[0].data;
  assert.equal((await getMedia('art')).status,404,'Creative under review requires admin access');
  post.status='ready';
  assert.equal((await getMedia('art')).status,404,'Team creative needs approval');
  post.approvedAt='2026-11-16T15:00:00Z';
  post.status='approved';
  delete env.STUDIO_BUFFER_PUBLISH_ENABLED;
  assert.equal((await getMedia('art')).status,404,'Unauthenticated media delivery is disabled by default');
  env.STUDIO_BUFFER_PUBLISH_ENABLED='true';
  assert.equal((await getMedia('art')).status,200,'Approved creative is available to Buffer');
  post.status='scheduled';
  assert.equal((await getMedia('art')).status,200,'Scheduled creative is available to Buffer');
  post.status='review';
  delete post.approvedAt;
  assert.equal((await getMedia('original')).status,404,'Reference original remains private');
  assert.equal((await getMedia('prior')).status,404,'Replaced creative is not public');
 }
 user=owner;assert.equal((await media.GET(new Request('https://studio.example.test/api/media/original'),{params:Promise.resolve({id:'original'})})).status,200);
 console.log('Passed: editor allowlist fails closed; private workspace; anonymous and guest API/MCP denial; CSRF; owner access; Buffer delivery vs private/replaced media.');
})().catch(e=>{console.error(e);process.exitCode=1;});
