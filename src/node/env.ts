// The bff's Env outside Cloudflare: the same shape, so its own code doesn't
// change. KV in a SQLite file, the rate limit in memory, each service
// binding plain HTTP. From the environment:
//   BACKEND_URL, FRONTENDS_URL   e.g. http://backend:8080 (required)
//   SESSIONS_DB                  the sessions' SQLite file (default /data/sessions.db)
//   every other var and secret by its own name (FRONTEND_URL, BFF_INTERNAL_KEY, DEFAULT_IDP_*, ...)
import type { Env } from '../types';
import { httpFetcher } from './fetcher';
import { SqliteKV } from './kv';
import { MemoryRateLimit } from './rate-limit';

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

export function nodeEnv(env: NodeJS.ProcessEnv): { env: Env; sessions: SqliteKV } {
  const sessions = new SqliteKV(env.SESSIONS_DB || '/data/sessions.db');
  const strings = Object.fromEntries(Object.entries(env).filter(([, v]) => typeof v === 'string')) as Record<string, string>;
  return {
    sessions,
    env: {
      ...strings,
      SESSIONS: sessions as unknown as KVNamespace,
      // As in wrangler.jsonc: 5 per minute.
      LOGIN_RATE_LIMITER: new MemoryRateLimit(5, 60) as unknown as RateLimit,
      BACKEND: httpFetcher(required(env, 'BACKEND_URL')) as unknown as Fetcher,
      FRONTENDS: httpFetcher(required(env, 'FRONTENDS_URL')) as unknown as Fetcher,
      SESSION_TTL: Number(env.SESSION_TTL || 604800),
      FRONTEND_URL: required(env, 'FRONTEND_URL'),
      BFF_INTERNAL_KEY: required(env, 'BFF_INTERNAL_KEY'),
    } as Env,
  };
}
