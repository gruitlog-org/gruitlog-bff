// Property-based tests (fast-check) for the helpers that read what a browser
// or an identity provider hands the BFF: cookies, tokens, paths.
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { cookieValue, sessionIdFrom } from '../src/bff/cookie';
import { base64url, fromBase64url, timingSafeEqual } from '../src/bff/crypto';
import { withoutTrailingSlashes } from '../src/bff/idp';
import { decodeJwtPayload, toEmailVerified } from '../src/bff/jwt';
import { backendPath, isKnownApiRoute } from '../src/routes/router';
import type { Env } from '../src/types';

const env = { FRONTEND_URL: 'https://gruitlog.test' } as unknown as Env;
const withCookie = (cookie: string) => new Request('https://gruitlog.test/', { headers: { Cookie: cookie } });

describe('base64url', () => {
  it('round-trips any bytes, with no +, / or padding', async () => {
    await fc.assert(
      fc.property(fc.uint8Array({ maxLength: 300 }), (bytes) => {
        const text = base64url(bytes);
        expect(text).toMatch(/^[A-Za-z0-9_-]*$/);
        expect(fromBase64url(text)).toEqual(bytes);
      }),
    );
  });

  it('timingSafeEqual agrees with ===', async () => {
    await fc.assert(
      fc.property(fc.string(), fc.string(), (a, b) => {
        expect(timingSafeEqual(a, b)).toBe(a === b);
      }),
    );
  });
});

describe('decodeJwtPayload', () => {
  const part = (value: unknown) => base64url(new TextEncoder().encode(JSON.stringify(value)));

  it('never throws, whatever the string', async () => {
    await fc.assert(
      fc.property(fc.oneof(fc.string(), fc.tuple(fc.string(), fc.string(), fc.string()).map((p) => p.join('.'))), (token) => {
        decodeJwtPayload(token);
      }),
    );
  });

  it('reads back any claims, names with accents included', async () => {
    const claims = fc.record({ iss: fc.webUrl(), sub: fc.string(), name: fc.string({ unit: 'grapheme' }), email: fc.emailAddress() });
    await fc.assert(
      fc.property(claims, (payload) => {
        expect(decodeJwtPayload(`${part({ alg: 'RS256' })}.${part(payload)}.sig`)).toEqual(payload);
      }),
    );
  });

  it('toEmailVerified: true, false or undefined only', async () => {
    await fc.assert(
      fc.property(fc.anything(), (value) => {
        expect([true, false, undefined]).toContain(toEmailVerified(value));
      }),
    );
  });
});

describe('cookies', () => {
  const name = fc.stringMatching(/^[A-Za-z0-9_-]{1,20}$/);
  const value = fc.stringMatching(/^[A-Za-z0-9_=.-]{1,40}$/);

  it('cookieValue finds a cookie among any others, = in its value included', async () => {
    await fc.assert(
      fc.property(fc.array(fc.tuple(name, value), { maxLength: 5 }), name, value, (others, wanted, v) => {
        const rest = others.filter(([n]) => n !== wanted).map(([n, x]) => `${n}=${x}`);
        const header = [...rest, `${wanted}=${v}`].join('; ');
        expect(cookieValue(withCookie(header), wanted)).toBe(v);
      }),
    );
  });

  it('never throws on any header, and a session id is only ever a well-formed one', async () => {
    await fc.assert(
      fc.property(fc.string(), fc.string(), (header, wanted) => {
        const clean = header.replace(/[^\x20-\x7e]/g, '');
        cookieValue(withCookie(clean), wanted);
        const id = sessionIdFrom(withCookie(`__Host-gruitlog_session=${clean}`), env);
        if (id !== null) expect(id).toMatch(/^[0-9a-f]{64}$/);
      }),
    );
  });
});

describe('routes', () => {
  it('only ever leads to the backend\'s organizations', async () => {
    await fc.assert(
      fc.property(fc.oneof(fc.string(), fc.string().map((s) => `organizations${s}`), fc.string().map((s) => `organizations/${s}`)).map((s) => `/api/${s}`), (path) => {
        const to = backendPath(path);
        expect(to !== null).toBe(isKnownApiRoute(path));
        if (to !== null) expect(to).toMatch(/^\/organizations(\/|$)/);
      }),
    );
  });
});

describe('withoutTrailingSlashes', () => {
  it('takes off every slash at the end and nothing else', async () => {
    await fc.assert(
      fc.property(fc.string(), fc.nat({ max: 5 }), (text, slashes) => {
        const bare = withoutTrailingSlashes(text);
        expect(bare.endsWith('/')).toBe(false);
        expect(/^\/*$/.test(text.slice(bare.length)) && text.startsWith(bare)).toBe(true);
        expect(withoutTrailingSlashes(text + '/'.repeat(slashes))).toBe(bare);
      }),
    );
    expect(withoutTrailingSlashes('https://login.test/realms/a//')).toBe('https://login.test/realms/a');
  });

  it('stays fast on a long run of slashes in the middle', () => {
    const long = `https://login.test${'/'.repeat(200_000)}x`;
    const start = performance.now();
    expect(withoutTrailingSlashes(long)).toBe(long);
    expect(performance.now() - start).toBeLessThan(1000);
  });
});
