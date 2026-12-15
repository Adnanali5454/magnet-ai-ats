# Assessments (Phase 3 part B)

Plan: sections 7.15, 9.6, 8.1, 8.4. Code: `src/server/assessments/*` (services), schema `src/server/db/schema/assessments.ts`, shared maths `src/lib/assessments.ts`, queue jobs `src/server/queue/jobs/assessments.ts`,
REST `rest/routes-assessments.ts`, MCP `mcp/tools/assessments.ts` (`docs/mcp-tools/assessments.md`), public HTTP `api/assessments-http.ts`, UI `src/components/assessments/*` and
`src/routes/_app/assessments.*`, candidate page `src/routes/t.$token.tsx` with `src/components/assessments/test/*`. Tests: `tests/assessments/*` (107 tests), flow `e2e/assessments.spec.ts`.

## What it does

1. **Question bank.** Types: multiple choice (one or many answers), situational (best response, partial credit per response), short answer, long answer, case study, typing test, coding, whiteboard, Figma link, file upload,
   video answer, audio answer, take-home. Each has tags, a difficulty and versions: changing the content or the key makes a new version, and a test already taken keeps the version the candidate saw.
   Import from CSV (choice, situational, short, long, typing) or JSON (every type, including coding); export to CSV or JSON (audited). Up to 500 rows per import, bad rows are reported and good rows saved.
2. **AI drafts.** `POST /jobs/{id}/assessments/draft-questions` runs the `question_draft` task on the job's approved rubric. Drafts are saved with `status = draft` and cannot be used in a test.
   A person approves each one in the web app; an API key or MCP tool is refused (same rule as AI rubrics). With no AI key the mock provider answers and the result says so.
3. **Test builder.** Sections with their own timers, fixed questions and random draws (count, tags, difficulty, types) that are seeded per invite so a candidate always sees the same questions on a reload.
   Settings: whole test time, pass mark (a label, never a rejection), negative marking, shuffle questions and options, extra time for accessibility, weight in the Match score, take-home days.
   Publishing checks that every draw can be filled from the bank. Preview shows one random draw without any key.
4. **Test as a stage rule.** `PUT /assessments/{id}/stage-rule`: invite automatically when someone enters a stage of the test's job (once per person), and/or finish the test before moving on.
   The second works like the scorecard rule: a Magnet Admin may override with a reason (audited). Nothing rejects anyone.
5. **Invites.** Single use links `/t/<token>`: 256 bit random token, only its SHA-256 is queried and the encrypted token is kept so a reminder repeats the same link. Expire after 7 days (take-home: the test's days, or
   `expires_in_days`), can be revoked or sent again, bulk (up to 500), by link, email or WhatsApp (needs the candidate's consent), extra time per candidate (accessibility), reminders (at most two, a day apart, not in the last hour).
6. **Candidate page.** Public, no login, `noindex`, `no-store`, `Referrer-Policy: no-referrer`, rate limited per IP and per token. Intro with time and notice, one question at a time, question map, autosave every 700 ms
   with a sequence number (a slow old write can never overwrite a new answer), offline retry, timer from the **server** clock (the page only displays it), section timers that move on by themselves, screen reader announcements at
   5 and 1 minute, reload keeps everything, submit with a summary of unanswered questions. Keyboard friendly, labelled controls, skip link, large touch targets, no horizontal scroll at 390 px (checked in the e2e flow).
   Inputs per type: radio or checkbox groups, text areas with word counts, typing test (paste blocked), code editor with line numbers, language picker and Run buttons, a drawing board (pen, line, box, ellipse, text, undo)
   saved as shapes and a PNG, Figma link (must be https figma.com), file upload, audio and video recorder.
7. **Grading.** Instant for choice, situational, typing and short answers with accepted answers. Coding is run against every test on Judge0 (below). Open answers get an AI **suggestion**: per criterion a score and
   quotes copied from the answer (a quote that is not in the answer is dropped and that criterion scores 0). Answer text is neutralised first (`intake/security`), and instruction-like text raises the
   "answer contains instructions aimed at the grader" flag. The result stays marked **needs a person** until a person sets a score for every AI graded or manual answer; that score is the final one
   (`PUT /assessment-answers/{id}/grade`, audited with before, after and note). A later re-grade never overwrites a person's score.
8. **Integrity signals** (only when the test has them on and the candidate agreed to the notice): tab switches and focus loss, paste/copy/cut (lengths only, never the text), full-screen exit, going offline, a network change
   (hashed /24), time per question, hashed device, answer similarity with other candidates of the same test (text and code, renamed variables are seen through), a rough "reads like generated text" signal, and optional webcam
   pictures (second consent, one a minute, encrypted, 30 days, opening one is audited). They are shown beside the result as **signals**. **Nothing is failed, scored down or blocked by a signal**: a test is tested to give the
   same score and status with and without them. One exception to be clear about: the owner's move-forward switch (below) does not move someone whose result carries a "look at this" signal, a person looks first.
9. **Results.** Board per test (invited, started, finished, average, waiting for a person, with signals), review page per attempt (answers, key, AI suggestion with quotes, code runs, timing, signals), side by side compare of 2 to 4,
   and a Tests panel in Candidate 360 with a "send a test" action. Blind mode applies everywhere (alias instead of name, `screening/blind.ts` helpers; `tests/screening/blind-surfaces.test.ts` scans for new name selects).
10. **Match score.** `assessments/match-adapter.ts`: a test with a match weight above 0 is one more criterion (`Test: <name>`, score = percent / 20, confidence 0.95 or 0.6 while answers wait for a person) merged into
    `getShortlist` next to the rubric criteria, and the browser re-ranks with it.
11. **Move forward on score** (owner switch, off by default): per test, `PUT /assessments/{id}/auto-advance`. Only a Magnet Admin, only from the web app. At or above the percent, with no answer waiting for a person
    and no "look at this" signal, the candidate is moved **forward** to the chosen stage. Never backward, never a rejection. Audited and the `assessment.auto_advanced` webhook fires.

## Judge0 (coding)

Judge0 is AGPL, so it is only ever called over HTTP as its own container (plan 5.4). It is a connector in the Control Center (group Developer, id `judge0`): set **Judge0 address** (and the auth token if your install uses `X-Auth-Token`),
press Test (`GET /about`), then switch it on. Without an address the offline runner answers: the candidate sees "the code runner is not available, your code is saved and a person will read it", and grading leaves the answer for a person.
`JUDGE0_URL` and `JUDGE0_AUTH_TOKEN` in the environment work for single server setups when the connector is not switched on. The adapter (`assessments/judge0.ts`) uses the batch API with base64, limits per run
(CPU seconds, memory, output length, source size), runs per question per minute (8) and per attempt (80), one run at a time per attempt. The candidate sees input, expected and own output only for the example cases; hidden cases
show only how many passed. Languages: Python, JavaScript, TypeScript, Java, C++, C, C#, Go, Ruby, Rust, PHP, Kotlin, Swift, SQL, Bash. The editor is a plain code area (line numbers, Tab indents); Monaco and Excalidraw are not
bundled (build size and offline use) and can replace `CodingInput` and `WhiteboardInput` later without touching the server.

Tests never call Judge0: `tests/helpers/judge0-stub.ts` serves `tests/fixtures/judge0/runs.json`, responses in the Judge0 CE batch API shape **written from the documentation, not captured from a live server**. Re-capture them
against your own Judge0 with the same layout if you want true recordings.

## Roles

| Role                    | Bank        | Key shown | Tests          | Invite   | Results and grading              |
| ----------------------- | ----------- | --------- | -------------- | -------- | -------------------------------- |
| Magnet Admin, Recruiter | read, write | yes       | build, publish | yes      | yes                              |
| Hiring Manager          | read, write | yes       | own jobs only  | own jobs | own jobs, grade                  |
| Coordinator, Viewer     | read        | no        | read           | no       | read                             |
| Interviewer             | no          | no        | no             | no       | assigned applications only, read |
| Agency                  | no          | no        | no             | no       | no                               |

Capabilities: `assessments.view`, `assessments.manage`, `assessments.grade` (`src/lib/roles.ts`). Data scope comes from `ats/access.ts`.

## Events, audit, jobs

Webhooks: `assessment.invited`, `.started`, `.completed`, `.graded`, `.flagged` (with the signal keys), `.questions_imported`, `.auto_advanced`.
Audit actions: `assessment.created|updated|published|draft|archived`, `question_created|updated|approved`, `questions_drafted|imported|exported`, `invited`, `invited_by_stage_rule`, `invite_resent|revoked`,
`stage_rule_set`, `auto_advance_on|off`, `auto_advanced`, `grade_overridden`, `regraded`, `file_viewed`, `snapshot_viewed`.
Queue jobs: `assessments.grade_attempt` (code runs and AI suggestions; `MAGNET_ASSESS_INLINE=on` runs them in the web process, `MAGNET_ASSESS_CONCURRENCY` default 6), `assessments.close_expired` (every 5 minutes, submits tests whose
time ran out when the page was closed), `assessments.reminders` (hourly), `assessments.purge_snapshots` (daily 03:20).

## Review fixes (Phase 3 part B follow up)

- **Drafts stay drafts.** `updateQuestion` (REST and MCP) rejects any status change on an AI drafted question; only `approveQuestion` from a web session activates it.
- **Typing speed.** The server keeps the time of the first and the last save and the biggest chunk of text in one save. Faster than 200 WPM, or more than 120 characters arriving in one save, scores 0 and is marked `typing_review` so a person looks at it.
- **Answer keys** (correct options, situational shares, rubrics, accepted answers, AI criteria) are removed from attempt review, compare and the REST and MCP responses unless the caller has `assessments.grade`.
- **Coding with a rubric** is `code_pending` after the tests ran: it counts as needing review until a person confirms, also when the AI review failed or was skipped.
- **One live invite** per person and test: a partial unique index on `(assessment_id, application_id)` for status `sent`, `started`, `completed`. A parallel request gets the existing invite in `skipped` (with `invite_id`).
- **After submit** the candidate link returns questions for 15 minutes, then status only (`questions_hidden`).
- **Blinded reviewers** cannot open webcam snapshots, uploaded files or video answers until they un-blind the application (audited, `POST /applications/{id}/unblind`).
- **Confirming a grade** (`PUT /assessment-answers/{id}/grade`, `assessments_grade_answer`) needs the web session. An API key or agent call can dry run, or records a suggestion (`ai.suggested`) that does not clear `needs_review` and cannot trigger auto advance.

## Settings and limits

`JUDGE0_URL`, `JUDGE0_AUTH_TOKEN` (secret), `MAGNET_ASSESS_INLINE`, `MAGNET_ASSESS_CONCURRENCY`, `ASSESSMENT_PER_IP_PER_MIN` (1200), `ASSESSMENT_PER_TOKEN_PER_MIN` (180), `ASSESSMENT_STARTS_PER_IP_PER_HOUR` (300; a test overrides it with `starts_per_ip_per_hour`, for campus drives where many candidates share one address),
`ASSESSMENT_UPLOADS_PER_TOKEN_PER_HOUR` (40). Uploads: PDF, ZIP, Office documents, text, CSV, images up to 10 MB; video 50 MB, audio 15 MB; files are stored in the database, downloaded as attachments (never inline).
The client address comes from `X-Forwarded-For` read `TRUSTED_PROXY_HOPS` entries from the right (default 1, `0` ignores the header), so a caller cannot spoof it by sending its own header.
The Judge0 address (connector or `JUDGE0_URL`) goes through the same SSRF guard as webhooks (`webhooks/ssrf.ts`): https in production, no credentials in the URL, no metadata, link-local or private addresses, redirects refused. A private host for local development must be listed in `WEBHOOK_ALLOW_PRIVATE_HOSTS`.
The limits are per web process (like the careers guards); behind several containers put the same limits on the load balancer.

## Migration

`drizzle/0010_p3b_assessments.sql` (one file: tables `question_bank`, `question_versions`, `assessments`, `assessment_invites`, `assessment_attempts`, `attempt_answers`, `code_runs`, `integrity_events`, `integrity_snapshots`,
`attempt_files`, `assessment_results`). If another branch took the number, delete `drizzle/0010_p3b_assessments.sql`, `drizzle/meta/0010_snapshot.json` and its `_journal.json` entry, then run
`npm run db:generate -- --name p3b_assessments` on top of the merged schema: it writes the next free number.

## Open

Monaco and Excalidraw editors; webcam face detection uses the browser `FaceDetector` where it exists (not in Firefox and Safari), otherwise only the pictures are kept; WhatsApp invites need the Phase 6 provider (they use the
candidate message channel that exists today); rate limits are per process; Judge0 was not run against a real server in this build.
