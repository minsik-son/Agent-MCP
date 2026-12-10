# Production Supabase settings (B-23, PR-17)

The production project must match this page. Check it after any change in the
Supabase dashboard, and when a new environment is created. `supabase/config.jsonc`
mirrors it for local development where Supabase offers the same setting.

Project: region **Canada (Central), `ca-central-1`** (Montreal). Plan: Pro or higher
(leaked-password protection needs Pro).

## Authentication → Sign In / Providers → Email

| Setting | Value | Local (`config.jsonc`) |
| --- | --- | --- |
| Enable email provider | On | `auth.email.enable_signup: true` |
| Confirm email | **On** | `auth.email.enable_confirmations: true` |
| Secure email change (both addresses) | On | `auth.email.double_confirm_changes: true` |
| Minimum password length | **8** | `auth.minimum_password_length: 8` |
| Password requirements | None (length + leak check instead) | `auth.password_requirements: ""` |
| Prevent use of leaked passwords | **On** (HaveIBeenPwned) | Not available locally |

## Authentication → Multi-Factor

| Setting | Value | Local |
| --- | --- | --- |
| TOTP (authenticator app) | **Enabled** (enroll and verify) | `auth.mfa.totp.*: true` |
| Phone MFA | Off | Off |

The console does not yet ask for a second factor; the setting is on so owners can enrol
and so it is ready when the console adds the challenge step.

## Authentication → URL Configuration

| Setting | Value |
| --- | --- |
| Site URL | `https://app.agentgate.example` |
| Redirect URLs | `https://app.agentgate.example/auth/confirm` only |

## API keys and database

| Item | Rule |
| --- | --- |
| `service_role` key | Only in Fly secrets of `agent-gate-auth-ca` and `agent-gate-gateway-ca`. Never in Vercel or the browser. |
| `anon` / publishable key | Vercel (`NEXT_PUBLIC_SUPABASE_*`) only. |
| RLS | On for every table in `public` (every migration adds policies or none). |
| Extensions | `pg_cron` on (audit partitions, expired approval wipe). |
| Network restrictions | Optional: allow the Fly egress IPs of both apps and Vercel. |
| Point-in-time recovery | On when the plan allows. |

## Who checks

Before the first production deploy and every quarter after, the owner compares the
dashboard with this page and notes the date in `docs/security/access.md` (PR-18).
