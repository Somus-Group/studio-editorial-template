import {receiveDailyArt} from '@/lib/daily-refill';
import {Problem} from '@/lib/store';

export const dynamic = 'force-dynamic';

export async function POST(request: Request, {params}: {params: Promise<{id: string}>}) {
  const headers = {'Cache-Control': 'no-store'};
  try {
    const {id} = await params;
    if (!/^daily-\d{4}-\d{2}-\d{2}-(respiro|gancho)$/.test(id)) throw new Problem('Vaga indisponível.', 404);
    return Response.json(await receiveDailyArt(id, request), {headers});
  } catch (error) {
    return Response.json({error: error instanceof Problem ? error.message : 'Falha ao receber a arte.'}, {status: error instanceof Problem ? error.status : 500, headers});
  }
}
