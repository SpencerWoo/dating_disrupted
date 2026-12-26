import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.js';
import { openDatabase, OAUTH_TTL, SESSION_TTL } from '../server/database.js';
import { createGoogleProvider } from '../server/google.js';
import { loadConfig } from '../server/config.js';

const origin = 'http://localhost:4173';
const baseConfig = { origin, production: false, gmailOnly: false };
const profile = { displayName: 'Alex', city: 'New York', bio: 'Coffee and long walks.',
  interests: 'Books, cooking', lookingFor: 'A relationship' };

function fakeGoogle(overrides = {}) {
  return {
    configured: true,
    async authorization({ state }) {
      return { url: `https://accounts.google.test/auth?state=${state}`, codeVerifier: 'test-verifier' };
    },
    async identity(code, attempt) {
      if (code === 'invalid') throw new Error('Invalid token');
      return { sub: 'google-person-1', email: 'alex@gmail.com', email_verified: true,
        given_name: 'Alex', nonce: attempt.nonce, ...overrides };
    },
  };
}

async function fixture(t, options = {}) {
  const store = openDatabase(':memory:');
  const app = createApp({ config: { ...baseConfig, ...options.config }, store,
    google: options.google || fakeGoogle() });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    store.close();
  });
  const request = (path, options = {}) => fetch(base + path, { redirect: 'manual', ...options });
  return { store, request };
}

function cookie(response, name) {
  return response.headers.getSetCookie().find(value => value.startsWith(name + '='))?.split(';')[0];
}

async function begin(request) {
  const response = await request('/auth/google');
  assert.equal(response.status, 302);
  return { cookie: cookie(response, 'dd_oauth'),
    state: new URL(response.headers.get('location')).searchParams.get('state') };
}

async function login(request) {
  const attempt = await begin(request);
  const response = await request(`/auth/google/callback?state=${attempt.state}&code=valid`, {
    headers: { Cookie: attempt.cookie },
  });
  assert.equal(response.headers.get('location'), '/app');
  return cookie(response, 'dd_session');
}

test('public thesis and About remain static; account routes require authentication', async t => {
  const { request } = await fixture(t, { google: { configured: false } });
  const home = await request('/');
  assert.equal(home.status, 200);
  assert.equal(await home.text(), await (await request('/about')).text());
  assert.equal((await request('/login')).status, 200);
  assert.equal((await request('/preview')).headers.get('location'), '/app');
  assert.equal((await request('/account')).headers.get('location'), '/login');
  assert.equal((await request('/app')).headers.get('location'), '/login');
  for (const path of ['/api/me', '/api/profile']) assert.equal((await request(path)).status, 401);
  assert.equal((await request('/api/profile', { method: 'PUT' })).status, 401);
  assert.equal((await request('/auth/google')).headers.get('location'), '/login?error=not-configured');
  assert.equal((await request('/.env')).status, 404);
  assert.equal((await request('/data/dating-disrupted.sqlite')).status, 404);
  assert.equal((await request('/profile.html')).status, 404);
  assert.equal((await request('/experience.html')).status, 404);
});

test('OAuth requires browser binding and correct state; failed state cannot be replayed', async t => {
  const { request } = await fixture(t);
  const attempt = await begin(request);
  assert.equal((await request(`/auth/google/callback?state=${attempt.state}&code=valid`))
    .headers.get('location'), '/login?error=expired');
  assert.equal((await request('/auth/google/callback?state=wrong&code=valid', {
    headers: { Cookie: attempt.cookie },
  })).headers.get('location'), '/login?error=expired');
  const replay = await request(`/auth/google/callback?state=${attempt.state}&code=valid`, {
    headers: { Cookie: attempt.cookie },
  });
  assert.equal(replay.headers.get('location'), '/login?error=expired');
  assert.equal(replay.headers.getSetCookie().some(c => c.startsWith('dd_session=')), false);
});

test('unverified email, nonce mismatch, token failures and Gmail restrictions cannot create sessions', async t => {
  for (const [overrides, config, code, reason] of [
    [{ email_verified: false }, {}, 'valid', 'failed'],
    [{ nonce: 'wrong' }, {}, 'valid', 'failed'],
    [{}, {}, 'invalid', 'failed'],
    [{ email: 'alex@work.example' }, { gmailOnly: true }, 'valid', 'gmail-required'],
  ]) {
    await t.test(reason + JSON.stringify(overrides), async t => {
      const { request, store } = await fixture(t, { google: fakeGoogle(overrides), config });
      const attempt = await begin(request);
      const response = await request(`/auth/google/callback?state=${attempt.state}&code=${code}`, {
        headers: { Cookie: attempt.cookie },
      });
      assert.equal(response.headers.get('location'), `/login?error=${reason}`);
      assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 0);
    });
  }
});

test('sign-in creates account; profile writes require CSRF, validate input and isolate users', async t => {
  const { request, store } = await fixture(t);
  const session = await login(request);
  const meResponse = await request('/api/me', { headers: { Cookie: session } });
  assert.equal(meResponse.headers.get('cache-control'), 'no-store');
  const me = await meResponse.json();
  assert.equal(me.user.email, 'alex@gmail.com');
  assert.equal((await request('/app', { headers: { Cookie: session } })).status, 200);
  const write = (body, extra = {}) => request('/api/profile', {
    method: 'PUT', headers: { Cookie: session, Origin: origin,
      'Content-Type': 'application/json', 'X-CSRF-Token': me.csrfToken, ...extra },
    body: JSON.stringify(body),
  });
  assert.equal((await write(profile, { Origin: 'https://attacker.example' })).status, 403);
  assert.equal((await write(profile, { 'X-CSRF-Token': 'bad' })).status, 403);
  assert.equal((await write({ ...profile, displayName: '' })).status, 400);
  assert.equal((await write({ ...profile, bio: 'a'.repeat(2001) })).status, 400);
  assert.equal((await write({ ...profile, city: 10 })).status, 400);
  assert.equal((await write(profile)).status, 200);
  assert.equal((await (await request('/api/profile', { headers: { Cookie: session } })).json()).profile.city, 'New York');
  const other = store.upsertGoogleUser({ sub: 'google-person-2', email: 'other@gmail.com', name: 'Other' });
  const otherSession = store.createSession(other.id);
  const otherProfile = await (await request('/api/profile', {
    headers: { Cookie: `dd_session=${otherSession.token}` },
  })).json();
  assert.equal(otherProfile.profile.bio, '');
  assert.equal((await write({ ...profile, userId: other.id })).status, 200);
  assert.equal(store.getProfile(other.id).bio, '');
  const logout = await request('/auth/logout', { method: 'POST',
    headers: { Cookie: session, Origin: origin, 'X-CSRF-Token': me.csrfToken } });
  assert.equal(logout.status, 204);
  assert.equal((await request('/api/me', { headers: { Cookie: session } })).status, 401);
});

test('accounts, profiles and sessions survive database reopen; Google subject remains the identity', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dating-disrupted-'));
  let store;
  try {
    const path = join(dir, 'accounts.sqlite');
    store = openDatabase(path);
    const user = store.upsertGoogleUser({ sub: 'stable-google-id', email: 'first@gmail.com', name: 'Initial' });
    store.saveProfile(user.id, profile);
    const session = store.createSession(user.id);
    store.close();
    store = openDatabase(path);
    assert.equal(store.getSession(session.token).userId, user.id);
    assert.equal(store.getProfile(user.id).bio, profile.bio);
    const returning = store.upsertGoogleUser({ sub: 'stable-google-id', email: 'changed@gmail.com', name: 'New Google name' });
    assert.equal(returning.id, user.id);
    assert.equal(returning.email, 'changed@gmail.com');
    assert.equal(store.getProfile(user.id).displayName, 'Alex');
    assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 1);
    assert.equal(store.getSession(session.token, Date.now() + SESSION_TTL + 1), null);
  } finally { store?.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('OAuth expires and cannot be replayed; cookies are HttpOnly and production-secure', async t => {
  const { request, store } = await fixture(t, { config: { production: true, origin: 'https://example.com' } });
  const attempt = await begin(request);
  const response = await request(`/auth/google/callback?state=${attempt.state}&code=valid`, {
    headers: { Cookie: attempt.cookie },
  });
  const setCookie = response.headers.getSetCookie().find(c => c.startsWith('dd_session='));
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /Secure/);
  assert.match(setCookie, /SameSite=Lax/);
  assert.equal((await request(`/auth/google/callback?state=${attempt.state}&code=valid`, {
    headers: { Cookie: attempt.cookie },
  })).headers.get('location'), '/login?error=expired');
  const token = store.createOAuthAttempt({ state: 'state', nonce: 'nonce', codeVerifier: 'code' }, 1);
  assert.equal(store.consumeOAuthAttempt(token, 'state', OAUTH_TTL + 2), null);
});

test('Google authorization uses minimal scopes, state, nonce, PKCE and configured callback', async () => {
  const config = { ...baseConfig, googleClientId: 'test.apps.googleusercontent.com', googleClientSecret: 'test-secret' };
  const { url, codeVerifier } = await createGoogleProvider(config).authorization({ state: 'state-value', nonce: 'nonce-value' });
  const params = new URL(url).searchParams;
  assert.equal(params.get('redirect_uri'), `${origin}/auth/google/callback`);
  assert.equal(params.get('scope'), 'openid email profile');
  assert.equal(params.get('state'), 'state-value');
  assert.equal(params.get('nonce'), 'nonce-value');
  assert.equal(params.get('code_challenge_method'), 'S256');
  assert.ok(codeVerifier.length >= 43);
  assert.equal(params.get('access_type'), null);
});

test('production configuration requires HTTPS and a plain app origin', () => {
  assert.throws(() => loadConfig({ NODE_ENV: 'production', APP_URL: origin }), /HTTPS/);
  assert.throws(() => loadConfig({ APP_URL: `${origin}/other` }), /origin/);
  assert.throws(() => loadConfig({ PORT: 'abc' }), /PORT/);
});


test('trusted reverse proxy hops are explicit and limited to the single production proxy',()=>{
 assert.equal(loadConfig({}).trustProxyHops,0);
 assert.equal(loadConfig({TRUST_PROXY_HOPS:'1'}).trustProxyHops,1);
 assert.throws(()=>loadConfig({TRUST_PROXY_HOPS:'2'}),/TRUST_PROXY_HOPS/);
});

test('the public weekly lineup is chronological and limited to open, featured events', async t => {
  const {request}=await fixture(t);
  const response=await request('/api/events');
  assert.equal(response.status,200);
  const {cutoff,events}=await response.json();
  assert.ok(events.length>=8);
  assert.deepEqual(events.map(item=>item.startsAt),events.map(item=>item.startsAt).sort((a,b)=>a-b));
  assert.equal(new Set(events.map(item=>item.id)).size,events.length);
  for(const event of events) {
    assert.equal(event.available,true);
    assert.equal(event.featured,true);
    assert.ok(event.startsAt>cutoff && event.area && event.label);
    assert.deepEqual(Object.keys(event).sort(),['area','available','featured','id','label','slot','startsAt','type']);
  }
});
