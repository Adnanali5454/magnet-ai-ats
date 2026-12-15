# MCP tools: intake (Phase 1 part B)

Same rules as every Magnet tool: writes take `dry_run` (default `true`: nothing changes, you get what would happen), every call is permission checked as the person behind the API key,
and personal data reads are audited. Only Magnet Admin, Recruiter and Coordinator can use intake tools. Spreadsheet and file content is passed as base64.

| Tool                                        | Kind  | What it does                                                                                             |
| ------------------------------------------- | ----- | -------------------------------------------------------------------------------------------------------- |
| `intake_batches_list`                       | read  | Recent batches with counts (in progress, parsed, needs review, duplicate, failed)                        |
| `intake_batch_status`                       | read  | One batch: counts, `done`, and failed files with the plain reason                                        |
| `intake_items_list`                         | read  | Files of a batch, filter by status                                                                       |
| `intake_review_queue`                       | read  | People whose fields need a look, lowest quality first                                                    |
| `intake_item_get`                           | read  | Parsed profile, confidence per field, flags, parse details                                               |
| `intake_quality`                            | read  | Parsing quality numbers                                                                                  |
| `duplicates_list`                           | read  | Probable duplicate pairs                                                                                 |
| `candidate_flags`, `intake_flags_list`      | read  | Manipulation flags with the exact text                                                                   |
| `intake_import_preview`                     | read  | Dry run of a CSV or XLSX                                                                                 |
| `intake_batch_create`                       | write | Start a batch for a job or a talent pool                                                                 |
| `intake_upload_resumes`                     | write | Add up to 20 files (or a ZIP) to a batch. Dry run checks types, ZIP safety and what was already received |
| `intake_batch_retry`, `intake_batch_cancel` | write | Retry failed files, stop a batch                                                                         |
| `intake_item_edit`, `intake_item_approve`   | write | Fix parsed fields, mark as checked                                                                       |
| `intake_import_run`                         | write | Import a spreadsheet; re-running creates no duplicates                                                   |
| `duplicates_decide`                         | write | Merge or keep separate                                                                                   |
| `candidates_merge`, `merges_undo`           | write | Merge two records (7 day undo), undo a merge                                                             |
| `flags_decide`                              | write | Dismiss or confirm a flag (never changes a score)                                                        |
| `intake_submit_application`                 | write | One application from an agent or script                                                                  |

Example, upload then check:

1. `intake_batch_create` `{ "name": "Campus drive", "job_id": "...", "dry_run": false }`
2. `intake_upload_resumes` `{ "batch_id": "...", "files": [{ "filename": "cv.pdf", "content_base64": "..." }], "dry_run": false }`
3. `intake_batch_status` until `done` is true, then `intake_review_queue`.
