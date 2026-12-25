export interface NormalizedIdentity {
  sub: string;
  email: string;
  name: string;
  // Which issuer authenticated this identity: a bare sub is only unique
  // within the issuer that made it (gruitlog-backend's memberships.issuer).
  issuer: string;
  // The provider's `email_verified` claim; undefined when it sent none.
  // Forwarded as X-User-Email-Verified: the backend never activates an
  // invitation on an e-mail address marked unverified.
  emailVerified?: boolean;
}

export interface Env {
  // Sessions, encrypted at rest (bff/crypto.ts).
  SESSIONS: KVNamespace;
  // Sign-in attempts per IP address.
  LOGIN_RATE_LIMITER?: RateLimit;
  BACKEND: Fetcher;
  FRONTENDS: Fetcher;
  SESSION_TTL: number;
  // This installation's one address, registered at the login provider.
  FRONTEND_URL: string;
  // The source of what this installation runs (AGPL-3.0 section 13). Unset: the upstream repos.
  SOURCE_URL?: string;
  // The installed release; unset when deployed straight from the repos.
  GRUITLOG_VERSION?: string;
  // The same, from an installer before 0.9.0.
  RADJOW_VERSION?: string;
  GIT_COMMIT_SHA?: string;
  // The root of the bff's own keys (bff/crypto.ts).
  BFF_INTERNAL_KEY: string;
  // The installation's login provider (bff/idp.ts).
  DEFAULT_IDP_ISSUER_URL?: string;
  DEFAULT_IDP_CLIENT_ID?: string;
  DEFAULT_IDP_CLIENT_SECRET?: string;
  DEFAULT_IDP_SCOPES?: string;
  // gruitlog-installer at /installer/* (services/installer.ts): it adds both
  // itself when it installs this Worker.
  INSTALLER?: Fetcher;
  INSTALLER_INTERNAL_KEY?: string;
  // Local `wrangler dev` only (.dev.vars): plain HTTP instead of service bindings.
  BACKEND_LOCAL_URL?: string;
  FRONTENDS_LOCAL_URL?: string;
  CF_VERSION_METADATA?: { id: string; tag: string; timestamp: string };
}

export interface SessionData {
  access_token: string;
  id_token?: string;
  refresh_token: string | null;
  email: string;
  name: string;
  expires_at: number;
  // userinfo's `email_verified` at sign-in: the fallback when the id_token has no such claim.
  email_verified?: boolean;
  // The provider's issuer, recorded at sign-in; forwarded as X-User-Issuer.
  issuer: string;
}

export interface OAuthEndpoints {
  authEndpoint: string;
  tokenEndpoint: string;
  userinfoEndpoint: string;
  endSessionEndpoint?: string;
}

export interface OAuthSettings {
  OAUTH_CLIENT_ID: string;
  OAUTH_CLIENT_SECRET: string;
  REDIRECT_URI: string;
  issuerUrl: string;
  scope?: string;
  endpoints: OAuthEndpoints;
}

// Who a request is: someone with a session, or nobody ('public'). There is
// no bearer-token way in.
export type AuthResult = { authMethod: 'public' } | { authMethod: 'session'; identity: NormalizedIdentity };

export interface IdpSettings {
  issuerUrl: string;
  clientId: string;
  clientSecret: string;
  scope?: string;
  endpoints: OAuthEndpoints;
}
