# MCP tools: verification and portal messages (Phase 4)

Writes take `dry_run` (default `true`). **Not available over MCP:** recording the decision on a background check result (a person does). **Web app only (an MCP connection gets 403; `dry_run` works and says `requires_web_session`):** accepting a document, recording an employer answer, ordering a check with `consent_recorded_by_staff=true`. Sending a document back stays open.

| Tool                                 | Kind  | What it does                                                                         |
| ------------------------------------ | ----- | ------------------------------------------------------------------------------------ |
| `verification_gate`                  | read  | Is the application ready for its final offer, and what blocks it                     |
| `checklists_list`                    | read  | Document checklists                                                                  |
| `documents_list`                     | read  | Requested and uploaded documents with review state                                   |
| `documents_request`                  | write | Ask the candidate for the checklist documents (`stage`: pre_offer, pre_joining, all) |
| `documents_review`                   | write | Send back a document with a note (accept is web app only; needs a clean virus scan)  |
| `documents_link`                     | read  | 5 minute link to the file, audited                                                   |
| `employer_verifications_list`        | read  | Employer checks with status, reminders, answer, items to verify                      |
| `employer_verification_create`       | write | Email a past employer a secure form (needs the candidate's consent)                  |
| `employer_verification_send`         | write | Send a saved draft                                                                   |
| `employer_verification_remind`       | write | Chase with a fresh link (the old link stops working)                                 |
| `employer_verification_cancel`       | write | Cancel; the employer's link stops working                                            |
| `employer_verification_record_reply` | write | Dry run only over MCP: writing the answer down is web app only                       |
| `background_checks_list`             | read  | Checks and the vendor that is switched on                                            |
| `background_check_order`             | write | Order (needs the candidate's portal tick; staff say-so is web app only)              |
| `background_check_refresh`           | write | Ask the vendor for the status                                                        |
| `background_check_cancel`            | write | Cancel a running check                                                               |
| `hiring_settings_get`                | read  | Per job: gate, background check requirement, checklist, letter template              |
| `hiring_settings_set`                | write | Change those settings                                                                |
| `portal_messages_list`               | read  | Message thread with the candidate                                                    |
| `portal_message_send`                | write | Message the candidate in the portal (no pay or private details)                      |
