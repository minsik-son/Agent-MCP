# Deploying Agent Gate (PR-17)

Two Fly.io apps in Toronto (`yyz`), two machines each, and the console on Vercel.
The design named Montreal (`yul`), which Fly has retired; Toronto keeps everything
in Canada, and the database stays in Supabase `ca-central-1` (Montreal).

| App | Config | Image | Public host |
| --- | --- | --- | --- |
| Authorization server | `fly.auth.toml` | `apps/auth/Dockerfile` | `auth-ca.agentgate.example` |
| Gateway | `fly.gateway.toml` | `apps/gateway/Dockerfile` | `mcp-ca.agentgate.example` |

Replace `agentgate.example` with the real domain in both `fly.*.toml` files first.

## One-time setup

```sh
fly apps create agent-gate-auth-ca
fly apps create agent-gate-gateway-ca
fly ips allocate-egress --app agent-gate-gateway-ca   # fixed egress IP for businesses' allow lists (ADR-5)
fly certs add auth-ca.agentgate.example --app agent-gate-auth-ca
fly certs add mcp-ca.agentgate.example --app agent-gate-gateway-ca
```

### Secrets

Generate keys locally and set them; never commit them.

| Secret | App | How to make it |
| --- | --- | --- |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | both | Supabase dashboard → API |
| `AG_KEK_V1` | both (same value) | `openssl rand -base64 32` |
| `AUTH_JWKS` | auth | private ES256 JWKS, current key first (`node -e` with `crypto.generateKeyPairSync("ec",{namedCurve:"P-256"})`, export as JWK, add `kid`) |
| `AUTH_COOKIE_KEYS` | auth | two random strings, comma-separated |
| `ASSERTION_JWKS` | gateway | another private ES256 JWKS (not the same as `AUTH_JWKS`) |

```sh
fly secrets set --config fly.auth.toml SUPABASE_URL=… SUPABASE_SERVICE_ROLE_KEY=… AG_KEK_V1=… AUTH_JWKS='…' AUTH_COOKIE_KEYS=…
fly secrets set --config fly.gateway.toml SUPABASE_URL=… SUPABASE_SERVICE_ROLE_KEY=… AG_KEK_V1=… ASSERTION_JWKS='…'
```

Both apps refuse to start in production when any of these is missing or a URL is not https.

## Deploy

By hand, from the repository root:

```sh
fly deploy --config fly.auth.toml
fly deploy --config fly.gateway.toml
fly scale count 2 --config fly.auth.toml --region yyz
fly scale count 2 --config fly.gateway.toml --region yyz
curl https://auth-ca.agentgate.example/healthz
curl https://mcp-ca.agentgate.example/healthz
```

From CI: create a deploy token (`fly tokens create deploy`), save it as the GitHub secret
`FLY_API_TOKEN`, and set the repository variable `FLY_DEPLOY` to `true`. Every push to
`main` then deploys auth, then the gateway, after tests, the secret scan and the image builds pass.

## Default limits

The gateway allows 60 calls per minute per consent and 600 per project
(`RATE_LIMIT_CONSENT_PER_MIN`, `RATE_LIMIT_PROJECT_PER_MIN` in `fly.gateway.toml`).
They are counted per machine, so with two machines a burst can reach up to twice that;
PR-22 adds a shared counter. A refused call is a tool error and an audit row with
`denied` / `rate_limited`.

## Database

Apply `supabase/migrations/` to the production project with `supabase db push`, then
check the Auth settings against `docs/security/supabase-settings.md`.
