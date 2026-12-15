# MCP tools: offers (Phase 4)

Writes take `dry_run` (default `true`) and run as the person behind the API key. **Not available over MCP on purpose:** approving or sending back an offer, sending it, handing a joiner to HRIS
(a person does these in the web app). Pay appears only if the person behind the key has the compensation privilege. Ask Magnet does not get these tools.

| Tool                     | Kind  | What it does                                                                                                                                                   |
| ------------------------ | ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `offers_list`            | read  | Offers you may see (no pay): filter `status`, `job_id`, `application_id`, `q`                                                                                  |
| `offers_get`             | read  | One offer with approvals, timeline, HRIS ids; pay and letter only with the privilege (audited)                                                             |
| `offers_for_application` | read  | Offers of one application                                                                                                                                      |
| `offers_templates`       | read  | Letter templates                                                                                                                                               |
| `offers_settings`        | read  | Approval chain, validity days, link hours, hire-on-signature switch                                                                                            |
| `offers_analytics`       | read  | Acceptance rate, hours to sign, decline reasons, counters                                                                                                      |
| `offers_create`          | write | Draft offer `{application_id, joining_date, location, compensation{currency,annual_ctc,components[]}, ...}`; dry run validates and lists missing letter fields |
| `offers_update`          | write | Change a draft or sent-back offer                                                                                                                              |
| `offers_submit`          | write | Ask HR to approve (Teams card goes out)                                                                                                                        |
| `offers_withdraw`        | write | Withdraw an unsigned offer; cancels the signature request                                                                                                      |
| `offers_refresh`         | write | Re-read one offer from HRIS                                                                                                                                |
