import type { AuthResult, Env } from '../types';
import { isDevelopment } from '../bff/cookie';

const IDENTITY_HEADERS = ['X-User-Email', 'X-User-Email-Verified', 'X-User-Sub', 'X-User-Issuer', 'X-User-Name'];

// `headers` starts as a copy of the client's own: whatever it says about who
// is asking is cleared first, always, and then replaced by who the session is.
export function setIdentityHeaders(headers: Headers, auth: AuthResult): void {
  for (const h of IDENTITY_HEADERS) headers.delete(h);
  if (auth.authMethod !== 'session') return;
  const { identity } = auth;
  if (identity.sub) headers.set('X-User-Sub', identity.sub);
  if (identity.issuer) headers.set('X-User-Issuer', identity.issuer);
  if (identity.email) headers.set('X-User-Email', identity.email);
  // Left out when the provider said nothing: "unverified" is not "unknown".
  if (identity.email && identity.emailVerified !== undefined) headers.set('X-User-Email-Verified', String(identity.emailVerified));
  // Header values are bytes: a name such as "Zoë" travels percent-encoded.
  if (identity.name) headers.set('X-User-Name', encodeURIComponent(identity.name));
}

// To gruitlog-backend: over the service binding, or (local development) plain
// HTTP. Neither the session cookie nor anything in Authorization goes along.
export async function forwardToBackend(request: Request, env: Env, auth: AuthResult, path: string): Promise<Response> {
  const url = new URL(request.url);
  const headers = new Headers(request.headers);
  headers.delete('Authorization');
  headers.delete('Cookie');
  headers.set('X-Forwarded-By', 'bff');
  headers.set('X-Request-ID', crypto.randomUUID());
  setIdentityHeaders(headers, auth);

  const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
  const init = { method: request.method, headers, body: hasBody ? request.body : undefined, redirect: 'manual', ...(hasBody ? { duplex: 'half' } : {}) } as RequestInit;
  try {
    const response =
      isDevelopment(env) && env.BACKEND_LOCAL_URL
        ? await fetch(`${env.BACKEND_LOCAL_URL}${path}${url.search}`, init)
        : await env.BACKEND.fetch(new Request(`https://backend${path}${url.search}`, init));
    return new Response(response.body, response);
  } catch (error) {
    console.error('Backend unreachable', error);
    return Response.json({ error: 'Service unavailable' }, { status: 502 });
  }
}
