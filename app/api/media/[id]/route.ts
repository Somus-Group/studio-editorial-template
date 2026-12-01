import { env } from 'cloudflare:workers';
import { getStudioUser } from '@/app/studio-auth';
import { get } from '@/lib/store';
import { canSetPublicationTime } from '@/lib/publication-policy';
import {bufferPublicationEnabled} from '@/lib/runtime-policy';
import {canEditStudio} from '@/lib/studio-access';
export const dynamic='force-dynamic';
export async function GET(req:Request,{params}:{params:Promise<{id:string}>}){
 const user=await getStudioUser();const id=(await params).id;
 const r=await get(id);if(r?.kind!=='photo'||!r.data.key||!env.BUCKET)return new Response('Imagem não encontrada',{status:404});
 if(!canEditStudio(user)){
  if(!bufferPublicationEnabled())return new Response('Imagem não encontrada',{status:404});
  const post=r.data.postId?await get(r.data.postId):undefined;
  if(r.data.memberId||r.data.view!=='creative'||post?.kind!=='post'||post.data.mediaUrl!=='/api/media/'+id)return new Response('Imagem não encontrada',{status:404});
  // Buffer fetches delivery images without a Studio session.
  if (!canSetPublicationTime(post.data) && !['sending', 'scheduled', 'published'].includes(post.data.status)) {
    return new Response('Imagem não encontrada', {status: 404});
  }
 }
 if(!['image/png','image/jpeg','image/webp'].includes(r.data.mime))return new Response('Imagem não encontrada',{status:404});
 const head=req.method==='HEAD';
 const metadata=head?await env.BUCKET.head(r.data.key):null;
 const object=head?null:await env.BUCKET.get(r.data.key);
 const size=(metadata||object)?.size;
 if(!metadata&&!object)return new Response('Imagem não encontrada',{status:404});
 return new Response(object?.body||null,{headers:{'Content-Type':r.data.mime,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff',...(typeof size==='number'?{'Content-Length':String(size)}:{})}});
}
export const HEAD=GET;
