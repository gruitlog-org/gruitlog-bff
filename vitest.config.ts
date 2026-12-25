import { cloudflareTest } from '@cloudflare/vitest-pool-workers';
import { defineConfig } from 'vitest/config';

// Stand-in for gruitlog-frontends: every file is a tiny page naming itself.
function frontends(request: Request) {
  const path = new URL(request.url).pathname;
  if (path.includes('missing')) return new Response('nope', { status: 404 });
  return new Response(`<html>frontends ${path} cookie=${request.headers.get('Cookie') ?? '-'}</html>`, { headers: { 'Content-Type': 'text/html', ...(path.endsWith('.html') ? { 'Content-Security-Policy': "default-src 'self'" } : {}) } });
}

// Stand-in for gruitlog-backend: echoes what it was sent.
async function backend(request: Request) {
  const url = new URL(request.url);
  return Response.json({ path: url.pathname, search: url.search, method: request.method, headers: Object.fromEntries(request.headers), body: await request.text() });
}

const DISCOVERY = {
  issuer: 'https://login.test',
  authorization_endpoint: 'https://login.test/authorize',
  token_endpoint: 'https://login.test/token',
  userinfo_endpoint: 'https://login.test/userinfo',
  end_session_endpoint: 'https://login.test/logout',
};

// Two projects: the Worker in the Workers runtime as on Cloudflare, and the
// same code on Node (src/node.ts).
export default defineConfig({
  test: {
    projects: [
      {
        plugins: [
          cloudflareTest({
            wrangler: { configPath: './wrangler.jsonc' },
            miniflare: {
              // Test values, over anything in a developer's own .dev.vars.
              bindings: {
                FRONTEND_URL: 'https://gruitlog.test',
                BACKEND_LOCAL_URL: '',
                FRONTENDS_LOCAL_URL: '',
                BFF_INTERNAL_KEY: 'test-bff-key',
                DEFAULT_IDP_ISSUER_URL: 'https://login.test',
                DEFAULT_IDP_CLIENT_ID: 'the-client',
                DEFAULT_IDP_CLIENT_SECRET: 'the-secret',
                DEFAULT_IDP_SCOPES: '',
              },
              // The provider's discovery document; nothing else leaves.
              outboundService: (request: Request) => (request.url === 'https://login.test/.well-known/openid-configuration' ? Response.json(DISCOVERY) : new Response('no outbound in tests', { status: 502 })),
              serviceBindings: { BACKEND: backend, FRONTENDS: frontends },
            },
          }),
        ],
        test: { name: 'cloudflare', include: ['test/*.test.ts'] },
      },
      { test: { name: 'node', environment: 'node', include: ['test/node/*.test.ts'] } },
    ],
  },
});
