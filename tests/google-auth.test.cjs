const assert = require('node:assert/strict');
const { createHash, randomBytes } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const { NextRequest } = require('next/server');
const ts = require('typescript');

function moduleLoader(modules) {
  return file => {
    const exports = {};
    const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    });
    new Function('exports', 'require', outputText)(exports, name => modules[name] ?? require(name));
    return exports;
  };
}

test('Google sign-in issues a Studio session only for verified, authorized accounts', async () => {
  const jose = await import('jose');
  const env = {
    STUDIO_ORIGIN: 'https://studio.example.test',
    GOOGLE_CLIENT_ID: 'studio-editorial-test',
    GOOGLE_CLIENT_SECRET: 'test-secret',
    STUDIO_SESSION_SECRET: randomBytes(32).toString('base64url'),
    STUDIO_EDITOR_EMAILS: 'editor@example.test',
  };
  const modules = { 'cloudflare:workers': { env }, jose };
  const load = moduleLoader(modules);
  modules['./studio-access'] = modules['@/lib/studio-access'] = load('lib/studio-access.ts');
  const google = modules['@/lib/google-auth'] = load('lib/google-auth.ts');
  const origin = google.configuredStudioOrigin();
  const callbackUrl = origin + '/auth/google/callback';
  const login = load('app/auth/google/route.ts');
  const callback = load('app/auth/google/callback/route.ts');
  const logout = load('app/auth/logout/route.ts');

  const { privateKey, publicKey } = await jose.generateKeyPair('RS256');
  const publicJwk = { ...await jose.exportJWK(publicKey), kid: 'test-key' };
  const originalFetch = globalThis.fetch;
  let exchangeCount = 0;
  let idToken;
  let expectedChallenge;
  globalThis.fetch = async (url, init) => {
    if (String(url) === 'https://www.googleapis.com/oauth2/v3/certs') return Response.json({ keys: [publicJwk] });
    assert.equal(url, 'https://oauth2.googleapis.com/token');
    assert.equal(init.body.get('redirect_uri'), callbackUrl);
    assert.equal(createHash('sha256').update(init.body.get('code_verifier')).digest('base64url'), expectedChallenge);
    exchangeCount++;
    return Response.json({ id_token: idToken });
  };

  try {
    const wrongOrigin = await login.GET(new NextRequest('https://alias.example.test/auth/google'));
    assert.equal(wrongOrigin.status, 404);
    const start = await login.GET(new NextRequest(origin + '/auth/google'));
    const destination = new URL(start.headers.get('location'));
    assert.equal(destination.origin, 'https://accounts.google.com');
    assert.equal(destination.searchParams.get('redirect_uri'), callbackUrl);
    assert.equal(destination.searchParams.get('code_challenge_method'), 'S256');
    assert.deepEqual(destination.searchParams.get('scope').split(' '), ['openid', 'email', 'profile']);
    const state = destination.searchParams.get('state');
    const nonce = destination.searchParams.get('nonce');
    expectedChallenge = destination.searchParams.get('code_challenge');
    const cookie = start.cookies.get(google.googlePendingCookie);
    assert.equal(cookie.httpOnly, true);
    assert.equal(cookie.secure, true);

    const call = (providedState = state) => callback.GET(new NextRequest(
      callbackUrl + '?code=test-code&state=' + providedState,
      { headers: { cookie: google.googlePendingCookie + '=' + cookie.value } },
    ));
    const token = (claims, audience = env.GOOGLE_CLIENT_ID) => new jose.SignJWT({ nonce, email: 'editor@example.test', email_verified: true, ...claims })
      .setProtectedHeader({ alg: 'RS256', kid: 'test-key' }).setIssuer('https://accounts.google.com')
      .setAudience(audience).setSubject('google-id').setIssuedAt().setExpirationTime('1m').sign(privateKey);

    assert.equal((await call('bad-state')).cookies.has(google.studioSessionCookie), false);
    assert.equal(exchangeCount, 0);
    for (const wrongToken of [
      await token({ nonce: 'wrong-nonce' }),
      await token({ email_verified: false }),
      await token({}, 'other-client'),
    ]) {
      idToken = wrongToken;
      assert.equal((await call()).cookies.has(google.studioSessionCookie), false);
    }

    idToken = await token({ email: 'outsider@example.test' });
    const unauthorized = await call();
    assert.equal(unauthorized.cookies.has(google.studioSessionCookie), false);
    assert.equal(new URL(unauthorized.headers.get('location')).searchParams.get('login'), 'conta');

    idToken = await token({});
    const result = await call();
    const session = result.cookies.get(google.studioSessionCookie);
    assert.equal(result.headers.get('location'), origin + '/');
    assert.equal(session.httpOnly, true);
    assert.equal(session.sameSite, 'lax');
    assert.equal(result.cookies.get(google.googlePendingCookie).maxAge, 0);
    assert.equal((await google.readStudioSession(session.value)).email, 'editor@example.test');
    assert.equal(await google.readStudioSession(cookie.value), null);

    const logoutRequest = originHeader => new NextRequest(origin + '/auth/logout', { method: 'POST', headers: { origin: originHeader } });
    assert.equal((await logout.POST(logoutRequest('https://other.example.test'))).status, 403);
    assert.equal((await logout.POST(logoutRequest(origin))).cookies.get(google.studioSessionCookie).maxAge, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('access key is scoped to the clone origin and allowlisted account and revokes on rotation', async () => {
  const jose = await import('jose');
  const secret = () => randomBytes(32).toString('base64url');
  const env = {
    STUDIO_ORIGIN: 'https://studio.example.test',
    STUDIO_SESSION_SECRET: secret(),
    STUDIO_ADMIN_ACCESS_KEY: secret(),
    STUDIO_ADMIN_EMAIL: 'editor@example.test',
    STUDIO_EDITOR_EMAILS: 'editor@example.test',
  };
  const modules = { 'cloudflare:workers': { env }, jose };
  const load = moduleLoader(modules);
  modules['./studio-access'] = load('lib/studio-access.ts');
  const auth = modules['@/lib/google-auth'] = load('lib/google-auth.ts');
  const login = load('app/auth/access-key/route.ts');
  const request = (key, origin = env.STUDIO_ORIGIN) => new NextRequest(env.STUDIO_ORIGIN + '/auth/access-key', {
    method: 'POST',
    headers: { origin },
    body: new URLSearchParams({ key }),
  });

  assert.equal(auth.googleSignInEnabled(), false);
  assert.equal(auth.accessKeySignInEnabled(), true);
  assert.equal((await login.POST(request(env.STUDIO_ADMIN_ACCESS_KEY, 'https://foreign.example.test'))).status, 403);
  const failed = await login.POST(request(secret()));
  assert.equal(failed.cookies.has(auth.studioSessionCookie), false);
  assert.equal(new URL(failed.headers.get('location')).searchParams.get('login'), 'chave');
  const entered = await login.POST(request(env.STUDIO_ADMIN_ACCESS_KEY));
  assert.equal(entered.status, 303);
  const cookie = entered.cookies.get(auth.studioSessionCookie);
  assert.equal(cookie.httpOnly, true);
  assert.equal(cookie.secure, true);
  assert.equal(cookie.sameSite, 'lax');
  assert.equal((await auth.readStudioSession(cookie.value)).email, env.STUDIO_ADMIN_EMAIL);
  env.STUDIO_ADMIN_ACCESS_KEY = secret();
  assert.equal(await auth.readStudioSession(cookie.value), null);
  env.STUDIO_EDITOR_EMAILS = 'other@example.test';
  assert.equal((await login.POST(request(env.STUDIO_ADMIN_ACCESS_KEY))).status, 404);
});
