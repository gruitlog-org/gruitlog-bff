import type { Env } from '../types';
import { isDevelopment } from '../bff/cookie';

// The screens are static files (gruitlog-frontends): the session cookie and
// any Authorization stay with the bff.
function forFrontends(request: Request): Headers {
  const headers = new Headers(request.headers);
  headers.delete('Cookie');
  headers.delete('Authorization');
  headers.delete('Host');
  return headers;
}

const fetchFile = (request: Request, env: Env, path: string): Promise<Response> => {
  const init = { method: request.method, headers: forFrontends(request) };
  return isDevelopment(env) && env.FRONTENDS_LOCAL_URL ? fetch(`${env.FRONTENDS_LOCAL_URL}${path}`, init) : env.FRONTENDS.fetch(`https://frontends${path}`, init);
};

async function served(what: string, run: () => Promise<Response>): Promise<Response> {
  try {
    const response = await run();
    return new Response(response.body, response);
  } catch (error) {
    console.error(`Screens unreachable for ${what}`, error);
    return new Response('Service Unavailable', { status: 503 });
  }
}

// One of the screens, by its file: whatever the address in the browser is
// (the console does its own routing), it is always this page.
export function page(request: Request, env: Env, file: string): Promise<Response> {
  return served(file, async () => {
    const response = await fetchFile(request, env, file);
    if (!response.ok) return response;
    const out = new Response(response.body, response);
    out.headers.set('Cache-Control', 'no-cache');
    return out;
  });
}

// A file under /assets or /icons. The bundles have a hash in their name, so
// they may be kept for good; the icons may not.
export function asset(request: Request, env: Env, path: string): Promise<Response> {
  return served(path, async () => {
    const response = await fetchFile(request, env, path);
    const out = new Response(response.body, response);
    if (response.ok) out.headers.set('Cache-Control', path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'public, max-age=86400');
    return out;
  });
}
