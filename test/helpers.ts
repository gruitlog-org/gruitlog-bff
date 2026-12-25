import { env } from 'cloudflare:test';
import { vi } from 'vitest';
import worker from '../src/index';
import { CloudflareKVSessionStore } from '../src/adapters/kv_session_store';
import type { Env, SessionData } from '../src/types';

export const BASE = 'https://gruitlog.test'; // FRONTEND_URL in vitest.config.ts
export const ISSUER = 'https://login.test';

export function fakeJwt(payload: Record<string, unknown>): string {
  const part = (o: unknown) => btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(o)))).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  return `${part({ alg: 'none' })}.${part(payload)}.sig`;
}

// Sign-ins are rate-limited per IP address: a fresh one per call, unless given.
export function call(url: string, init?: RequestInit, over: Partial<Env> = {}, ip = `ip-${crypto.randomUUID()}`): Promise<Response> {
  const request = new Request(url.startsWith('/') ? `${BASE}${url}` : url, { redirect: 'manual', ...init });
  request.headers.set('CF-Connecting-IP', ip);
  return worker.fetch(request, { ...env, ...over });
}

export interface Provider {
  claims?: Record<string, unknown>; // over the id_token's
  userinfo?: Record<string, unknown>;
  idToken?: string | null;
  refresh?: () => Response | Promise<Response>;
}

// The login provider's token and userinfo endpoints; returns what was asked.
export function mockProvider({ claims = {}, userinfo = {}, idToken, refresh }: Provider = {}) {
  const realFetch = globalThis.fetch;
  const seen: { url: string; body: URLSearchParams }[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    if (request.url === `${ISSUER}/token`) {
      const body = new URLSearchParams(new TextDecoder().decode(await request.arrayBuffer()));
      seen.push({ url: request.url, body });
      if (body.get('grant_type') === 'refresh_token' && refresh) return refresh();
      const token = idToken === undefined ? fakeJwt({ iss: ISSUER, aud: 'the-client', sub: 'u1', email: 'an@example.test', ...claims }) : idToken;
      return Response.json({ access_token: 'opaque-access', refresh_token: 'rt-1', ...(token ? { id_token: token } : {}), expires_in: 3600 });
    }
    if (request.url === `${ISSUER}/userinfo`) {
      seen.push({ url: request.url, body: new URLSearchParams() });
      return Response.json({ sub: 'u1', email: 'an@example.test', name: 'An', ...userinfo });
    }
    return realFetch(input, init);
  });
  return seen;
}

export const cookieOf = (res: Response, name: string) => res.headers.getSetCookie().find((c) => c.startsWith(`${name}=`) && !c.startsWith(`${name}=;`))?.split(';')[0];
export const stateOf = (res: Response) => cookieOf(res, 'gruitlog_login')!;
export const sessionOf = (res: Response) => cookieOf(res, '__Host-gruitlog_session');

// The browser's whole way through; returns the callback's answer.
export async function signIn(returnTo = ''): Promise<Response> {
  const start = await call(`/login${returnTo && `?returnTo=${encodeURIComponent(returnTo)}`}`);
  const state = new URL(start.headers.get('Location')!).searchParams.get('state');
  return call(`/callback?code=c&state=${state}`, { headers: { Cookie: stateOf(start) } });
}

// A session as the bff stores it; returns its cookie.
export async function storeSession(data: Partial<SessionData> = {}): Promise<{ id: string; cookie: string }> {
  const id = await new CloudflareKVSessionStore(env.SESSIONS, env).create({
    access_token: 'opaque-access',
    id_token: fakeJwt({ iss: ISSUER, sub: 'u9', email: 'zoe@example.test' }),
    refresh_token: 'rt-old',
    email: 'zoe@example.test',
    name: 'Zoë',
    expires_at: Date.now() / 1000 + 3600,
    issuer: ISSUER,
    ...data,
  } satisfies SessionData);
  return { id, cookie: `__Host-gruitlog_session=${id}` };
}

export const kvKeys = async () => (await env.SESSIONS.list()).keys.map((k) => k.name);
