// The same Worker code on Node, with the pretend login provider
// (scripts/dev-login.mjs) as its provider: a whole sign-in over real HTTP.
import { once } from 'node:events';
import { mkdtempSync } from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// @ts-expect-error plain JavaScript
import { startDevLogin } from '../../scripts/dev-login.mjs';
import { start } from '../../src/node';
import { httpFetcher } from '../../src/node/fetcher';
import { SqliteKV } from '../../src/node/kv';
import { MemoryRateLimit } from '../../src/node/rate-limit';

const dir = mkdtempSync(path.join(tmpdir(), 'gruitlog-bff-'));
const portOf = (server: { address(): unknown }) => (server.address() as net.AddressInfo).port;
async function listen(server: http.Server): Promise<string> {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return `http://127.0.0.1:${portOf(server)}`;
}

describe('the stand-ins', () => {
  it('KV in SQLite: put, get, delete, expiry, and kept across a restart', async () => {
    const file = path.join(dir, 'kv.db');
    const kv = new SqliteKV(file);
    await kv.put('s1', 'one', { expirationTtl: 60 });
    expect(await new SqliteKV(file).get('s1')).toBe('one');
    await kv.delete('s1');
    expect(await kv.get('s1')).toBeNull();
    await kv.put('old', 'x', { expirationTtl: -1 });
    expect(await kv.get('old')).toBeNull();
    await kv.put('older', 'x', { expirationTtl: -1 });
    expect(kv.sweep()).toBe(1);
  });

  it('the rate limit, per key', async () => {
    const limiter = new MemoryRateLimit(2, 60);
    const results = [];
    for (let i = 0; i < 3; i++) results.push((await limiter.limit({ key: 'a' })).success);
    expect(results).toEqual([true, true, false]);
    expect((await limiter.limit({ key: 'b' })).success).toBe(true);
  });

  it('a service binding as HTTP', async () => {
    const server = http.createServer(async (req, res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      res.end(JSON.stringify([req.method, req.url, req.headers['x-user-sub'], body]));
    });
    const res = await httpFetcher(await listen(server)).fetch('https://backend/organizations/o1?x=1', { method: 'POST', headers: { 'X-User-Sub': 'u1' }, body: 'hi' });
    expect(await res.json()).toEqual(['POST', '/organizations/o1?x=1', 'u1', 'hi']);
    server.close();
  });
});

describe('a whole sign-in on Node', () => {
  const stop: (() => void)[] = [];
  let bff = '';
  let login: { issuer: string; close(): void };
  beforeAll(async () => {
    const backend = http.createServer((req, res) => res.end(JSON.stringify({ path: req.url, sub: req.headers['x-user-sub'], name: req.headers['x-user-name'] })));
    const frontends = http.createServer((req, res) => res.setHeader('Content-Type', 'text/html').end(`frontends ${req.url}`));
    const reserve = http.createServer();
    bff = (await listen(reserve)).replace('127.0.0.1', 'localhost');
    reserve.close();
    await once(reserve, 'close');
    login = await startDevLogin({ port: 0, allowed: [`${bff}/callback`] });
    const server = start({
      PORT: new URL(bff).port,
      FRONTEND_URL: bff,
      BACKEND_URL: await listen(backend),
      FRONTENDS_URL: await listen(frontends),
      SESSIONS_DB: path.join(dir, 'sessions.db'),
      BFF_INTERNAL_KEY: 'k',
      DEFAULT_IDP_ISSUER_URL: login.issuer,
      DEFAULT_IDP_CLIENT_ID: 'gruitlog-local',
      DEFAULT_IDP_CLIENT_SECRET: 'local-only',
    });
    if (!server.listening) await once(server, 'listening');
    stop.push(() => server.close(), () => backend.close(), () => frontends.close(), login.close);
  });
  afterAll(() => stop.forEach((s) => s()));

  const get = (url: string, headers: Record<string, string> = {}, init: RequestInit = {}) => fetch(url.startsWith('/') ? bff + url : url, { redirect: 'manual', headers: { Accept: 'text/html', ...headers }, ...init });
  const cookies = (res: Response) => res.headers.getSetCookie().map((c) => c.split(';')[0]);

  it('prompt, provider, back, session, API, sign out', async () => {
    const prompt = await get('/console');
    expect(prompt.status).toBe(401);
    expect(await prompt.text()).toBe('frontends /login-prompt.html');

    const toProvider = await get('/login?returnTo=/console');
    const authorize = toProvider.headers.get('Location')!;
    expect(await (await get(authorize)).text()).toContain('Who are you today?');
    const form = new URLSearchParams(new URL(authorize).search);
    form.set('name', 'Łukasz Zoë');
    form.set('email', 'lukasz@brouwerij.test');
    const back = await get(new URL(authorize).origin + '/authorize', {}, { method: 'POST', body: form });
    const landed = await get(back.headers.get('Location')!, { Cookie: cookies(toProvider)[0] });
    expect(landed.headers.get('Location')).toBe(`${bff}/console`);
    const session = cookies(landed).find((c) => c.startsWith('gruitlog_session=') && c.length > 20)!;

    expect(await (await get('/console', { Cookie: session })).text()).toBe('frontends /admin.html');
    const api = (await (await get('/api/organizations/memberships', { Cookie: session })).json()) as Record<string, string>;
    expect(api.path).toBe('/organizations/memberships');
    expect(api.sub).toMatch(/^dev-/);
    expect(decodeURIComponent(api.name)).toBe('Łukasz Zoë');

    expect((await get('/logout', { Cookie: session })).headers.get('Location')).toContain(`${login.issuer}/logout`);
    expect((await get('/api/organizations/memberships', { Cookie: session })).status).toBe(401);
  });

  it('the pretend provider sends nobody to another address, and wants PKCE to match', async () => {
    const q = 'client_id=gruitlog-local&code_challenge_method=S256&code_challenge=x&state=s';
    expect((await get(`${login.issuer}/authorize?${q}&redirect_uri=https://evil.test/callback`)).status).toBe(400);
    const res = await get(`${login.issuer}/authorize`, {}, { method: 'POST', body: new URLSearchParams(`${q}&redirect_uri=${bff}/callback&email=a@b.test&name=A`) });
    const code = new URL(res.headers.get('Location')!).searchParams.get('code')!;
    const token = await get(`${login.issuer}/token`, {}, { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: 'gruitlog-local', client_secret: 'local-only', code_verifier: 'wrong' }) });
    expect(token.status).toBe(400);
  });
});
