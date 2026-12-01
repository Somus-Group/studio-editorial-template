import { NextResponse, type NextRequest } from 'next/server';
import { beginGoogleSignIn, configuredStudioOrigin, studioCookieOptions, googlePendingCookie, pendingLifetime } from '@/lib/google-auth';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const headers = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };
  const origin = configuredStudioOrigin();
  if (!origin || request.nextUrl.origin !== origin) return new Response(null, { status: 404, headers });

  const flow = await beginGoogleSignIn();
  if (!flow) return new Response(null, { status: 404, headers });
  const response = NextResponse.redirect(flow.url, { status: 303, headers });
  response.cookies.set(googlePendingCookie, flow.pending, { ...studioCookieOptions, maxAge: pendingLifetime });
  return response;
}
