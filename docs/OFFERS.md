# Offers, e-signature and hand-off to HRIS (Phase 4)

Plan references: sections 4, 7.10, 11 and decision 11 in 1A. Code: `src/server/offers/`, `src/server/hris/bridge.ts`, routes in `src/server/rest/routes-offers.ts`,
MCP tools in `src/server/mcp/tools/offers.ts` (`docs/mcp-tools/offers.md`).

## The flow

1. Recruiter makes a **draft offer** for an application (designation, joining date, location, probation, pay as CTC plus components, letter template).
   Components must add up to the CTC. Magnet shows a live letter preview built from the template. The default template points at the HRIS's built-in **"Offer letter"**.
2. **Submit for approval.** HR (Magnet Admin) approves every offer; more steps can be added after HR in Settings > Hiring settings. The person who asked cannot approve.
3. Approvers get a **Teams card** (Approve, Reject, Open) with one-time links. Opening a link changes nothing; the approver signs in to Magnet and confirms.
4. A person **sends** the approved offer. Magnet calls the bridge: applicant, offer, signature request (all idempotent). The candidate is told in the portal and by email (no pay in either).
5. The candidate reads the offer in the portal and can accept (intent), decline, or ask for a change. Signing happens in the HRIS's e-sign.
6. HRIS sends `signature.*` webhooks. Magnet moves the offer to **signed** at once, requests the joining documents and thanks the candidate.
7. A person starts **onboarding** (hand-off). The bridge creates the Employee Onboarding (a pending Employee) or the pending Employee directly. Calling it again never makes a second one: once started (in any mode) a repeat returns the current state with `already_done: true` and pushes nothing, and the hand-off status is written only from `none` or `failed`, so a replay can never lower what HRIS already moved on (`pending`, `created`, `approved`).
8. HR approves the new joiner in HRIS; `onboarding.approved` and `employee.created` come back.
9. **Hired is a human click** (a checkbox on the hand-off, or the normal stage move). The only exception is the owner switch below.

Statuses: draft, pending_approval, approved, rejected (sent back), sent, viewed, signed, declined, expired, withdrawn.
A "stage update" in this build means the offer state, the application timeline entry `offer_signed`, the portal and Candidate 360: the pipeline has only Offer and Hired stages and moving to Hired stays a human decision.

### Owner switch: hire on signature

Settings > Hiring settings > "mark a candidate Hired as soon as the letter is signed". Off by default, cannot be changed with an API key or MCP, every use is audited as
`automation.auto_hire_on_signed` and shown on the offer timeline. This is the "specific, logged automation rule" of plan rule 5.

## Who sees pay

Pay lives only in encrypted columns (`comp_enc`, `letter_enc`, `counters_enc`, AES-256-GCM, aad = offer id). It is returned only on the offer detail, and only to roles with
`sensitive.compensation` (Magnet Admin, Recruiter, and a Hiring Manager of that job). Everyone else gets `pay_hidden: true`, `compensation: null`, `letter: null`.
Lists, analytics, Home counts, webhook payloads, audit entries, the offer timeline, portal messages and Teams cards never contain pay. Reading pay is audited (`offer.pay_viewed`).
Tests: `tests/offers/permissions.test.ts` scans every surface for the pay figures.

| Role                | Offers                                            | Pay           |
| ------------------- | ------------------------------------------------- | ------------- |
| Magnet Admin        | all, approve (HR step), settings, templates       | yes           |
| Recruiter           | all, make, submit, send, hand off                 | yes           |
| Hiring Manager      | offers of their jobs, can sit on an approval step | yes, own jobs |
| Coordinator, Viewer | read status                                       | no            |
| Interviewer, Agency | none (403)                                        | no            |

Approve, send and hand off need a **person in the web app**. An API key or MCP connection gets 403 (and MCP has no such tools).

## Bridge contract Magnet expects (stand-in: `scripts/fake-hris-bridge.ts`)

Auth `Authorization: token <key>:<secret>`. Every POST carries `Idempotency-Key`. HRIS must answer a repeated key with the first answer (header `idempotent-replayed: true`),
answer a reused key with a different body with 422, and also upsert by natural key so a lost key still cannot duplicate.

| Call                                                | Natural key           | Body (summary)                                                                                                                                    | Answer `data`                                                                 |
| --------------------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `POST /api/magnet/v1/applicants`                    | Magnet job id + email | `job{magnet_job_id,title,department,designation,location}`, `applicant{name,email,phone,...}`                                                     | `job_opening, job_applicant, created`                                         |
| `POST /api/magnet/v1/offers`                        | `magnet_offer_id`     | `action:"create"`, `job_applicant`, `template:"Offer letter"`, `signer`, `offer{designation,...,annual_ctc,components}`, `letter_sha256`          | `job_offer, signature_request, signing_url, status, created`                  |
| `POST /api/magnet/v1/offers`                        | `magnet_offer_id`     | `action:"void"`, `reason`                                                                                                                         | `status:"voided"`                                                             |
| `POST /api/magnet/v1/onboarding`                    | `magnet_offer_id`     | `mode: form_request or direct_employee`, `job_applicant`, `job_offer`, `joining_date`, `documents[{key,label,name,mime,size,sha256,url (5 min)}]` | `onboarding, employee, status` (refused with 422 unless the letter is signed) |
| `GET /api/magnet/v1/offers/status?magnet_offer_id=` |                       |                                                                                                                                                   | `status, signed_at, onboarding_status, employee`                              |

**Not in plan section 4 and therefore proposed additions to the `magnet-bridge` branch (need the owner's review):** `action:"void"` on offers, the `offers/status` read
(the safety net when a webhook is lost; Magnet works without it), and document links in the onboarding body. If the bridge answers 404 or 4xx to the status read, the timer simply skips it.
Nothing here was run against the real HRIS; the stand-in is written from this contract.

### Events from HRIS

`POST {APP_URL}/api/hris/webhook`, Standard Webhooks signature (`webhook-id`, `webhook-timestamp`, `webhook-signature`), secret(s) in `HRIS_WEBHOOK_SECRET` (comma separated for rotation).
Body `{ id, type, data }` with `data.magnet_offer_id` (or `signature_request`, `job_offer`). Used types: `signature.viewed|signed|completed|declined|expired`,
`onboarding.approved|rejected`, `employee.created`. **The exact body shape of the HRIS's outbound webhooks is Magnet's expectation and must be checked when the bridge branch lands.**
Rules: 401 on a bad signature or a timestamp older than 5 minutes; a repeated `webhook-id` is acknowledged and ignored; states only move forward; unknown offers are acknowledged and ignored;
a failure answers 500 so HRIS retries.

## Speed (pass mark: stage updates within 1 minute of signing)

Webhook path: measured 70 ms from the signature to the updated offer and timeline entry (stand-in, local). If the webhook is lost, the job `offers.reconcile` runs every minute and reads
the bridge status; worst case is the next tick (about 1 minute). Measured 36 ms for the check itself.

## Idempotency (pass mark: repeating a bridge call never duplicates)

Each bridge call goes through a ledger table (`bridge_operations`): key = kind + entity + hash of the body. A finished call is answered from the ledger without calling HRIS; a call in
progress makes a second click wait (409); a failed call is retried with the same key. Two clicks at the same moment, a crash between steps, a lost ledger and a different key all end with
one applicant, one offer, one signature request and one onboarding (`tests/offers/bridge.test.ts`).

## Teams

`src/server/offers/teams.ts`. The card is posted to the Microsoft 365 connector's "Teams ops chat webhook" through the SSRF guarded sender, only when that connector is switched on.
The buttons are `Action.OpenUrl` links to `/d/<token>` (not `Action.Submit`), so a link scanner or a forwarded message cannot decide anything. Links: 32 random bytes, only the hash is stored,
valid 72 hours (setting), approve and reject share one use, a decision in the app closes them. **Unverified:** Microsoft is retiring Office 365 connector webhooks; the Workflows (Power Automate)
webhook accepts this `message` + `attachments` shape. Check with the real tenant. Fixtures: `tests/fixtures/teams/`.

## Settings

`GET/PUT /api/v1/offers/settings`: approval chain (HR must stay in), offer validity days (7), decision link hours (72), company name for letters, the owner switch.
Env: `HRIS_URL`, `HRIS_BRIDGE_KEY`, `HRIS_BRIDGE_SECRET` (existing), `HRIS_WEBHOOK_SECRET` (secret), `HRIS_BRIDGE_POLL` (`off` stops the timer's status read),
`HRIS_WEBHOOK_PER_MIN` (default 600 per address).

## Not built / open

- Salary annexure from the HRIS's own logic: Magnet suggests a split locally (`suggestedComponents`); the HRIS's payroll stays the record. A bridge route would be needed.
- Letter PDF: the HRIS's template makes the signed PDF; Magnet only previews text.
- Candidate counter offers are recorded and shown to people who may see pay; there is no negotiation workflow. A candidate can send at most **5** change requests per offer; the sixth gets a clear message to talk to the recruiter. Accept and decline stay open.
- A decline (or change request) is written only while the offer is still `sent` or `viewed`; an offer signed or withdrawn a moment earlier is never turned into "declined", and two answers at once record one.
- `letter_hash` (and `letter_sha256` to HRIS) is `hm1:` plus an HMAC-SHA256 of the letter text keyed from `APP_ENCRYPTION_KEY` and bound to the offer id, not a plain SHA-256 (a letter with few possible values could be guessed offline). The prefix is the key version; hashes written earlier (64 hex characters) still verify (`letterHashMatches`). The HMAC uses the current `APP_ENCRYPTION_KEY` only: after a key change, old `hm1:` values stop matching until the letter is re-saved.
- `GET /outcomes` (post-hire signals for learning) is Phase 7.
