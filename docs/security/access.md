# Access register

Who can reach production systems. Review every quarter and after anyone joins or leaves.
Every account below must use MFA.

| System | Person | Role | MFA | Added | Last reviewed |
| --- | --- | --- | --- | --- | --- |
| GitHub `minsik-son/agent-mcp` | Founder | Owner | Required | 2026-12-10 | — |
| Supabase (production project) | Founder | Owner | Required | — | — |
| Fly.io (`agent-gate-*-ca`) | Founder | Admin | Required | — | — |
| Vercel (console) | Founder | Owner | Required | — | — |
| Domain registrar / DNS | Founder | Owner | Required | — | — |

Machine access: the `FLY_API_TOKEN` GitHub secret is a deploy-only token. Service role
keys live only in Fly secrets (see `docs/deploy.md`).

## Review log

| Date | Reviewer | Changes | Supabase settings match `supabase-settings.md`? |
| --- | --- | --- | --- |
| — | — | First review due before the production launch. | — |
