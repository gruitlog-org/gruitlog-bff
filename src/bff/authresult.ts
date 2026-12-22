import type { AuthResult, Env, SessionData } from '../types';
import type { SessionStore } from './session';
import { isTokenExpiringSoon, refreshUserToken } from './refresh';
import { decodeJwtPayload, toEmailVerified } from './jwt';
import { sessionIdFrom } from './cookie';

const PUBLIC: AuthResult = { authMethod: 'public' };

export async function authresult(request: Request, env: Env, sessionStore: SessionStore): Promise<AuthResult> {
  const sessionId = sessionIdFrom(request, env);
  if (!sessionId) return PUBLIC;
  let session = await readSession(sessionStore, sessionId);
  if (!session) return PUBLIC;

  if (isTokenExpiringSoon(session.expires_at, 30)) {
    const outcome = await refreshUserToken(session, sessionId, sessionStore, env);
    // Refused: maybe another request of this browser refreshed it a moment
    // ago (a screen sends several at once), then the store has the new
    // tokens already. Unreachable: the session goes on as it is; only a real
    // refusal signs out.
    if (outcome !== 'unreachable') {
      const latest = await readSession(sessionStore, sessionId);
      const refreshedElsewhere = latest && latest.access_token !== session.access_token && !isTokenExpiringSoon(latest.expires_at, 0);
      if (!latest || (outcome === 'refused' && !refreshedElsewhere)) return PUBLIC;
      session = latest;
    }
  }

  // Who this is: (issuer, sub). The issuer as recorded at sign-in, never
  // read back from a token. No sub, no identity, no access.
  const claims = session.id_token ? decodeJwtPayload(session.id_token) : null;
  const text = (key: string) => (typeof claims?.[key] === 'string' ? (claims[key] as string) : undefined);
  const sub = text('sub');
  if (!sub || !session.issuer) return PUBLIC;
  return {
    authMethod: 'session',
    identity: {
      sub,
      issuer: session.issuer,
      email: text('email') ?? session.email,
      name: text('name') ?? session.name,
      emailVerified: toEmailVerified(claims?.email_verified) ?? session.email_verified,
    },
  };
}

async function readSession(sessionStore: SessionStore, sessionId: string): Promise<SessionData | null> {
  const data = await sessionStore.get(sessionId);
  return data && typeof data === 'object' && (data as SessionData).access_token ? (data as SessionData) : null;
}
