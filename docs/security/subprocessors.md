# Subprocessors and data locations

Agent Gate stores and processes customer data only in Canada. Last reviewed: 2026-12-11.

| Subprocessor | What they do for us | Data they hold | Location | Security reports |
| --- | --- | --- | --- | --- |
| Supabase, Inc. | Postgres database, console sign-in | Projects, consent records, audit metadata, encrypted secrets, console accounts | Canada, Montreal (`ca-central-1`, AWS) | SOC 2 Type II (on request via Supabase dashboard) |
| Fly.io, Inc. | Runs the gateway and the authorization server | Data in transit and in memory only; application logs without personal data | Canada, Toronto (`yyz`) | SOC 2 Type II (on request) |
| Vercel, Inc. | Hosts the console and website | Console pages; no end-user data | Canada, Montreal (`yul1`) for functions | SOC 2 Type II (on request) |
| GitHub, Inc. | Source code and CI | Code only, no customer data | United States | SOC 2 Type II |

Not subprocessors: the AI assistant a customer connects (for example Claude or ChatGPT)
is chosen by that customer, receives tool results under its own terms, and is named on
the consent screen.

We give businesses 30 days' notice by email before adding a subprocessor that holds customer data.
