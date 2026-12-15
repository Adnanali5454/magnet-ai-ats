# Background and document verification (Phase 4, plan 7.17)

Code: `src/server/verification/`, panel `src/components/verification/VerificationPanel.tsx`, REST `routes-verification.ts`, MCP `docs/mcp-tools/verification.md`.

## Document checklist

Checklists (`checklist_templates`) list items: key, label, kind (id, address, education, experience, payslip, pan, other), required, stage (`pre_offer` or `pre_joining`), accepted types (pdf, image), max MB.
Resolution per job: the job's own setting, else a checklist naming the job, else one for the job's employment type, else the default ("Standard documents").
The candidate uploads in the portal. Checks: **type from the file bytes** (not the name), size, virus scan (ClamAV when `CLAMAV_HOST` is set; otherwise only the EICAR test string is caught and the record says `skipped`). **The scan fails closed:** a document can be accepted, and travels with the hand-off, only when its scan is `clean`.
`skipped` (no scanner) and `error` (scanner unreachable) are retryable states: the timer `verification.rescan_documents` (every 10 minutes) scans them again from storage; a clean answer lets a person accept, an infected answer removes the file and sends the item back to the candidate.
The gate and the hand-off list also treat an accepted but never scanned document as missing. With no scanner configured nothing can be accepted, so set `CLAMAV_HOST` before using the checklist for real.
A person accepts (web app only, an API key or MCP connection gets 403) or sends back with a note (any caller). Files sit in the storage adapter (S3 or local) under server chosen keys; staff download through 5 minute links and every download is audited.
Pre-joining items are requested automatically when the letter is signed and travel with the hand-off (accepted ones, as short-lived links).
Not built: content checks beyond file type (OCR of PAN and so on), AI date/gap consistency check from plan 7.17.

## Employer verification

Needs the candidate's agreement (portal tick, or a person in the web app records it with a note; an API key cannot record it for the candidate). Magnet emails the employer's HR a link to a short form (`/v/<token>`): confirm, title, dates, reason for leaving, rehire, note.
The link works once for 14 days; a reminder (every 3 days, at most 2, by the daily job `verification.chase` or the Remind button) carries a fresh link and kills the old one; after 14 days the request closes.
The agreement is checked again whenever an email leaves (sending a draft, a reminder by hand or by the timer). If the candidate withdrew it in the portal, the request is cancelled, the employer's link stops working and nothing is sent; withdrawing also cancels every open request and running background check of that candidate at once.
An email that no provider took (`sent: false`) is a failure: a new check is saved as a draft, a draft stays a draft, a reminder keeps the old link and count.
A person can record an answer that came by email or phone (**web app only**; an API key or MCP connection gets 403, `dry_run` works and says `requires_web_session`). Differences from the claim are listed as **items to verify** (title differs, dates differ by 2 months or more, "cannot confirm", "would not rehire"), never as a verdict.
The reply is stored as text and shown escaped; it is never given to a model as instructions. The employer's address is stored encrypted and shown masked.

## Background check vendors

One adapter interface (`vendors/types.ts`): order, status, cancel, optional signed webhook parse. One vendor is built: **sandbox** (invented results from fixtures; the candidate email tag `+review`, `+adverse`,
`+slow`, `+fail` picks the scenario). It is a connector, "Background checks (sandbox vendor)", in the Connector Control Center: the vendor is usable only while that connector is switched on, and refused in
production unless `BGV_ALLOW_SANDBOX=on`. Add a real vendor by writing an adapter, registering it and adding a `bgv_<id>` connector. Results are coarse (clear, review, adverse) plus a line per check; per check lines are
visible to Magnet Admin, Recruiter and Coordinator only. **A result never rejects or holds anyone**; a person reads it and records a decision (web app only). Ordering with `consent_recorded_by_staff=true` ("I hold their written agreement") is also web app only; the candidate's own portal tick works for keys.
Vendor answers only move **forward** (requested, in progress, complete; failed and cancelled are final) and a replayed or late older state is ignored. When the result or the lines of a finished check change, the earlier review is cleared and the gate closes again until a person reads the new result (a later "adverse" after "cleared" reopens the gate).

## The gate

When a job has "Verify before the final offer" on (Job > Offer and verification), `sendOffer` is refused until: all required `pre_offer` documents are accepted, no employer request is open, and (if required) a background check
is complete and either clear or recorded as read by a person. Magnet Admin can override with a reason (stored on the offer, in the timeline and the audit log). `GET /api/v1/applications/{id}/verification-gate` lists the blockers.

## DigiLocker

Not built. See `docs/sources/digilocker.md`. Connector "DigiLocker" is listed in the Control Center as waiting; `DIGILOCKER_ENABLED` stays off.
