import type { Env } from '../types';

// The session cookie. SameSite=Lax: every screen is same-origin behind this
// front door, so other sites never need it, and can't make requests with it
// (CSRF); it still goes along when the login provider sends the browser back.
//
// __Host-: a browser only takes it Secure, for Path=/ and without a Domain,
// so no other (sub)domain can plant or overwrite it. Local development over
// http can't have that prefix.
export function isDevelopment(env: Env): boolean {
  try {
    return ['localhost', '127.0.0.1'].includes(new URL(env.FRONTEND_URL).hostname);
  } catch {
    return false;
  }
}

export function sessionCookieName(env: Env): string {
  return isDevelopment(env) ? 'gruitlog_session' : '__Host-gruitlog_session';
}

const secure = (env: Env) => (isDevelopment(env) ? '' : '; Secure');

export function buildSessionCookie(env: Env, sessionId: string): string {
  return `${sessionCookieName(env)}=${sessionId}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${env.SESSION_TTL}${secure(env)}`;
}

export function clearSessionCookie(env: Env): string {
  return `${sessionCookieName(env)}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure(env)}`;
}

export function cookieValue(request: Request, name: string): string | null {
  for (const part of (request.headers.get('Cookie') ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=') || null;
  }
  return null;
}

// The cookie's name until 0.9.2: whoever is signed in stays so. Can go once
// those sessions are over (SESSION_TTL).
const EARLIER_COOKIE = '__Host-radjow_session';

// Only what this front door itself hands out: never a stray value as a KV key.
export function sessionIdFrom(request: Request, env: Env): string | null {
  const id = cookieValue(request, sessionCookieName(env)) ?? cookieValue(request, EARLIER_COOKIE);
  return id && /^[0-9a-f]{64}$/.test(id) ? id : null;
}

// The login's own short-lived cookie (bff/auth.ts): its signed state.
export const LOGIN_STATE_COOKIE = 'gruitlog_login';

export function loginStateCookie(env: Env, value: string, maxAge: number): string {
  return `${LOGIN_STATE_COOKIE}=${value}; Path=/callback; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure(env)}`;
}
