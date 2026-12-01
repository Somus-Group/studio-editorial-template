import { env } from 'cloudflare:workers';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify, SignJWT, type JWTPayload } from 'jose';
import type { StudioUser } from '@/app/studio-auth';
import { isEditorEmail } from './studio-access';

const issuer = 'https://accounts.google.com';
const keys = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'));
const signingOptions = { algorithm: 'HS256' } as const;
export const studioSessionCookie = '__Host-studio-editorial-session';
export const googlePendingCookie = '__Host-studio-editorial-oauth';
export const studioCookieOptions = { httpOnly: true, secure: true, sameSite: 'lax', path: '/' } as const;
export const pendingLifetime = 10 * 60;
export const sessionLifetime = 8 * 60 * 60;

export function configuredStudioOrigin(): string | null {
  try {
    const rawOrigin = env.STUDIO_ORIGIN?.trim();
    if (!rawOrigin) return null;
    const url = new URL(rawOrigin);
    if (url.protocol !== 'https:' || (rawOrigin !== url.origin && rawOrigin !== url.origin + '/')) return null;
    return url.origin;
  } catch {
    return null;
  }
}

function sessionConfig() {
  const { STUDIO_SESSION_SECRET } = env;
  const origin = configuredStudioOrigin();
  if (!origin || !STUDIO_SESSION_SECRET || !/^[A-Za-z0-9_-]+$/.test(STUDIO_SESSION_SECRET)) return null;
  const key = Buffer.from(STUDIO_SESSION_SECRET, 'base64url');
  if (key.length < 32) return null;
  return { origin, key };
}

function googleConfig() {
  const session = sessionConfig();
  const { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET } = env;
  if (!session || !GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET) return null;
  return { ...session, clientId: GOOGLE_CLIENT_ID, secret: GOOGLE_CLIENT_SECRET, callback: session.origin + '/auth/google/callback' };
}

function accessKeyConfig() {
  const session = sessionConfig();
  const accessKey = env.STUDIO_ADMIN_ACCESS_KEY;
  const email = env.STUDIO_ADMIN_EMAIL?.trim().toLowerCase();
  if (!session || !accessKey || !/^[A-Za-z0-9_-]{43,128}$/.test(accessKey) || !email || !isEditorEmail(email)) return null;
  return { ...session, accessKey, email };
}

export function googleSignInEnabled() {
  return googleConfig() !== null;
}

export function accessKeySignInEnabled() {
  return accessKeyConfig() !== null;
}

async function sign(payload: JWTPayload, purpose: string, lifetime: number, config: { key: Uint8Array; origin: string }) {
  return new SignJWT(payload)
    .setProtectedHeader({ alg: signingOptions.algorithm })
    .setIssuer(config.origin)
    .setAudience(purpose)
    .setIssuedAt()
    .setExpirationTime(Math.floor(Date.now() / 1000) + lifetime)
    .sign(config.key);
}

async function verify(token: string, purpose: string, config: { key: Uint8Array; origin: string }) {
  const { payload } = await jwtVerify(token, config.key, {
    issuer: config.origin, audience: purpose, algorithms: [signingOptions.algorithm],
    requiredClaims: ['exp', 'iat'],
  });
  return payload;
}

export async function beginGoogleSignIn() {
  const google = googleConfig();
  if (!google) return null;

  const state = randomBytes(32).toString('base64url');
  const verifier = randomBytes(32).toString('base64url');
  const nonce = randomBytes(32).toString('base64url');
  const url = new URL(issuer + '/o/oauth2/v2/auth');
  url.search = new URLSearchParams({
    client_id: google.clientId,
    redirect_uri: google.callback,
    response_type: 'code',
    scope: 'openid email profile',
    prompt: 'select_account',
    state,
    nonce,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
  }).toString();
  const pending = await sign({ state, verifier, nonce }, 'google-attempt', pendingLifetime, google);
  return { url, pending };
}

export async function completeGoogleSignIn(code: string, state: string, cookie: string): Promise<StudioUser | null> {
  const google = googleConfig();
  if (!google) return null;

  const attempt = await verify(cookie, 'google-attempt', google);
  if (attempt.state !== state || typeof attempt.verifier !== 'string' || typeof attempt.nonce !== 'string') return null;

  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({
      client_id: google.clientId,
      client_secret: google.secret,
      code,
      code_verifier: attempt.verifier,
      redirect_uri: google.callback,
      grant_type: 'authorization_code',
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) return null;
  const tokens = await response.json() as { id_token?: string };
  if (!tokens.id_token) return null;

  const { payload } = await jwtVerify(tokens.id_token, keys, {
    issuer: [issuer, 'accounts.google.com'],
    audience: google.clientId,
    algorithms: ['RS256'],
    requiredClaims: ['exp', 'iat', 'sub'],
  });
  if (payload.nonce !== attempt.nonce || payload.email_verified !== true || typeof payload.email !== 'string' || !payload.sub) return null;
  if (payload.azp !== undefined && payload.azp !== google.clientId) return null;

  const fullName = typeof payload.name === 'string' ? payload.name : null;
  const email = payload.email.trim().toLowerCase();
  return { userId: `google:${payload.sub}`, email, fullName, displayName: fullName || email };
}

export async function createStudioSession(user: StudioUser) {
  const session = sessionConfig();
  if (!session) throw new Error('O acesso ao Studio ainda não está configurado.');
  return sign({ sub: user.userId, email: user.email, name: user.fullName }, 'studio-session', sessionLifetime, session);
}

export async function signInWithAccessKey(value: string): Promise<StudioUser | null> {
  const access = accessKeyConfig();
  if (!access || value.length > 128) return null;
  const supplied = createHash('sha256').update(value).digest();
  const expected = createHash('sha256').update(access.accessKey).digest();
  if (!timingSafeEqual(supplied, expected)) return null;
  return { userId: accessKeyUserId(access.email, expected), email: access.email, displayName: access.email, fullName: null };
}

function accessKeyUserId(email: string, keyHash: Uint8Array) {
  // Rotating the access key invalidates sessions issued with the old key.
  return `access-key:${createHash('sha256').update(email).update(keyHash).digest('base64url')}`;
}

export async function readStudioSession(cookie: string | undefined): Promise<StudioUser | null> {
  const session = sessionConfig();
  if (!session || !cookie) return null;

  try {
    const user = await verify(cookie, 'studio-session', session);
    if (typeof user.email !== 'string' || !user.sub) return null;
    if (user.sub.startsWith('google:')) {
      if (!googleConfig()) return null;
    } else if (user.sub.startsWith('access-key:')) {
      const access = accessKeyConfig();
      if (!access || access.email !== user.email) return null;
      const keyHash = createHash('sha256').update(access.accessKey).digest();
      if (user.sub !== accessKeyUserId(access.email, keyHash)) return null;
    } else {
      return null;
    }
    const fullName = typeof user.name === 'string' ? user.name : null;
    return { userId: user.sub, email: user.email, fullName, displayName: fullName || user.email };
  } catch {
    return null;
  }
}
