// /installer/*: only on an installation that has its installer, only for
// someone signed in, and with nothing the browser claims about itself.
import { describe, expect, it } from 'vitest';
import type { Env } from '../src/types';
import { BASE, call, storeSession } from './helpers';

function installer() {
  const seen: Request[] = [];
  const over: Partial<Env> = {
    INSTALLER_INTERNAL_KEY: 'the-key',
    INSTALLER: { fetch: async (r: Request) => (seen.push(r), new Response('installer', { headers: { 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'" } })) } as unknown as Fetcher,
  };
  return { seen, over };
}

describe('/installer', () => {
  it("doesn't exist without the binding and the key", async () => {
    const { cookie } = await storeSession();
    const { over } = installer();
    for (const partial of [{}, { INSTALLER: over.INSTALLER }, { INSTALLER_INTERNAL_KEY: 'the-key' }]) {
      expect((await call('/installer/', { headers: { Cookie: cookie } }, partial)).status).toBe(404);
      expect(await (await call('/version', {}, partial)).json()).toMatchObject({ installer: false });
    }
    expect(await (await call('/version', {}, over)).json()).toMatchObject({ installer: true });
  });

  it('asks to sign in first', async () => {
    const { seen, over } = installer();
    expect((await call('/installer/', { headers: { Accept: 'text/html' } }, over)).status).toBe(401);
    expect((await call('/installer/api/status', { headers: { 'X-Installer-Key': 'the-key', 'X-User-Email': 'forged@example.test' } }, over)).status).toBe(401);
    expect(seen).toHaveLength(0);
  });

  it('forwards with the key and who it is; the session cookie stays here', async () => {
    const { seen, over } = installer();
    const { cookie } = await storeSession({ email_verified: true });
    const res = await call('/installer/api/step?x=1', { method: 'POST', body: '{"id":"verify"}', headers: { Cookie: cookie, Origin: BASE, 'X-Installer-Key': 'forged', 'X-User-Email': 'forged@example.test', Authorization: 'Bearer x' } }, over);
    expect(await res.text()).toBe('installer');
    expect(res.headers.get('Content-Security-Policy')).toBe("default-src 'none'; frame-ancestors 'none'");
    const [r] = seen;
    expect(new URL(r.url).pathname + new URL(r.url).search).toBe('/api/step?x=1');
    expect(await r.text()).toBe('{"id":"verify"}');
    expect(r.headers.get('X-Installer-Key')).toBe('the-key');
    expect(r.headers.get('X-User-Email')).toBe('zoe@example.test');
    expect(r.headers.get('X-User-Email-Verified')).toBe('true');
    expect([r.headers.get('Cookie'), r.headers.get('Authorization')]).toEqual([null, null]);
  });

  it('changes nothing for another site, and /installer goes to /installer/', async () => {
    const { seen, over } = installer();
    const { cookie } = await storeSession();
    expect((await call('/installer/api/step', { method: 'POST', body: '{}', headers: { Cookie: cookie, Origin: 'https://evil.test' } }, over)).status).toBe(403);
    expect((await call('/installer', { headers: { Cookie: cookie } }, over)).headers.get('Location')).toBe(`${BASE}/installer/`);
    expect((await call('/installerx', { headers: { Cookie: cookie } }, over)).status).toBe(404);
    expect(seen).toHaveLength(0);
  });

  it('unreachable: a 502 the page can retry on', async () => {
    const { cookie } = await storeSession();
    const down = { INSTALLER_INTERNAL_KEY: 'k', INSTALLER: { fetch: async () => { throw new Error('gone'); } } as unknown as Fetcher };
    const res = await call('/installer/api/status', { headers: { Cookie: cookie } }, down);
    expect([res.status, await res.json()]).toEqual([502, { error: 'Installer unavailable' }]);
  });
});
