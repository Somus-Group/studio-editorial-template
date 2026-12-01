import { env } from 'cloudflare:workers';
import {cleanCaption} from './caption-policy';
import editorial from './editorial-daily.json';
import {publicationLocked} from './publication-policy';
export type RecordItem = { id: string; kind: string; data: any; version: number };
export const angles = ['retrato','frente','esquerda','direita','corpo_inteiro','extra'];
export class Problem extends Error { constructor(message:string,public status=400){super(message);} }
export function db(){ if(!env.DB) throw new Problem('Banco de dados indisponível.',503); return env.DB; }
export async function all():Promise<RecordItem[]>{
 const result=await db().prepare('SELECT id,kind,data,version FROM records').all<any>();
 return result.results.map(row=>({...row,data:JSON.parse(row.data)})).filter(row=>!row.data.deleted);
}
export async function get(id:string){return (await all()).find(x=>x.id===id);}
export function str(v:unknown,max=200,required=false){if(typeof v!=='string'||v.length>max||(required&&!v.trim()))throw new Problem('Confira os campos obrigatórios e o tamanho do texto.');return v.trim();}
export function validDate(v:string){if(v && (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?[+-]\d{2}:\d{2}$/.test(v)||!Number.isFinite(Date.parse(v))))throw new Problem('Data inválida. Use o fuso de São Paulo.');return v;}
export async function save(id:string,kind:string,data:any,expected:number,actor:string,action:string){
 if(kind==='post'&&data.status!=='published'&&typeof data.caption==='string')data={...data,caption:cleanCaption(data.caption)};
 if(!Number.isInteger(expected)||expected<0)throw new Problem('Versão inválida.');const now=new Date().toISOString();
 const r=await db().prepare('INSERT INTO records(id,kind,data,version,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data,version=excluded.version,updated_at=excluded.updated_at WHERE records.version=? AND records.kind=?').bind(id,kind,JSON.stringify(data),expected+1,now,expected,kind).run();
 if(r.meta.changes!==1)throw new Problem('Este registro mudou em outra sessão. Atualize a página e tente novamente.',409);
 await db().prepare('INSERT INTO events(id,entity_id,action,actor,details,created_at) VALUES(?,?,?,?,?,?)').bind(crypto.randomUUID(),id,action,actor,JSON.stringify({version:expected+1}),now).run();
 return {id,kind,data,version:expected+1};
}
export async function mutate(input:any,actor:string){
 const op=str(input.op,60,true);const id=input.id?str(input.id,120,true):crypto.randomUUID();const old=await get(id);
 if(old && input.version!==old.version)throw new Problem('Registro atualizado em outra sessão. Atualize antes de salvar.',409);
 const version=old?.version??0;
 if(op==='save_member'){
  if(old&&old.kind!=='member')throw new Problem('Tipo de registro inválido.');const d=input.data||{};
  return save(id,'member',{...old?.data,name:str(d.name,100,true),role:str(d.role,120,true),topics:str(d.topics||'',1200),source:str(d.source||'',500),notes:str(d.notes||'',2000),usageApproved:d.usageApproved===true,active:d.active!==false},version,actor,'Cadastro da equipe atualizado');
 }
 if(op==='save_post'){
  if(old&&old.kind!=='post')throw new Problem('Tipo de registro inválido.');
  if((publicationLocked(old?.data.status) || old?.data.buffer?.id))throw new Problem('Peça já enviada ao publicador. Reconcilie a programação antes de alterar.',409);
  const d=input.data||{};const purpose=str(d.purpose||old?.data.purpose||'comercial',30,true);if(!['comercial','institucional','repertorio'].includes(purpose))throw new Problem('Finalidade editorial inválida.');const format=str(d.format,20,true);if(!['feed','story'].includes(format))throw new Problem('Formato inválido.');
  const memberId=str(d.memberId||'',120);if(memberId && (await get(memberId))?.kind!=='member')throw new Problem('Pessoa não encontrada.');
  const record={...old?.data,title:str(d.title,200,true),caption:str(d.caption||'',10000),headline:str(d.headline||'',1500),format,purpose,service:purpose==='comercial'?str(d.service||'conteudo',30):str(d.service||'',30),memberId,plannedAt:validDate(str(d.plannedAt||'',40)),notes:str(d.notes||'',3000),mediaUrl:old?.data.mediaUrl||'',editorialVersion:editorial.version,status:'review',checks:{},metricool:null,approvedAt:null};
  return save(id,'post',record,version,actor,old?'Peça editada; aprovação reiniciada':'Pauta criada');
 }
 if(op==='review_post'){
  if(!old||old.kind!=='post')throw new Problem('Peça não encontrada.',404);
  if((publicationLocked(old.data.status) || old.data.buffer?.id))throw new Problem('Peça já enviada ao publicador.',409);
  const status=input.status;if(!['approved','changes','review'].includes(status))throw new Problem('Status inválido.');const checks=input.checks||{};
  if(status==='approved'){
   if(!old.data.mediaUrl||!old.data.caption)throw new Problem('Adicione imagem e legenda antes de aprovar.');
   for(const key of ['clarity','offer','visual','truth'])if(checks[key]!==true)throw new Problem('Conclua os quatro critérios editoriais antes de aprovar.');
   if(old.data.memberId){const m=await get(old.data.memberId);if(!m?.data.active||!m.data.usageApproved||checks.team!==true)throw new Problem('Confira nome, cargo, função, retrato e autorização de uso da pessoa.');}
  }
  return save(id,'post',{...old.data,status,checks,reviewNote:str(input.note||'',2000),approvedAt:status==='approved'?new Date().toISOString():null,approvedBy:status==='approved'?actor:null},version,actor,status==='approved'?'Peça aprovada internamente':status==='changes'?'Ajustes solicitados':'Peça devolvida à revisão');
 }
 if(op==='save_photo'){
  if(!old||old.kind!=='photo')throw new Problem('Foto não encontrada.',404);const view=str(input.view,30,true);if(!angles.includes(view))throw new Problem('Ângulo inválido.');
  return save(id,'photo',{...old.data,view,preferred:input.preferred===true},version,actor,'Referência fotográfica atualizada');
 }
 if(op==='archive_photo'){
  if(!old||old.kind!=='photo')throw new Problem('Foto não encontrada.',404);
  return save(id,'photo',{...old.data,deleted:true},version,actor,'Foto retirada das referências');
 }
 if(op==='request_generation'){
  const post=await get(str(input.postId,120,true));if(!post||post.kind!=='post')throw new Problem('Pauta não encontrada.',404);
  const refs=(input.photoIds||[]) as string[];if(!Array.isArray(refs)||refs.length>5)throw new Problem('Selecione até cinco referências.');
  if(post.data.memberId){const m=await get(post.data.memberId);if(!m?.data.usageApproved||!m.data.active)throw new Problem('Autorize o uso das fotos e ative a pessoa antes de solicitar.');if(!refs.length)throw new Problem('Escolha ao menos uma referência da pessoa.');for(const ref of refs){const p=await get(ref);if(p?.kind!=='photo'||p.data.memberId!==m.id)throw new Problem('Referência não pertence à pessoa da pauta.');}}
  const pending=(await all()).find(x=>x.kind==='request'&&x.data.postId===post.id&&x.data.status==='pending');if(pending)return pending;
  return save(crypto.randomUUID(),'request',{postId:post.id,postVersion:post.version,memberId:post.data.memberId,photoIds:refs,status:'pending',brief:str(input.brief||'',3000),createdAt:new Date().toISOString()},0,actor,'Solicitação de criação registrada; execução pendente');
 }
 throw new Problem('Ação desconhecida.');
}
export async function history(){return (await db().prepare('SELECT * FROM events ORDER BY created_at DESC LIMIT 100').all()).results;}
