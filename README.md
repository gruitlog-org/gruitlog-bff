# gruitlog-bff

gruitlog's front door, and its only public Worker: signs people in (OpenID
Connect), keeps the session, and passes requests on to
[gruitlog-backend](https://github.com/gruitlog-org/gruitlog-backend) (the API) and
[gruitlog-frontends](https://github.com/gruitlog-org/gruitlog-frontends) (the
screens). What gruitlog is, and how the parts fit:
[gruitlog](https://github.com/gruitlog-org/gruitlog).

| Address | |
|---|---|
| `/` | the brewhouse, for a phone |
| `/console` | the console |
| `/api/organizations…` | the API; nothing under `/api` works without a session |
| `/login`, `/callback`, `/logout`, `/whoami` | signing in and out |
| `/version`, `/health` | public |

The browser only ever holds a session id, in an http-only cookie. The tokens
are in KV, encrypted with a key that only that cookie has.

## Run it

Everything at once: `node dev.mjs` in the `gruitlog` repo. By itself:

```sh
cp .dev.vars.example .dev.vars   # works as it is
npm ci
npm run dev:login                # a pretend login provider: type who you are
npm run dev                      # in another terminal, http://localhost:8887
```

`npm test`, `npm run typecheck`. It runs on Node too: `npm run build:node`.

Before a first deploy: a KV namespace (its id in `wrangler.jsonc`),
`FRONTEND_URL`, and the secrets `.dev.vars.example` names, except the
`*_LOCAL_URL` ones.

## Where it comes from

Started from [arcanum-bff](https://github.com/arcanum-pos/arcanum-bff) at
`d01aab2`. A security fix there after that commit may be needed here too.

AGPL-3.0-or-later.
