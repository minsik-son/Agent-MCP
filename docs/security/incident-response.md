# Incident response

Applies to any event that may have exposed, changed or destroyed customer data, or stopped
the service. Owner: the founder (incident lead) until a team exists.

## 1. Detect and open (hour 0)

- Sources: Fly and Supabase alerts, audit log anomalies (spikes in `denied`), reports to
  `security@agentgate.example`, dependency or secret-scan alerts.
- Open an entry in the incident register below with time, reporter and first facts.

## 2. Contain (as fast as possible)

| Situation | Action |
| --- | --- |
| Leaked signing key (`AUTH_JWKS`, `ASSERTION_JWKS`) | Publish a new key, remove the old one from the JWKS, redeploy |
| Leaked KEK (`AG_KEK_V1`) | Add `AG_KEK_V2`, re-encrypt secrets, ask affected businesses to rotate their handoff/OIDC/API key secrets |
| Leaked service role key | Rotate it in Supabase, update Fly secrets |
| A project abused | Suspend the project (all its calls stop) |
| A connection abused | Revoke the consent from the console |

## 3. Assess (within 48 hours)

Which projects, which end users (by opaque id), what data, since when. Use `audit_logs`,
`consent_events`, `admin_events` and Fly logs.

## 4. Notify

- **Businesses**: affected businesses within **72 hours** of confirming an incident that
  involves their data, with what we know, what we did and what they should do.
- Businesses are responsible for notifying their own customers and regulators (they are
  the controller). We give them what they need for:
  - PIPEDA: report to the Office of the Privacy Commissioner and notify individuals when
    there is a real risk of significant harm.
  - Quebec Law 25: report to the Commission d'accès à l'information and notify individuals
    for a confidentiality incident with a risk of serious injury.
  - US state laws (e.g. California) where the business's customers live.
- Our own breach record is kept for **at least 24 months** (PIPEDA).

## 5. Recover and learn

Fix the cause, confirm with tests, write a short post-incident review within 2 weeks, and
update this page or the threat model.

## Incident register

| ID | Opened | Closed | Summary | Data affected | Businesses notified (when) | Review |
| --- | --- | --- | --- | --- | --- | --- |
| — | — | — | No incidents recorded. | — | — | — |
