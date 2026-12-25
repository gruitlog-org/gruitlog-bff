// A pretend login provider for local development: npm run dev:login, then
// http://localhost:8893. You type any name and e-mail address and you are
// that person. No accounts, no internet.
//
// Not part of the Worker, only listens on this computer, and only ever sends
// people back to http://localhost:8887. Its tokens are not signed: nothing
// real may ever be pointed at it.
import http from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const escape = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');

export function startDevLogin({ port = 8893, client = 'gruitlog-local', secret = 'local-only', allowed = ['http://localhost:8887/callback', 'http://127.0.0.1:8887/callback'] } = {}) {
  const codes = new Map(); // code -> who, for which PKCE challenge
  const tokens = new Map(); // access and refresh token -> who
  let issuer;

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, issuer);
    const send = (status, body, type = 'application/json') => res.writeHead(status, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store' }).end(type === 'application/json' ? JSON.stringify(body) : body);
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const form = new URLSearchParams(raw);

    if (url.pathname === '/.well-known/openid-configuration') {
      return send(200, { issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, userinfo_endpoint: `${issuer}/userinfo`, end_session_endpoint: `${issuer}/logout` });
    }
    if (url.pathname === '/authorize') {
      const q = req.method === 'POST' ? form : url.searchParams;
      if (q.get('client_id') !== client || !allowed.includes(q.get('redirect_uri')) || q.get('code_challenge_method') !== 'S256') return send(400, 'Unknown client, address or missing PKCE.', 'text/plain');
      if (req.method !== 'POST') {
        const hidden = ['client_id', 'redirect_uri', 'state', 'code_challenge', 'code_challenge_method'].map((k) => `<input type="hidden" name="${k}" value="${escape(q.get(k) ?? '')}">`).join('');
        return send(200, `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width"><title>Pretend sign-in</title>
<style>body{font:16px system-ui;max-width:24rem;margin:3rem auto;padding:0 1rem}button{display:block;width:100%;padding:.8rem;margin:.4rem 0;font:inherit;cursor:pointer}input:not([type=hidden]){display:block;width:100%;box-sizing:border-box;padding:.6rem;margin:.4rem 0;font:inherit}</style>
<h1>Who are you today?</h1><p>Local development only. Nobody is checked. An address @brouwerij.test may create the brewery.</p>
<form method="post">${hidden}<input name="name" placeholder="Name" aria-label="Name" required><input name="email" type="email" placeholder="E-mail" aria-label="E-mail" required><button>Sign in</button></form></html>`, 'text/html');
      }
      const email = String(q.get('email')).trim().toLowerCase();
      const code = randomBytes(16).toString('hex');
      codes.set(code, { person: { sub: `dev-${createHash('sha256').update(email).digest('hex').slice(0, 16)}`, email, name: q.get('name') || email, email_verified: true }, challenge: q.get('code_challenge') });
      const back = new URL(q.get('redirect_uri'));
      back.searchParams.set('code', code);
      back.searchParams.set('state', q.get('state') ?? '');
      return res.writeHead(302, { Location: back.href }).end();
    }
    if (url.pathname === '/token' && req.method === 'POST') {
      if (form.get('client_id') !== client || form.get('client_secret') !== secret) return send(401, { error: 'invalid_client' });
      let person;
      if (form.get('grant_type') === 'refresh_token') person = tokens.get(form.get('refresh_token'));
      else {
        const login = codes.get(form.get('code'));
        codes.delete(form.get('code'));
        if (login && createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url') === login.challenge) person = login.person;
      }
      if (!person) return send(400, { error: 'invalid_grant' });
      const access = randomBytes(16).toString('hex');
      const refresh = randomBytes(16).toString('hex');
      tokens.set(access, person).set(refresh, person);
      const now = Math.floor(Date.now() / 1000);
      return send(200, { access_token: access, refresh_token: refresh, token_type: 'Bearer', expires_in: 3600, id_token: `${b64({ alg: 'none' })}.${b64({ iss: issuer, aud: client, iat: now, exp: now + 3600, ...person })}.` });
    }
    if (url.pathname === '/userinfo') {
      const person = tokens.get((req.headers.authorization ?? '').replace(/^Bearer /, ''));
      return person ? send(200, person) : send(401, { error: 'invalid_token' });
    }
    if (url.pathname === '/logout') {
      const to = url.searchParams.get('post_logout_redirect_uri') ?? '';
      return res.writeHead(302, { Location: allowed.some((a) => new URL(a).origin === to.replace(/\/$/, '')) ? to : allowed[0].replace('/callback', '/') }).end();
    }
    send(404, { error: 'not_found' });
  });
  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => {
      issuer = `http://localhost:${server.address().port}`;
      resolve({ issuer, close: () => server.close() });
    });
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { issuer } = await startDevLogin();
  console.log(`Pretend login provider on ${issuer} (local development only)`);
}
