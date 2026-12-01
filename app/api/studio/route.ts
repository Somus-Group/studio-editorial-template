import { getStudioUser } from '@/app/studio-auth';
import { all, history, mutate, Problem } from '@/lib/store';
import {bufferStatus} from '@/lib/buffer';
import {dispatchReady} from '@/lib/publication';
import {canEditStudio} from '@/lib/studio-access';
export const dynamic='force-dynamic';
const json=(x:any,status=200)=>Response.json(x,{status,headers:{'Cache-Control':'private, no-store'}});
export async function GET() {
  const user = await getStudioUser();
  if (!user) return json({error: 'Entre para acessar o Studio.'}, 401);
  if (!canEditStudio(user)) return json({error: 'O Studio é restrito à equipe autorizada.'}, 403);

  try {
    const records = await all();
    return json({records, events: await history(), user: user.displayName, integration: await bufferStatus(), canEdit: true});
  } catch (e) {
    return json({error: e instanceof Error ? e.message : 'Não foi possível carregar.'}, e instanceof Problem ? e.status : 500);
  }
}
export async function POST(req:Request){const u=await getStudioUser();if(!canEditStudio(u))return json({error:'A edição é restrita à equipe autorizada.'},u?403:401);if(req.headers.get('origin')!==new URL(req.url).origin)return json({error:'Origem não permitida.'},403);try{const data=await req.json() as {op:string};const saved=await mutate(data,u!.displayName);if(data.op==='review_post'&&saved.data.memberId&&saved.data.status==='approved')return json(await dispatchReady(saved,u!.displayName));return json(saved);}catch(e){return json({error:e instanceof Error?e.message:'Não foi possível salvar.'},e instanceof Problem?e.status:400);}}
