// Signing in and out against the installation's one login provider.
import { env } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetRefreshBackoff } from '../src/bff/refresh';
import { BASE, call, cookieOf, fakeJwt, ISSUER, kvKeys, mockProvider, sessionOf, signIn, stateOf, storeSession } from './helpers';

afterEach(() => {
  vi.restoreAllMocks();
  resetRefreshBackoff();
});

describe('/login', () => {
  it('goes to the provider with PKCE and FRONTEND_URL/callback, whatever address it sees', async () => {
    // here=1: sent on already, and still seen under another name (a proxy).
    for (const url of [`${BASE}/login`, 'https://gruitlog-bff.someone.workers.dev/login?here=1']) {
      const res = await call(url);
      const to = new URL(res.headers.get('Location')!);
      expect(`${to.origin}${to.pathname}`).toBe(`${ISSUER}/authorize`);
      expect(to.searchParams.get('client_id')).toBe('the-client');
      expect(to.searchParams.get('redirect_uri')).toBe(`${BASE}/callback`);
      expect(to.searchParams.get('code_challenge_method')).toBe('S256');
      expect(to.searchParams.get('scope')).toBe('openid profile email offline_access');
    }
  });

  it('started on another address of the installation, goes on at its own - once', async () => {
    const res = await call('https://gruitlog-bff.someone.workers.dev/login?returnTo=%2Fconsole%3Fa%3D1');
    expect(res.status).toBe(302);
    const to = res.headers.get('Location')!;
    expect(to).toBe(`${BASE}/login?returnTo=%2Fconsole%3Fa%3D1&here=1`);
    const next = await call(to);
    expect(new URL(next.headers.get('Location')!).origin).toBe(ISSUER);
    expect((await call('https://old.test/login?returnTo=https://evil.test/')).headers.get('Location')).toMatch(new RegExp(`^${BASE}/login`));
    expect((await call('https://old.test/login?returnTo=https://evil.test/')).headers.get('Location')).not.toContain('evil');
  });

  it('writes nothing to KV before a sign-in succeeds', async () => {
    const before = await kvKeys();
    await call('/login');
    expect(await kvKeys()).toEqual(before);
  });

  it('at most 5 a minute per IP address', async () => {
    const statuses = [];
    for (let i = 0; i < 6; i++) statuses.push((await call('/login', undefined, {}, 'one-address')).status);
    expect(statuses).toEqual([302, 302, 302, 302, 302, 429]);
  });

  it('its own scopes when set (Google refuses offline_access)', async () => {
    const res = await call('/login', undefined, { DEFAULT_IDP_SCOPES: 'openid profile email' });
    expect(new URL(res.headers.get('Location')!).searchParams.get('scope')).toBe('openid profile email');
  });

  it('without a provider set, or with one that is down: a plain 502', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await call('/login', undefined, { DEFAULT_IDP_CLIENT_SECRET: '' })).status).toBe(502);
    expect((await call('/login', undefined, { DEFAULT_IDP_ISSUER_URL: 'https://down.test' })).status).toBe(502);
  });
});

describe('/callback', () => {
  it('starts a session and lands where the sign-in began', async () => {
    const seen = mockProvider();
    const res = await signIn('/console/lots?q=1');
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe(`${BASE}/console/lots?q=1`);
    const cookie = res.headers.getSetCookie().find((c) => c.startsWith('__Host-gruitlog_session='))!;
    for (const part of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/']) expect(cookie).toContain(part);
    expect(cookie).not.toContain('Domain');
    expect(cookieOf(res, 'gruitlog_login')).toBeUndefined(); // used up
    expect(seen[0].body.get('code_verifier')).toBeTruthy();
    expect(await (await call('/whoami', { headers: { Cookie: sessionOf(res)! } })).json()).toMatchObject({ sub: 'u1', email: 'an@example.test', issuer: ISSUER });
  });

  it('only for the browser that started it, with that very state (no login CSRF)', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    mockProvider();
    const start = await call('/login');
    const state = new URL(start.headers.get('Location')!).searchParams.get('state')!;
    const other = await call('/login');
    const own = stateOf(start);
    const lastBit = own.replace(/.$/, (c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'.charAt('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'.indexOf(c) ^ 1));
    for (const Cookie of ['', stateOf(other), own.replace(/=.{10}/, '=AAAAAAAAAA'), lastBit]) {
      const res = await call(`/callback?code=c&state=${state}`, { headers: { Cookie } });
      expect(res.status, Cookie).toBe(400);
      expect(await res.json()).toEqual({ error: 'Aanmelden is mislukt. Probeer opnieuw.' }); // not why
    }
    expect((await call(`/callback?code=c&state=${state}`, { headers: { Cookie: own } })).status).toBe(302);
  });

  it('refuses a token from another issuer, for another client, about nobody, or none at all', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const bad of [{ claims: { iss: 'https://evil.test' } }, { claims: { aud: 'other-client' } }, { claims: { sub: '' } }, { idToken: null }, { idToken: 'rubbish' }, { userinfo: { sub: 'someone-else' } }]) {
      mockProvider(bad);
      expect((await signIn()).status, JSON.stringify(bad)).toBe(400);
      vi.restoreAllMocks();
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      vi.spyOn(console, 'error').mockImplementation(() => {});
    }
    mockProvider({ claims: { aud: ['x', 'the-client'] } });
    expect((await signIn()).status).toBe(302);
  });

  it('never lands on another site', async () => {
    mockProvider();
    for (const to of ['https://evil.test', '//evil.test', '/\\evil.test', '/\t/evil.test', 'javascript:alert(1)', 'console']) {
      const location = new URL((await signIn(to)).headers.get('Location')!);
      expect(location.origin, to).toBe(BASE);
    }
  });
});

describe('the session', () => {
  it('is encrypted in KV and only opens under its own id', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { id, cookie } = await storeSession();
    const raw = (await env.SESSIONS.get(id))!;
    for (const secret of ['opaque-access', 'rt-old', 'zoe@example.test']) expect(raw).not.toContain(secret);
    const other = 'f'.repeat(64);
    await env.SESSIONS.put(other, raw);
    await env.SESSIONS.put('e'.repeat(64), JSON.stringify({ access_token: 'planted', issuer: ISSUER, id_token: fakeJwt({ sub: 'x' }) }));
    expect((await call('/whoami', { headers: { Cookie: `__Host-gruitlog_session=${other}` } })).status).toBe(401);
    expect((await call('/whoami', { headers: { Cookie: `__Host-gruitlog_session=${'e'.repeat(64)}` } })).status).toBe(401);
    expect((await call('/whoami', { headers: { Cookie: cookie } })).status).toBe(200);
  });

  it('is not read from a cookie without the __Host- prefix (another subdomain could plant one)', async () => {
    const { id } = await storeSession();
    // Its name until 0.9.2: whoever was signed in stays so.
    expect((await call('/whoami', { headers: { Cookie: `__Host-radjow_session=${id}` } })).status).toBe(200);
    expect((await call('/whoami', { headers: { Cookie: `gruitlog_session=${id}` } })).status).toBe(401);
  });

  it('is refreshed when it runs out; a refusal ends it, an unreachable provider does not', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const soon = Date.now() / 1000 + 5;
    const whoami = async (cookie: string) => (await call('/whoami', { headers: { Cookie: cookie } })).status;

    const ok = await storeSession({ expires_at: soon });
    const seen = mockProvider();
    expect(await whoami(ok.cookie)).toBe(200);
    expect(await whoami(ok.cookie)).toBe(200);
    expect(seen.length).toBe(1);

    vi.restoreAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mockProvider({ refresh: () => Response.json({ error: 'invalid_grant' }, { status: 400 }) });
    expect(await whoami((await storeSession({ expires_at: soon })).cookie)).toBe(401);

    vi.restoreAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const down = mockProvider({ refresh: () => new Response('down', { status: 503 }) });
    const kept = await storeSession({ expires_at: soon });
    expect(await whoami(kept.cookie)).toBe(200);
    expect(await whoami(kept.cookie)).toBe(200);
    expect(down.length).toBe(1); // not asked again at every request
  });

  it('survives a parallel request that refreshed first', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { CloudflareKVSessionStore } = await import('../src/adapters/kv_session_store');
    const store = new CloudflareKVSessionStore(env.SESSIONS, env);
    const { id, cookie } = await storeSession({ expires_at: Date.now() / 1000 + 5 });
    mockProvider({
      refresh: async () => {
        await store.set(id, { ...((await store.get(id)) as object), access_token: 'newer', expires_at: Date.now() / 1000 + 3600 });
        return Response.json({ error: 'invalid_grant' }, { status: 400 });
      },
    });
    expect((await call('/whoami', { headers: { Cookie: cookie } })).status).toBe(200);
  });
});

describe('/logout', () => {
  it('ends the session here and at the provider', async () => {
    const { id, cookie } = await storeSession();
    const res = await call('/logout', { headers: { Cookie: cookie } });
    const to = new URL(res.headers.get('Location')!);
    expect(`${to.origin}${to.pathname}`).toBe(`${ISSUER}/logout`);
    expect(to.searchParams.get('post_logout_redirect_uri')).toBe(BASE);
    expect(res.headers.get('Set-Cookie')).toMatch(/^__Host-gruitlog_session=;.*Max-Age=0/);
    expect(await env.SESSIONS.get(id)).toBeNull();
  });

  it('not through a link on another site', async () => {
    const { id, cookie } = await storeSession();
    await call('/logout', { headers: { Cookie: cookie, 'Sec-Fetch-Site': 'cross-site' } });
    expect(await env.SESSIONS.get(id)).not.toBeNull();
  });
});
