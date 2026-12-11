# Information for your privacy impact assessment (Quebec Law 25)

Businesses subject to Quebec's Law 25 must assess a transfer of personal information
outside Quebec before it happens. This page gives the facts about Agent Gate for that
assessment. It is not legal advice.

## Role

Agent Gate is a **service provider** acting on the business's instructions. The business
remains responsible for the personal information.

## What personal information Agent Gate handles

| Data | Stored? | Where |
| --- | --- | --- |
| Opaque customer id chosen by the business (`sub`) | Yes, until the business deletes the user | Database, Montreal |
| Consent records (assistant, tools, period, changes) | Yes, append-only | Database, Montreal |
| Call metadata (time, tool, status, masking counts, assistant) | Yes, per plan retention | Database, Montreal |
| API responses passing to the assistant | No, in memory only, masked first | Processed in Toronto |
| Tool arguments | No (only a sealed copy of a pending write action, deleted on decision or after 10 minutes) | Processed in Toronto |
| Names, emails, phone numbers, IP addresses of customers | No | — |

## Where it goes

1. **Agent Gate**: Canada only. Database in Montreal (Quebec); servers in Toronto (Ontario).
   The Toronto processing is a transfer outside Quebec, within Canada.
2. **The AI assistant the customer connects**: chosen by the customer, possibly outside
   Canada (for example in the United States). The consent screen says so and names the assistant.

## Safeguards

- Customer consent per assistant, per tool and per period, in English or French; write
  actions off by default and approved one by one.
- Masking of personal information before results leave Agent Gate; if masking fails, nothing is sent.
- Encryption in transit (TLS) and of stored secrets (AES-256-GCM, keys outside the database).
- Project isolation with row-level security; access limited to the founder with MFA.
- Revocation by the customer at any time, effective within about a minute.
- Incident notification to the business within 72 hours (`incident-response.md`).
- Subprocessors and locations: `subprocessors.md`.
