// What the front door lets through, to whom, and what it adds and strips.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { env } from 'cloudflare:test';
import { BASE, call, fakeJwt, ISSUER, storeSession } from './helpers';

afterEach(() => vi.restoreAllMocks());
const html = { Accept: 'text/html' };
type Echo = { path: string; search: string; method: string; headers: Record<string, string>; body: string };

describe('the API', () => {
  it('needs a session on every route; an Authorization header is not one', async () => {
    const backend = vi.spyOn(env.BACKEND, 'fetch');
    for (const headers of [{}, { Authorization: 'Bearer x' }, { 'X-User-Sub': 'forged' }] as Record<string, string>[]) {
      expect((await call('/api/organizations/memberships', { headers })).status).toBe(401);
    }
    expect(backend).not.toHaveBeenCalled();
  });

  it("only the backend's organizations routes exist", async () => {
    const { cookie } = await storeSession();
    for (const path of ['/api', '/api/', '/api/internal/activity', '/api/organizationsx', '/apix', '/organizations', '/internal/activity']) {
      expect((await call(path, { headers: { Cookie: cookie } })).status, path).toBe(404);
    }
  });

  it('goes to the backend with who it is, and nothing the client claims or holds', async () => {
    const { cookie } = await storeSession({ email_verified: true });
    const res = await call('/api/organizations/o1/members?x=1', {
      headers: { Cookie: cookie, Authorization: 'Bearer internal-key', 'X-User-Sub': 'forged', 'X-User-Issuer': 'https://evil.test', 'X-User-Email-Verified': 'false', 'X-User-Name': 'Mallory' },
    });
    const echo = (await res.json()) as Echo;
    expect(echo.path).toBe('/organizations/o1/members');
    expect(echo.search).toBe('?x=1');
    expect(echo.headers).toMatchObject({ 'x-user-sub': 'u9', 'x-user-issuer': ISSUER, 'x-user-email': 'zoe@example.test', 'x-user-email-verified': 'true', 'x-user-name': 'Zo%C3%AB', 'x-forwarded-by': 'bff' });
    expect(echo.headers.cookie).toBeUndefined();
    expect(echo.headers.authorization).toBeUndefined();
  });

  it('says "unverified" as the provider did, and nothing when it said nothing', async () => {
    const verified = async (session: Parameters<typeof storeSession>[0]) =>
      ((await (await call('/api/organizations', { headers: { Cookie: (await storeSession(session)).cookie, 'X-User-Email-Verified': 'true' } })).json()) as Echo).headers['x-user-email-verified'];
    expect(await verified({ email_verified: false })).toBe('false');
    expect(await verified({ id_token: fakeJwt({ sub: 'u', email: 'a@b.test', email_verified: 'false' }), email_verified: true })).toBe('false');
    expect(await verified({})).toBeUndefined();
  });

  it('a session without a sub is nobody', async () => {
    const { cookie } = await storeSession({ id_token: fakeJwt({ email: 'zoe@example.test' }) });
    expect((await call('/api/organizations', { headers: { Cookie: cookie } })).status).toBe(401);
  });

  it('writes only from this very site (a sibling subdomain gets the cookie sent along too)', async () => {
    const { cookie } = await storeSession();
    const post = (headers: Record<string, string>, url = BASE) => call(`${url}/api/organizations/o1/members`, { method: 'POST', headers: { Cookie: cookie, ...headers }, body: '{"a":1}' });
    for (const headers of [{ Origin: 'https://www.gruitlog.test' }, { Origin: 'null' }, { 'Sec-Fetch-Site': 'same-site' }, { 'Sec-Fetch-Site': 'cross-site' }] as Record<string, string>[]) {
      expect((await post(headers)).status, JSON.stringify(headers)).toBe(403);
    }
    const ok = (await (await post({ Origin: BASE })).json()) as Echo;
    expect(ok).toMatchObject({ method: 'POST', body: '{"a":1}' });
    const workersDev = 'https://gruitlog-bff.someone.workers.dev';
    expect((await post({ Origin: workersDev }, workersDev)).status).toBe(200);
  });
});

describe('the screens', () => {
  it('/ is the brewhouse, /console the office - with a session, without the cookie', async () => {
    const { cookie } = await storeSession();
    for (const [path, file] of [['/', '/brew.html'], ['/console', '/admin.html'], ['/console/lots/2026-041-A', '/admin.html']]) {
      const res = await call(path, { headers: { ...html, Cookie: cookie } });
      expect(res.status).toBe(200);
      expect(await res.text()).toBe(`<html>frontends ${file} cookie=-</html>`);
      expect(res.headers.get('Cache-Control')).toBe('no-cache');
    }
  });

  it('without a session: the sign-in page for a browser, a bare 401 for anything else', async () => {
    const res = await call('/console', { headers: html });
    expect(res.status).toBe(401);
    expect(await res.text()).toContain('/login-prompt.html');
    const bare = await call('/console');
    expect(bare.status).toBe(401);
    expect(await bare.text()).toBe('');
  });

  it('anything else is a 404, without touching a session', async () => {
    const kv = vi.spyOn(env.SESSIONS, 'get');
    const { cookie } = await storeSession();
    for (const path of ['/wp-login.php', '/.env', '/admin.html', '/console.php', '/consolex']) expect((await call(path, { headers: { ...html, Cookie: cookie } })).status, path).toBe(404);
    expect(kv).not.toHaveBeenCalled();
  });

  it('another site may load an icon (the installer checks the address with one), and nothing else', async () => {
    const policy = async (path: string) => (await call(path, { headers: html })).headers.get('Cross-Origin-Resource-Policy');
    expect(await policy('/icons/admin-180.png')).toBe('cross-origin');
    for (const path of ['/', '/console', '/assets/admin-abc.js', '/api/me', '/version']) expect(await policy(path), path).toBe('same-origin');
  });

  it('bundles and icons are public; only bundles are kept for good, and never a missing one', async () => {
    expect((await call('/assets/admin-abc.js')).headers.get('Cache-Control')).toContain('immutable');
    expect((await call('/icons/gruitlog-192.png')).headers.get('Cache-Control')).toBe('public, max-age=86400');
    expect((await call('/push-sw.js')).status).toBe(200);
    const missing = await call('/assets/missing.js');
    expect(missing.status).toBe(404);
    expect(missing.headers.get('Cache-Control')).toBeNull();
  });
});

describe('on every answer', () => {
  it('the security headers, next to a policy a screen set itself', async () => {
    const { cookie } = await storeSession();
    for (const res of [await call('/health'), await call('/nope'), await call('/api/organizations'), await call('/console', { headers: { ...html, Cookie: cookie } })]) {
      expect(res.headers.get('X-Frame-Options')).toBe('DENY');
      expect(res.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'");
      expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
      expect(res.headers.get('Strict-Transport-Security')).toBe('max-age=31536000');
      expect(res.headers.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin');
      expect(res.headers.get('Cross-Origin-Opener-Policy')).toBe('same-origin');
    }
    expect((await call('/console', { headers: { ...html, Cookie: cookie } })).headers.get('Content-Security-Policy')).toBe("default-src 'self'; frame-ancestors 'none'");
  });

  it('/version says what runs and where its source is', async () => {
    expect(await (await call('/version', undefined, { GRUITLOG_VERSION: '0.1.4' })).json()).toMatchObject({ release: '0.1.4', source_url: 'https://github.com/gruitlog-org' });
    expect(await (await call('/version', undefined, { SOURCE_URL: 'https://example.test/fork' })).json()).toMatchObject({ release: null, source_url: 'https://example.test/fork' });
  });

  it('the backend unreachable: a 502 without details', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(env.BACKEND, 'fetch').mockRejectedValue(new Error('secret detail'));
    const res = await call('/api/organizations', { headers: { Cookie: (await storeSession()).cookie } });
    expect(res.status).toBe(502);
    expect(await res.text()).not.toContain('secret');
  });
});
