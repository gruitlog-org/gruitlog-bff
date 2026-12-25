// gruitlog-bff: the one public Worker. Sign-in and session, the screens
// (gruitlog-frontends) and the API (gruitlog-backend) behind it.
import type { Env } from './types';
import { CloudflareKVSessionStore } from './adapters/kv_session_store';
import { AuthRoutesHandler } from './bff/authroutes';
import { authresult } from './bff/authresult';
import { isDevelopment } from './bff/cookie';
import { DEFAULT_SOURCE_URL } from './product';
import { backendPath } from './routes/router';
import { forwardToInstaller, installerAvailable, isInstallerPath } from './services/installer';
import { forwardToBackend } from './services/serviceProxy';
import { asset, page } from './services/uiProxy';

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    let response: Response;
    try {
      response = await handle(request, env);
    } catch (err) {
      // Anything unexpected (the login provider unreachable, say): a plain
      // 502 and a log line, not the runtime's own error page.
      console.error('Unexpected error', err);
      response = new Response('Er ging iets mis. Probeer het zo meteen opnieuw.', { status: 502, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    }
    return withSecurityHeaders(env, new URL(request.url).pathname, response);
  },
};

// On everything this front door answers, without overriding what a screen
// set itself (its own Content-Security-Policy).
function withSecurityHeaders(env: Env, path: string, upstream: Response): Response {
  const response = new Response(upstream.body, upstream);
  const h = response.headers;
  const setIfAbsent = (name: string, value: string) => {
    if (!h.has(name)) h.set(name, value);
  };
  setIfAbsent('X-Content-Type-Options', 'nosniff');
  setIfAbsent('Referrer-Policy', 'strict-origin-when-cross-origin');
  // No screen is ever shown inside another site's frame (clickjacking).
  setIfAbsent('X-Frame-Options', 'DENY');
  // No screen uses these: change it when one does.
  setIfAbsent('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
  setIfAbsent('Cross-Origin-Opener-Policy', 'same-origin');
  // Nothing here is loaded by another site, except an icon: the installer, on an
  // address of its own, loads one to see whether gruitlog can be reached.
  setIfAbsent('Cross-Origin-Resource-Policy', path.startsWith('/icons/') ? 'cross-origin' : 'same-origin');
  const csp = h.get('Content-Security-Policy');
  if (!csp) h.set('Content-Security-Policy', "frame-ancestors 'none'");
  else if (!/frame-ancestors/.test(csp)) h.set('Content-Security-Policy', `${csp}; frame-ancestors 'none'`);
  if (!isDevelopment(env)) setIfAbsent('Strict-Transport-Security', 'max-age=31536000');
  return response;
}

const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
const notFound = () => new Response(null, { status: 404 });
const wantsPage = (request: Request) => Boolean(request.headers.get('Accept')?.includes('text/html'));

async function handle(request: Request, env: Env): Promise<Response> {
  const path = new URL(request.url).pathname;

  if (path === '/health') return json({ status: 'healthy' });
  if (path === '/version') {
    return json({
      version: env.CF_VERSION_METADATA?.id ?? 'local',
      git_commit: env.GIT_COMMIT_SHA ?? null,
      release: env.GRUITLOG_VERSION || env.RADJOW_VERSION || null,
      source_url: env.SOURCE_URL || DEFAULT_SOURCE_URL,
      // Whether /installer is there: the console shows its link.
      installer: installerAvailable(env),
    });
  }

  // Compiled code and icons, public by nature: the sign-in page needs them
  // before there is a session.
  // And what shows a notification (push-sw.js), which a browser fetches by itself.
  if (path.startsWith('/assets/') || path.startsWith('/icons/') || path === '/push-sw.js') return asset(request, env, path);

  const store = new CloudflareKVSessionStore(env.SESSIONS, env);
  if (path === '/login' || path === '/callback' || path === '/logout') return new AuthRoutesHandler(store, env).processAuthRoute(request);

  // Unknown paths end here, before any session work: scanners get a 404 for
  // the price of one request.
  const target = path.startsWith('/api') ? backendPath(path) : null;
  if (path.startsWith('/api') && !target) return json({ error: 'Not found' }, 404);
  const screen = screenFor(path);
  const installer = isInstallerPath(path) && installerAvailable(env);
  if (!target && !screen && !installer && path !== '/whoami') return notFound();
  // The installer's page uses relative paths.
  if (installer && path === '/installer') return Response.redirect(new URL('/installer/', request.url).href, 302);

  // Changes only from this very site. SameSite=Lax still sends the cookie on
  // a request from a sibling subdomain (same site, other origin).
  if ((target || installer) && request.method !== 'GET' && request.method !== 'HEAD' && !fromThisSite(request, env)) return json({ error: 'Not allowed from another site' }, 403);

  const auth = await authresult(request, env, store);

  if (path === '/whoami') return auth.authMethod === 'session' ? json(auth.identity) : json({ error: 'Unauthorized' }, 401);

  if (target) {
    if (auth.authMethod === 'public') return json({ error: 'Unauthorized' }, 401);
    return forwardToBackend(request, env, auth, target);
  }

  if (installer && auth.authMethod !== 'public') return forwardToInstaller(request, env, auth);

  // A screen, for someone signed in; else the sign-in page at the same
  // address (it comes back here). A link to press, not a redirect: a scanner
  // must not start a sign-in with every request.
  if (auth.authMethod === 'public') {
    if (!wantsPage(request)) return new Response(null, { status: 401 });
    const prompt = await page(request, env, '/login-prompt.html');
    return prompt.ok ? new Response(prompt.body, { status: 401, headers: prompt.headers }) : prompt;
  }
  return page(request, env, screen!);
}

// Which screen an address is (gruitlog-frontends, one file per screen).
function screenFor(path: string): string | null {
  if (path === '/') return '/brew.html';
  if (path === '/console' || path.startsWith('/console/')) return '/admin.html';
  return null;
}

// From this site: the origin the browser is on (workers.dev or the custom
// domain) or FRONTEND_URL's, by Origin, else by Sec-Fetch-Site. Neither
// header: not a browser, so there is no session to abuse.
function fromThisSite(request: Request, env: Env): boolean {
  const origin = request.headers.get('Origin');
  if (origin !== null) return origin === new URL(request.url).origin || origin === new URL(env.FRONTEND_URL).origin;
  const site = request.headers.get('Sec-Fetch-Site');
  return !site || site === 'same-origin';
}
