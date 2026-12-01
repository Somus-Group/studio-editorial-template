import { NextResponse, type NextRequest } from 'next/server';
import { configuredStudioOrigin, studioCookieOptions, googlePendingCookie, studioSessionCookie } from '@/lib/google-auth';

export async function POST(request: NextRequest) {
  const origin = configuredStudioOrigin();
  const headers = { 'Cache-Control': 'no-store' };
  if (!origin || request.nextUrl.origin !== origin || request.headers.get('origin') !== origin) {
    return new Response(null, { status: 403, headers });
  }

  const response = NextResponse.redirect(origin + '/', { status: 303, headers });
  response.cookies.set(studioSessionCookie, '', { ...studioCookieOptions, maxAge: 0 });
  response.cookies.set(googlePendingCookie, '', { ...studioCookieOptions, maxAge: 0 });
  return response;
}
