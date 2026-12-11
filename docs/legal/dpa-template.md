# Data Processing Agreement — TEMPLATE

> **Draft for legal review.** This template has not been reviewed by a lawyer. Have
> Canadian privacy counsel (and US counsel for CCPA/CPRA customers) review it before
> anyone signs it.

This Data Processing Agreement ("DPA") forms part of the agreement between
**[Customer legal name]** ("Business") and **[Agent Gate legal entity]** ("Agent Gate")
for the Agent Gate service (the "Service").

## 1. Roles

1.1 The Business is the organization responsible for (controller of) the personal
information of its end users. Agent Gate processes that information only as a service
provider on the Business's behalf.

1.2 Applicable laws include, as relevant: PIPEDA and any successor federal law; British
Columbia's PIPA; Quebec's Act respecting the protection of personal information in the
private sector (Law 25); and the California Consumer Privacy Act as amended by the CPRA.

## 2. Instructions and purpose

2.1 Agent Gate processes personal information only to provide the Service: authenticating
end users through the Business's sign-in, recording their consent, forwarding tool calls to
the Business's API, masking personal information in responses, and keeping audit records.

2.2 Agent Gate will not **sell** or **share** personal information (as those terms are
defined in the CCPA), use it for advertising, use it to train machine-learning models, or
combine it with data from other customers, and will not retain, use or disclose it outside
the direct business relationship with the Business.

## 3. Data processed

| Category | Details |
| --- | --- |
| End-user identifiers | The opaque identifier the Business provides (`sub`) |
| Consent records | Assistant, tools, period, grant and revocation events |
| Call metadata | Time, tool, outcome, latency, counts of masked fields, assistant identifier |
| Content in transit | API responses and tool arguments, processed in memory and not stored, except a sealed copy of a pending write action for at most 10 minutes |

## 4. Location and transfers

4.1 Agent Gate stores and processes personal information in Canada. Its current
subprocessors and their locations are listed at [link to subprocessors page].

4.2 Results an end user requests are delivered to the AI assistant that end user chose.
That delivery is made at the end user's direction and is disclosed on the consent screen.

## 5. Security

Agent Gate maintains the safeguards described at [link to security page], including
encryption in transit and of stored secrets, project isolation, access control with MFA,
append-only audit logs, and personal-information masking that fails closed.

## 6. Subprocessors

Agent Gate may use the subprocessors listed at [link]. It will give the Business at least
30 days' notice before adding one that stores personal information, and the Business may
object on reasonable grounds. Agent Gate imposes data protection terms on each subprocessor
no less protective than this DPA.

## 7. Incidents

Agent Gate will notify the Business without undue delay, and in any case within
**72 hours** of confirming a security incident affecting the Business's personal
information, and will provide the information reasonably needed for the Business's own
notifications to regulators and individuals.

## 8. Individual requests

Agent Gate will help the Business respond to access, correction, deletion and portability
requests, including by exporting an end user's consent history and audit records and by
deleting an end user on request, within timelines that let the Business meet its legal
deadlines (30 days in Canada, 45 days under the CCPA).

## 9. Retention and deletion

Audit records are kept for the retention period of the Business's plan. On termination,
Agent Gate deletes the Business's personal information within 30 days, except where
law requires otherwise.

## 10. Audits

Agent Gate will make available information reasonably necessary to show compliance with
this DPA, including security documentation and, when available, third-party audit reports.

## 11. Order of precedence

If this DPA conflicts with the main agreement on the processing of personal information,
this DPA prevails.

| | Business | Agent Gate |
| --- | --- | --- |
| Name | | |
| Title | | |
| Signature | | |
| Date | | |
