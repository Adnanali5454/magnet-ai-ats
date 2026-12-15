# MCP tools: interviews (Phase 3 part A)

Same rules as every Magnet tool: writes take `dry_run` (default `true`: nothing changes, you get what would happen), every call is permission checked as the person behind
the API key. Roles: Magnet Admin, Recruiter, Hiring Manager (own jobs) and Coordinator schedule; Interviewers see and score only interviews they sit on; Viewer reads;
**Agency sees nothing** (403). Full design: `docs/INTERVIEWS.md`. The matching REST routes are under `/api/v1/interviews`, `/api/v1/scorecards`, `/api/v1/interviewers`,
`/api/v1/interview-drives` (see `/api/openapi.json`).

| Tool                            | Kind  | What it does                                                                                                        |
| ------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------- |
| `interviews_list`               | read  | Interviews in a date range or by job, candidate, application, status. Names follow blind mode                       |
| `interviews_get`                | read  | One interview with panel and (staff only) the candidate's self-schedule link                                        |
| `interviews_find_slots`         | read  | Open times for the required people and a round robin pool: working hours, buffers, load limits, calendars           |
| `interviews_schedule`           | write | Create an interview: `fixed` (book `start`), `self_schedule` (link to the candidate) or `propose` (offered `slots`) |
| `interviews_book`               | write | Book or reschedule to a time (override for Admin and Recruiter)                                                     |
| `interviews_cancel`             | write | Cancel and tell the candidate and panel                                                                             |
| `interviews_complete`           | write | Mark a scheduled interview done                                                                                     |
| `interviews_mark_no_show`       | write | Candidate or interviewer no show; the candidate gets a follow up with a new link                                    |
| `interviews_resend_link`        | write | Send the schedule link or confirmation again and extend the link                                                    |
| `interviews_panel_kit`          | read  | Candidate summary, resume link, rubric, suggested questions, previous round notes                                   |
| `scorecards_get_mine`           | read  | Your own scorecard and the criteria (others stay hidden until you submit)                                           |
| `scorecards_save`               | write | Save a draft or submit (`submit=true` locks it). A person writes the ratings                                        |
| `scorecards_list`               | read  | All scorecards of an interview (hidden for panel members until they submitted). Every read is audited               |
| `scorecards_amend`              | write | Change a submitted scorecard with a reason; before and after are kept                                               |
| `interviews_debrief`            | read  | Submitted scorecards side by side with agreement and the human decision notes                                       |
| `interviews_save_debrief_note`  | write | The human decision note (hire, no_hire, undecided). AI never writes this                                            |
| `interviewers_list`             | read  | Panel candidates with this week's load                                                                              |
| `interviewers_get_availability` | read  | Working hours, buffers, load limits                                                                                 |
| `interviewers_set_availability` | write | Save them                                                                                                           |
| `interviews_analytics`          | read  | Per interviewer: scorecards, time to submit, leniency versus the panel, question coverage                           |
| `drives_list` / `drives_board`  | read  | Walk-in drives and the token queue                                                                                  |
| `drives_create`                 | write | Bulk slots, token queue and a QR check-in link (shown once)                                                         |
| `drives_register_walk_in`       | write | Give an application the next queue token                                                                            |
| `drives_call_next`              | write | Call the next checked-in person to chosen interviewers                                                              |
| `drives_rotate_token`           | write | New QR link, the old one stops working                                                                              |
| `drives_set_status`             | write | Open or close a drive                                                                                               |

Recording: an interview is recorded only when the candidate said yes on the booking page (or later in the room). Tools cannot switch recording on.

Example, schedule safely:

1. `interviewers_list`, then `interviews_find_slots` `{ "participants": ["<user id>"], "duration_min": 45 }`
2. `interviews_schedule` `{ "application_id": "...", "participants": [{ "user_id": "...", "role": "lead" }], "mode": "self_schedule" }` returns what would happen
3. The same with `"dry_run": false` creates it and sends the candidate the invite
