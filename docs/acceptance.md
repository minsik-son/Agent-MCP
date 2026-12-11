# MVP acceptance (PR-18)

The seven-step scenario from `docs/architecture.md` (G, "MVP 수용 시나리오"), with
the demo store (`apps/demo-shop`) as the business.

**Status on 2026-12-11: every step is covered by automated tests in this repository.
The runs in claude.ai and Claude Code have not happened yet**, because they need the
public deployment (`docs/deploy.md`): claude.ai can only reach an https MCP URL on the
internet. Fill in the two right-hand columns after deploying.

| # | Step | Automated evidence (passes in CI) | claude.ai | Claude Code |
| --- | --- | --- | --- | --- |
| 1 | Sign up, upload the demo spec, turn on 2 read tools | `apps/demo-shop/src/e2e.test.ts` "becomes three read tools and one write tool" (spec → tools, no warnings); console upload and enable are Server Actions without UI tests | ☐ | ☐ |
| 2 | Add the MCP URL as a custom connector, advanced settings empty | `apps/gateway/src/auth.test.ts` "discovery (D-2)": 401 with `resource_metadata`, Protected Resource Metadata; `apps/auth/src/app.test.ts` "runs end to end with the development login and issues a JWT for the MCP URL" | ☐ | ☐ |
| 3 | Browser goes through the demo store's sign-in to the consent screen | `apps/demo-shop/src/e2e.test.ts` "signs in first, then hands back the customer id" (HS256) and the ES256 case, both checked by apps/auth's `verifyHandoff`; `apps/auth/src/handoff.test.ts` for the browser flow | ☐ | ☐ |
| 4 | Pick one read tool, 30 days; only that tool shows | `apps/auth/src/consent.test.ts` "writes the consent, its tools and a granted event"; `apps/gateway/src/auth.test.ts` "lists only the read tools the user allowed" | ☐ | ☐ |
| 5 | Look up orders: email and phone masked, console audit shows one `ok` row with masking counts | `apps/demo-shop/src/e2e.test.ts` "shows customer A only A's orders, masked"; `apps/gateway/src/app.test.ts` "writes one row per call … without values" | ☐ | ☐ |
| 6 | Revoke on the connections page; a minute later the call fails and the assistant asks to reconnect | `apps/auth/src/connections.test.ts` "lists only the user's own connections and revokes one; refresh then fails"; `apps/gateway/src/auth.test.ts` "stops honouring a revoked consent within 31 seconds" | ☐ | ☐ |
| 7 | Repeat 2–6 in Claude Code (loopback redirect) | `apps/auth/src/consent.test.ts` "warns about loopback redirects only"; the flows above use a loopback redirect URI | — | ☐ |

Also covered (beyond the seven steps): write actions need a per-call approval
(`apps/gateway/src/approval.test.ts`, `apps/auth/src/approve.test.ts`), the 61st call in a
minute is refused (`apps/gateway/src/rate-limit.test.ts`), and production refuses `http://`
APIs (`apps/gateway/src/app.test.ts` "production upstream rules").

## How to run it after deploying

1. Deploy auth and the gateway (`docs/deploy.md`) and the console (Vercel), and host the demo
   store somewhere public with `DEMO_PUBLIC_URL`, `AUTH_ISSUER`, `GATEWAY_ISSUER` and a handoff key.
2. Follow `docs/demo-shop.md` to create the project and upload the spec. Note how long it
   takes from sign-up to tools on (target: under 15 minutes).
3. claude.ai: Settings → Connectors → Add custom connector → paste the MCP URL. Sign in as
   `avery.chen@example.com`, choose `listOrders` only, 30 days. Ask "What are my recent orders?"
4. Check the console audit log, then revoke at `/connections?project=<slug>`, wait a minute,
   and ask again.
5. Claude Code: `claude mcp add --transport http maple <MCP URL>`, then `/mcp` to sign in,
   and repeat steps 3–4.

## Results

| Date | Client | Steps passed | Notes | By |
| --- | --- | --- | --- | --- |
| — | claude.ai | — | Not run yet (needs deployment) | — |
| — | Claude Code | — | Not run yet (needs deployment) | — |
