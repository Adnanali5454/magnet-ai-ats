# MCP tools: careers site (Phase 1 part C)

Same rules as every Magnet tool: writes take `dry_run` (default `true`: nothing changes, you get what would happen), every call is permission checked as the
person behind the API key, and every change is audited. Only Magnet Admin and Recruiter can use these tools (`careers.manage`). REST twins are under
`/api/v1/careers/*` and `/api/v1/jobs/{id}/(careers|sources|links|job-posting)`; see `/api/openapi.json`.

| Tool                         | Kind  | What it does                                                                                             |
| ---------------------------- | ----- | -------------------------------------------------------------------------------------------------------- |
| `careers_page_get`           | read  | Draft, live version and version history of the careers home page (Puck JSON)                             |
| `careers_page_save_draft`    | write | Save Puck JSON as the draft. Unknown blocks, scripts and unsafe links are removed. Dry run counts blocks |
| `careers_page_publish`       | write | Publish the draft, or an older `version_id` (rollback). Emits `careers.page_published`                   |
| `careers_settings_get`       | read  | Company name, logo, accent, grievance contact, apply e-mail domain, public feed addresses                |
| `careers_settings_set`       | write | Change those settings                                                                                    |
| `careers_job_visibility_set` | write | Show or hide an open job on the public site; set its apply-by date (`valid_through`)                     |
| `careers_job_posting_check`  | read  | Build the Google for Jobs `JobPosting` data of a job and list problems                                   |
| `tracked_link_channels`      | read  | Channels the link builder offers                                                                         |
| `tracked_link_create`        | write | Make or fetch the tracked link, QR code (SVG) and unique apply e-mail for a job, channel and campaign    |
| `job_source_stats`           | read  | Views, clicks and applies per channel, each tracked link with counts, apply e-mail addresses             |

Webhook events: `application.created` now carries `source`, `campaign` and `tracked_link_id`; `tracked_link.created`; `careers.page_published`.

Example, publish a page after review:

1. `careers_page_save_draft` `{ "data": { "content": [ ... ] }, "dry_run": false }`
2. `careers_page_publish` `{ "dry_run": true }` shows the version that would go live, then again with `"dry_run": false`.
