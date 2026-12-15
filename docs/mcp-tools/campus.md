# MCP tools: campus and bulk hiring, AI pre-screen

Phase 6 part C. Group `campus` (36 tools). Docs for the features: `docs/CAMPUS.md`, `docs/PRESCREEN.md`. All tools act as the person behind the key, with that person's role.
Reads need `magnet:read`; writes need `magnet:write` and **take `dry_run`, which defaults to true** (a dry run shows what would happen and changes nothing).

Not available over MCP on purpose, because a person must do them in the Magnet app: publishing results, confirming bulk offers, confirming a bulk message or letter send (that is the communication hub's confirm),
switching the pre-screen on or off. The `*_preview` tools prepare them: with `dry_run: false` a preview saves the batch and returns `batch_id` and `preview_hash` for the confirm.

Rights: `campus.view` (Magnet Admin, Recruiter, Coordinator, Viewer), `campus.manage` (Admin, Recruiter, Coordinator), `prescreen.view` (Admin, Recruiter, Coordinator, Hiring Manager, Viewer), `prescreen.manage` (Admin, Recruiter).
Interviewer and Agency have none of these. Names follow blind mode; e-mail addresses need the contact privilege.

| Tool                        | Kind                         | What it does                                                                                                                                              |
| --------------------------- | ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `campus_colleges_list`      | read                         | Colleges with drive and student counts.                                                                                                                   |
| `campus_college_get`        | read                         | A college with its contacts and past drives.                                                                                                              |
| `campus_drives_list`        | read                         | Drives with registered and selected counts.                                                                                                               |
| `campus_drive_get`          | read                         | A drive with its stages and the drive page text.                                                                                                          |
| `campus_dashboard`          | read                         | Registrations, test progress, check-ins and the queue right now.                                                                                          |
| `campus_students_list`      | read                         | Students with status and score. Names follow blind mode; e-mail needs the contact privilege.                                                              |
| `campus_talk_material`      | read                         | Slides with notes and a handout made from the job.                                                                                                        |
| `campus_batches_list`       | read                         | Previewed and finished bulk actions.                                                                                                                      |
| `campus_college_create`     | write (dry_run default true) | Adds a college to the directory.                                                                                                                          |
| `campus_college_update`     | write (dry_run default true) | Changes tier, MoU, notes or place.                                                                                                                        |
| `campus_contact_add`        | write (dry_run default true) | Adds a TPO or coordinator to a college.                                                                                                                   |
| `campus_tpo_link_issue`     | write (dry_run default true) | Makes a magic link for a placement officer. The link is shown once in the answer.                                                                         |
| `campus_tpo_links_revoke`   | write (dry_run default true) | Revokes every open portal link of a contact.                                                                                                              |
| `campus_drive_create`       | write (dry_run default true) | Creates a drive for a college and a job with stages (registration, test, interview, results).                                                             |
| `campus_drive_update`       | write (dry_run default true) | Changes dates, venue, the test or TPO approval.                                                                                                           |
| `campus_drive_status_set`   | write (dry_run default true) | registration_open, testing, results or closed. Moving to results collects test scores and settles no-shows.                                               |
| `campus_testing_close`      | write (dry_run default true) | Copies finished test scores to the students and marks invited students who never opened the test. Safe to repeat.                                         |
| `campus_student_add`        | write (dry_run default true) | Adds one student. A repeat person is not added twice.                                                                                                     |
| `campus_students_approve`   | write (dry_run default true) | Lets students in who wait for approval; include_late lets late registrants in on purpose.                                                                 |
| `campus_decisions_set`      | write (dry_run default true) | A person's own shortlist decision before results are published.                                                                                           |
| `campus_microsite_generate` | write (dry_run default true) | Writes the drive page text from the job and the drive.                                                                                                    |
| `campus_microsite_publish`  | write (dry_run default true) | Publishes the public drive page and registration form, or takes it down.                                                                                  |
| `campus_walkin_setup`       | write (dry_run default true) | Makes slots, the QR check-in link and the token queue for the day. The link is shown once.                                                                |
| `campus_walkin_register`    | write (dry_run default true) | Gives a registered student, or a new person, a place in the queue and a token.                                                                            |
| `campus_invites_preview`    | write (dry_run default true) | Shows who would get the test and who is held back. With dry_run false it also saves the preview and returns the batch id and hash for the confirm.        |
| `campus_invites_confirm`    | write (dry_run default true) | Sends the invites of a saved preview. Needs the batch id and the preview hash.                                                                            |
| `campus_schedule_preview`   | write (dry_run default true) | Spreads shortlisted students over panels and rooms, slot after slot. With dry_run false it saves the preview.                                             |
| `campus_schedule_confirm`   | write (dry_run default true) | Books the interviews of a saved preview. Conflicts are reported per student.                                                                              |
| `campus_messages_preview`   | write (dry_run default true) | Makes a bulk send of the communication hub for the students of one stage. A person confirms it in the Magnet app; opt-outs and consent are applied there. |
| `campus_letters_preview`    | write (dry_run default true) | Makes one bulk send per published result from approved templates. A person confirms in the Magnet app.                                                    |
| `campus_results_preview`    | write (dry_run default true) | Proposes the shortlist from a cut-off. Nothing is published: a person publishes in the Magnet app.                                                        |
| `campus_offers_preview`     | write (dry_run default true) | Shows the offers that would be drafted for shortlisted students. A person confirms in the Magnet app; each offer then goes to the approval chain.         |
| `prescreens_list`           | read                         | Pre-screens with status, the software's score and the review state.                                                                                       |
| `prescreen_get`             | read                         | Questions, answers, the score with criteria and evidence, model version, time, flags and the review.                                                      |
| `prescreen_start`           | write (dry_run default true) | Invites a candidate to a WhatsApp or voice pre-screen. Consent comes first and opt-outs are applied. dry_run shows the questions and the invitation.      |
| `prescreen_review`          | write (dry_run default true) | Accepts the result or overrides it with a reason. Moves nothing in the pipeline.                                                                          |

## Connector actions (generic `connector_*` tools)

| Connector          | Action                         | Notes                                                                                                              |
| ------------------ | ------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| `livekit_agents`   | `rotate_agent_secret` (write)  | New secret for the agent worker. Shown once; only its hash is kept.                                                |
| `livekit_agents`   | `agent_secret_status` (read)   | Says whether a secret is set.                                                                                      |
| `gupshup`, `msg91` | `rotate_webhook_token` (write) | New secret for the callback address (`?wt=...`) for providers that cannot sign. Shown once; only its hash is kept. |
| `gupshup`, `msg91` | `webhook_token_status` (read)  | Says whether one is set.                                                                                           |

## Webhook events

`college.created`, `college.updated`, `tpo.link_created`, `tpo.student_list_uploaded`, `campus.drive_created`, `campus.drive_status_changed`, `campus.student_registered`, `campus.student_late`, `campus.student_approved`,
`campus.checked_in`, `campus.invites_sent`, `campus.results_published`, `campus.offers_submitted`, `campus.letters_sent`, `campus.messages_queued`, `campus.interviews_scheduled`,
`prescreen.invited`, `prescreen.consented`, `prescreen.stopped`, `prescreen.completed`, `prescreen.reviewed`.
