import {getStudioUser} from '@/app/studio-auth';
import {bufferStatus, verifyBuffer} from '@/lib/buffer';
import {Problem} from '@/lib/store';
import {sendPublication, refreshPublication, schedulePublication, unschedulePublication, cleanPendingCaptions} from '@/lib/publication';
import {canEditStudio} from '@/lib/studio-access';

export const dynamic = 'force-dynamic';
const json = (data: unknown, status = 200) => Response.json(data, {status, headers: {'Cache-Control':'private, no-store'}});

export async function GET() {
  const user = await getStudioUser();
  if (!canEditStudio(user)) return json({error:'Integração restrita à equipe autorizada.'}, user ? 403 : 401);
  return json(await bufferStatus());
}

export async function POST(req: Request) {
  const user = await getStudioUser();
  if (!canEditStudio(user)) return json({error:'Integração restrita à equipe autorizada.'}, user ? 403 : 401);
  if (req.headers.get('origin') !== new URL(req.url).origin) return json({error:'Origem não permitida.'},403);
  try {
    const body = await req.json() as {action?: string; id?: string; version?: number; localTime?: string; key?: string};
    const actor = user!.displayName;
    const id = String(body.id || '');
    switch (body.action) {
      case 'clean_captions': return json(await cleanPendingCaptions(actor));
      case 'schedule': return json(await schedulePublication(id, body.version, body.localTime, actor));
      case 'unschedule': return json(await unschedulePublication(id, actor));
      case 'refresh_post': return json(await refreshPublication(id, actor));
      case 'send_ready': return json(await sendPublication(id, actor, {expectedVersion:body.version}));
      case undefined:
        if (body.key !== undefined && typeof body.key !== 'string') throw new Problem('Chave inválida.');
        return json(await verifyBuffer(actor, body.key));
      default: return json({error:'Ação desconhecida.'},400);
    }
  } catch (error) {
    return json({error:error instanceof Error ? error.message : 'Não foi possível conferir a conexão.'}, error instanceof Problem ? error.status : 500);
  }
}
