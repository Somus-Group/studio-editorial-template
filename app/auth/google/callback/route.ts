import { NextResponse, type NextRequest } from 'next/server';
import { completeGoogleSignIn, configuredStudioOrigin, createStudioSession, studioCookieOptions, googlePendingCookie, studioSessionCookie, sessionLifetime } from '@/lib/google-auth';
import { canEditStudio } from '@/lib/studio-access';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const { origin, searchParams } = request.nextUrl;
  const studioOrigin = configuredStudioOrigin();
  const headers = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };
  if (!studioOrigin || origin !== studioOrigin) return new Response(null, { status: 404, headers });
  const code = searchParams.get('code');
  const state = searchParams.get('state');
  const pending = request.cookies.get(googlePendingCookie)?.value;
  let session: string | undefined;
  let error = 'falha';

  if (code && state && pending) {
    try {
      const user = await completeGoogleSignIn(code, state, pending);
      if (user && canEditStudio(user)) session = await createStudioSession(user);
      else if (user) error = 'conta';
    } catch {
      // The code, tokens, and details returned by the identity provider stay on the server.
    }
  }

  const response = NextResponse.redirect(studioOrigin + (session ? '/' : '/?login=' + error), {
    status: 303,
    headers,
  });
  response.cookies.set(googlePendingCookie, '', { ...studioCookieOptions, maxAge: 0 });
  if (session) response.cookies.set(studioSessionCookie, session, { ...studioCookieOptions, maxAge: sessionLifetime });
  return response;
}
