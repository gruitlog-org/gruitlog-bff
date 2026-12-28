import type { Env, IdpSettings } from '../types';

// The installation's login provider: one, for everyone. Its settings are the
// bff's own; its endpoints come from the provider's discovery document,
// fetched here and kept per isolate for an hour.

const DISCOVERY_TTL_MS = 60 * 60 * 1000;
const discoveryCache = new Map<string, { at: number; endpoints: IdpSettings['endpoints'] }>();

// Without the slashes at the end. Not /\/+$/: on a long run of slashes that
// isn't at the end, that takes quadratic time (CodeQL js/polynomial-redos).
export function withoutTrailingSlashes(url: string): string {
  let end = url.length;
  while (end > 0 && url[end - 1] === '/') end--;
  return url.slice(0, end);
}

export async function discoverEndpoints(issuerUrl: string): Promise<IdpSettings['endpoints']> {
  const cached = discoveryCache.get(issuerUrl);
  if (cached && Date.now() - cached.at < DISCOVERY_TTL_MS) return cached.endpoints;
  const res = await fetch(`${withoutTrailingSlashes(issuerUrl)}/.well-known/openid-configuration`);
  if (!res.ok) throw new Error(`The login provider's discovery document answered ${res.status}`);
  const doc = (await res.json()) as Record<string, unknown>;
  const text = (key: string) => (typeof doc[key] === 'string' ? (doc[key] as string) : undefined);
  const authEndpoint = text('authorization_endpoint');
  const tokenEndpoint = text('token_endpoint');
  const userinfoEndpoint = text('userinfo_endpoint');
  if (!authEndpoint || !tokenEndpoint || !userinfoEndpoint) {
    throw new Error("The login provider's discovery document lacks a required endpoint (authorization, token or userinfo)");
  }
  const endpoints = { authEndpoint, tokenEndpoint, userinfoEndpoint, endSessionEndpoint: text('end_session_endpoint') };
  discoveryCache.set(issuerUrl, { at: Date.now(), endpoints });
  return endpoints;
}

export async function resolveIdpSettings(env: Env): Promise<IdpSettings> {
  const { DEFAULT_IDP_ISSUER_URL: issuerUrl, DEFAULT_IDP_CLIENT_ID: clientId, DEFAULT_IDP_CLIENT_SECRET: clientSecret } = env;
  if (!issuerUrl || !clientId || !clientSecret) throw new Error('The login provider is not configured (DEFAULT_IDP_ISSUER_URL, DEFAULT_IDP_CLIENT_ID, DEFAULT_IDP_CLIENT_SECRET)');
  return { issuerUrl, clientId, clientSecret, scope: env.DEFAULT_IDP_SCOPES?.trim() || undefined, endpoints: await discoverEndpoints(issuerUrl) };
}
