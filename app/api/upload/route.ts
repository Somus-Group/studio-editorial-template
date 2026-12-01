import { env } from 'cloudflare:workers';
import { getStudioUser } from '@/app/studio-auth';
import { angles, get, Problem, save } from '@/lib/store';
import {canEditStudio} from '@/lib/studio-access';
import {dispatchReady} from '@/lib/publication';
import {publicationLocked} from '@/lib/publication-policy';
export const dynamic='force-dynamic';
export async function POST(req:Request){
 const u=await getStudioUser();if(!canEditStudio(u))return Response.json({error:'Envio restrito à equipe autorizada.'},{status:u?403:401});
 if(req.headers.get('origin')!==new URL(req.url).origin)return Response.json({error:'Origem não permitida.'},{status:403});
 try{
  if(!env.BUCKET)throw new Problem('Armazenamento indisponível.',503);
  if(Number(req.headers.get('content-length')||0)>11*1024*1024)throw new Problem('Arquivo acima do limite de 10 MB.');
  const form=await req.formData();const f=form.get('file');if(!(f instanceof File)||f.size===0||f.size>10*1024*1024)throw new Problem('Envie uma imagem de até 10 MB.');
  const buf=new Uint8Array(await f.arrayBuffer());
  const mime=buf[0]===137&&buf[1]===80&&buf[2]===78&&buf[3]===71?'image/png':buf[0]===255&&buf[1]===216&&buf[2]===255?'image/jpeg':String.fromCharCode(...buf.slice(0,4))==='RIFF'&&String.fromCharCode(...buf.slice(8,12))==='WEBP'?'image/webp':'';
  if(!mime)throw new Problem('Formato não aceito. Use JPG, PNG ou WebP.');
  const memberId=String(form.get('memberId')||'');const postId=String(form.get('postId')||'');const view=String(form.get('view')||'retrato');
  const entity=await get(memberId||postId);if(!entity||entity.kind!==(memberId?'member':'post'))throw new Problem('Registro não encontrado.',404);
  if(memberId&&!angles.includes(view))throw new Problem('Ângulo inválido.');
  if(postId&&(publicationLocked(entity.data.status) || entity.data.buffer?.id))throw new Problem('Peça já enviada ao publicador.');
  if(postId&&Number(form.get('version'))!==entity.version)throw new Problem('A peça mudou. Atualize antes de enviar.',409);
  const id=crypto.randomUUID(),key='uploads/'+id;await env.BUCKET.put(key,buf,{httpMetadata:{contentType:mime}});
  try{
   const record=await save(id,'photo',{memberId:memberId||null,postId:postId||null,key,url:'/api/media/'+id,name:f.name.slice(0,150),mime,view:memberId?view:'creative',preferred:false,createdAt:new Date().toISOString()},0,u!.displayName,'Imagem enviada');
   if(postId){
    const ready = !entity.data.memberId && !!entity.data.headline && (entity.data.format==='story'||!!entity.data.caption);
    const post=await save(entity.id,'post',{...entity.data,mediaUrl:'/api/media/'+id,status:ready?'ready':'review',checks:{},approvedAt:null,approvedBy:null,buffer:null},entity.version,u!.displayName,'Imagem final recebida');
    if(ready) return Response.json(await dispatchReady(post,u!.displayName),{headers:{'Cache-Control':'no-store'}});
   }
   return Response.json(record,{headers:{'Cache-Control':'no-store'}});
  }catch(e){await env.BUCKET.delete(key);throw e;}
 }catch(e){return Response.json({error:e instanceof Error?e.message:'Falha no envio.'},{status:e instanceof Problem?e.status:400});}
}
