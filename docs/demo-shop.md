# Demo shop (Maple Tea Co.)

`apps/demo-shop` is a small fake online store that plays the part of an Agent Gate
customer. It has everything a real business adds to use Agent Gate:

| What | Where | Design |
| --- | --- | --- |
| Its own sign-in (demo passwords shown on the page) | `/login` | — |
| Connect URL for the signed handoff | `/agent-gate/connect` | ADR-1 |
| ES256 handoff public keys (only when ES256 is used) | `/.well-known/jwks.json` | ADR-1 |
| OpenAPI spec to upload | `/openapi.json` | D-1 |
| API that checks the gateway's user assertion | `/api/*` | ADR-2 |

All customer data is made up (`example.com` emails, `555` phone numbers).

## Accounts

| Customer id (`sub`) | Email | Password |
| --- | --- | --- |
| `cus_1001` | `avery.chen@example.com` | `maple-avery` |
| `cus_1002` | `jordan.tremblay@example.com` | `maple-jordan` |

## Settings

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT`, `HOST` | `8790`, `127.0.0.1` | Where it listens |
| `DEMO_PUBLIC_URL` | `http://localhost:8790` | Public URL. The API is `<url>/api`, and the assertion `aud` must be this origin |
| `DEMO_PROJECT_SLUG` | `demo-shop` | The project's slug in the console (the handoff `iss`) |
| `AUTH_ISSUER` | `http://localhost:8788` | Agent Gate's apps/auth |
| `GATEWAY_ISSUER` | `http://localhost:8787` | The gateway's `GATEWAY_PUBLIC_URL` (the assertion `iss`) |
| `GATEWAY_JWKS_URL` | `<GATEWAY_ISSUER>/.well-known/jwks.json` | The gateway's public keys |
| `DEMO_HANDOFF_SECRET` | — | HS256: the handoff secret the console showed |
| `DEMO_HANDOFF_JWKS` | — | ES256 instead: a private JWKS (`{"keys":[{…,"kid":"…","d":"…"}]}`) |
| `DEMO_API_KEY` | — | Optional: require this in `X-Api-Key` (for "Agent-Gate-Assertion header" mode) |

## Walkthrough (about 15 minutes)

1. Start apps/auth (`pnpm dev:auth`), the gateway (`pnpm dev:gateway`), the console (`pnpm dev:web`)
   and the shop (`pnpm dev:demo`). For a local shop the gateway needs `ALLOW_PRIVATE_UPSTREAMS=true`.
2. In the console, create a project with the slug you put in `DEMO_PROJECT_SLUG`.
3. Upload `http://localhost:8790/openapi.json` (download it first). You get three read tools
   (`getMyProfile`, `listOrders`, `getOrder`) and one write tool (`cancelOrder`), and the
   `x-agent-gate-pii` marks become masking rules. Enable the tools you want.
4. Base URL: the spec's server (`<DEMO_PUBLIC_URL>/api`).
5. Sign-in: choose **Signed handoff**, connect URL `<DEMO_PUBLIC_URL>/agent-gate/connect`.
   - HS256: create the secret, then restart the shop with `DEMO_HANDOFF_SECRET=<secret>`.
   - ES256: set the JWKS URL to `<DEMO_PUBLIC_URL>/.well-known/jwks.json` and start the shop with `DEMO_HANDOFF_JWKS`.
6. "How your API knows the user": keep **Authorization: Bearer** (the default).
7. Add the project's MCP URL to an MCP client. The browser goes through the shop's sign-in
   and lands on the Agent Gate consent screen.

Avery's connection only ever sees Avery's orders: the shop reads the customer from the
assertion's `sub`, and another customer's order id answers 404. Cancelling an order asks
the customer to approve it first (PR-21), and the shop honours the `Idempotency-Key`.
