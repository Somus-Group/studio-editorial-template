import { NextResponse, type NextRequest } from 'next/server';
import { accessKeySignInEnabled, configuredStudioOrigin, createStudioSession, sessionLifetime, signInWithAccessKey, studioCookieOptions, studioSessionCookie } from '@/lib/google-auth';

export async function POST(request: NextRequest) {
  const origin = configuredStudioOrigin();
  const headers = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };
  if (!origin || !accessKeySignInEnabled()) return new Response(null, { status: 404, headers });
  if (request.nextUrl.origin !== origin || request.headers.get('origin') !== origin) return new Response(null, { status: 403, headers });
  if (!request.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded')) {
    return new Response(null, { status: 415, headers });
  }
  if (Number(request.headers.get('content-length')) > 256) return new Response(null, { status: 413, headers });

  const form = await request.formData().catch(() => null);
  const key = form?.get('key');
  const user = typeof key === 'string' ? await signInWithAccessKey(key) : null;
  const response = NextResponse.redirect(origin + (user ? '/' : '/?login=chave'), { status: 303, headers });
  if (user) response.cookies.set(studioSessionCookie, await createStudioSession(user), { ...studioCookieOptions, maxAge: sessionLifetime });
  return response;
}
