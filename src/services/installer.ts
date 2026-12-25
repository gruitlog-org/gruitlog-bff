// /installer/*: gruitlog-installer, reached through this bff once an
// installation runs. The installer adds the INSTALLER binding and
// INSTALLER_INTERNAL_KEY when it uploads this Worker; without both the route
// doesn't exist (404). Who may use it is the installer's own decision (its
// list of admins, from the identity headers), and it trusts those headers
// only with the right X-Installer-Key.
import type { AuthResult, Env } from '../types';
import { setIdentityHeaders } from './serviceProxy';

export const installerAvailable = (env: Env): boolean => Boolean(env.INSTALLER && env.INSTALLER_INTERNAL_KEY);

export const isInstallerPath = (path: string): boolean => path === '/installer' || path.startsWith('/installer/');

export async function forwardToInstaller(request: Request, env: Env, auth: AuthResult): Promise<Response> {
  const url = new URL(request.url);
  const headers = new Headers(request.headers);
  // Neither the session cookie nor a bearer token is the installer's business.
  headers.delete('Cookie');
  headers.delete('Authorization');
  setIdentityHeaders(headers, auth);
  headers.set('X-Installer-Key', env.INSTALLER_INTERNAL_KEY!);
  const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
  try {
    const target = `https://installer${url.pathname.slice('/installer'.length)}${url.search}`;
    const response = await env.INSTALLER!.fetch(new Request(target, { method: request.method, headers, body: hasBody ? request.body : undefined, redirect: 'manual' }));
    return new Response(response.body, response);
  } catch (error) {
    console.error('Installer unreachable', error);
    return Response.json({ error: 'Installer unavailable' }, { status: 502 });
  }
}
