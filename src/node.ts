// gruitlog-bff outside Cloudflare: the same Worker code (index.ts), served by
// Node with Cloudflare-shaped bindings (node/env.ts). PORT to listen on
// (default 8080).
import { serve } from '@hono/node-server';
import worker from './index';
import { nodeEnv } from './node/env';

export function start(environment: NodeJS.ProcessEnv = process.env) {
  const { env, sessions } = nodeEnv(environment);
  const port = Number(environment.PORT || 8080);
  const server = serve({ fetch: (request) => worker.fetch(request, env), port }, () => console.log(`gruitlog-bff listening on :${port}`));
  // Expired sessions out of the file now and then (KV does it by itself).
  setInterval(() => sessions.sweep(), 3600_000).unref();
  return server;
}
