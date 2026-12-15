# MCP tools: screening (Phase 2 part A)

Same rules as every Magnet tool: writes take `dry_run` (default `true`: nothing changes, you get what would happen), every call is permission checked as the person behind
the API key. Roles: Magnet Admin, Recruiter and Hiring Manager (own jobs) manage and run screening; Coordinator and Viewer can read; **Interviewer and Agency see nothing of scoring**
(every tool answers 403). Scores never move, reject or hire anyone. Full design: `docs/SCREENING.md`.

| Tool                           | Kind  | What it does                                                                                                                                           |
| ------------------------------ | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `screening_get_rubric`         | read  | Active rubric, newest draft, version history, default from the job's skills                                                                            |
| `screening_set_criteria`       | write | Save a new rubric version as a draft: weighted criteria, knock-outs, red flags, evidence rules. Protected-attribute criteria are refused               |
| `screening_draft_rubric`       | write | AI turns plain words into a draft rubric (`rubric_draft`). Needs a person to approve it in the web app                                                 |
| `screening_approve_rubric`     | write | Approve a human written version so scoring uses it. AI drafts are refused here. Result includes the fairness check (report only by default)            |
| `screening_run`                | write | **dry_run (default) = cost estimate only.** `dry_run=false` plus `confirm_estimate_usd` starts a bulk run. Refused over the monthly AI budget          |
| `screening_run_status`         | read  | Live counts of a run (done, cached, failed, cost, status), or the job's recent runs                                                                    |
| `screening_cancel_run`         | write | Stop a running run; scores already made are kept                                                                                                       |
| `screening_get_shortlist`      | read  | Ranked Match 0 to 100 with per-criterion scores, confidence, knock-outs, reasons for the top N, why-not for borderline. Aliases while blind mode is on |
| `screening_explain`            | read  | Explain one ranking from stored evidence (no AI call)                                                                                                  |
| `screening_compare`            | read  | Side by side comparison of 2 to 4 scored candidates                                                                                                    |
| `screening_set_blind_mode`     | write | Blind mode on or off for a job                                                                                                                         |
| `screening_set_auto_score`     | write | Score all new applicants on arrival for a job (off by default)                                                                                         |
| `screening_unblind`            | write | Show a blinded application to you. Reason required, audit entry written                                                                                |
| `screening_anonymised_resume`  | read  | The text the scorer sees: name, contact, address, gender cues, age, marital status, religion, caste and college removed                                |
| `screening_weight_suggestions` | read  | Suggested weight changes learned from advance and reject decisions (suggestions only)                                                                  |
| `screening_respond_suggestion` | write | Accept (saves and approves a new version) or dismiss a suggestion                                                                                      |
| `screening_fairness`           | read  | Pass rates and adverse impact ratios by college tier and consented declared fields. Report only                                                        |

Example, score a job safely:

1. `screening_get_rubric` `{ "job_id": "..." }`
2. `screening_run` `{ "job_id": "...", "scope": "new" }` returns `estimate.estimate_usd`, `estimate.remaining_usd`, `estimate.over_budget`
3. `screening_run` `{ "job_id": "...", "scope": "new", "dry_run": false, "confirm_estimate_usd": 1.2 }` returns a run id
4. `screening_run_status` `{ "run_id": "..." }` until `status` is `done`; then `screening_get_shortlist`
