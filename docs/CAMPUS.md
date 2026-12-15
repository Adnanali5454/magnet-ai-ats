# Campus and bulk hiring (plan 7.16)

Phase 6 part C. One drive is one college, one job and a list of stages. The college's placement officer (TPO) follows it in a portal, students
register on a drive page generated from the job, a Phase 3B test checks them, a person publishes results, and bulk tools do the heavy lifting
with a preview and a confirm every time. Nothing here rejects an application or sends an offer without a person.

Code: `src/server/campus/*`, tables in `src/server/db/schema/campus.ts`, REST `src/server/rest/routes-campus.ts`, MCP `src/server/mcp/tools/campus.ts`
(`docs/mcp-tools/campus.md`), public doors `src/server/api/campus-http.ts`, UI `/campus`, `/drive/<slug>`, `/tpo/<token>`.

## The pieces

| Piece             | What it is                                                                                                                                                                                                                                                                                                                                                                                                      |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| College directory | Colleges (name, city, state, tier 1/2/3, website, notes, MoU status and date), their placement officers and coordinators (address and phone encrypted), past drives with registered, tested, shortlisted and offered counts. Rights: `campus.view` to read, `campus.manage` to change (Magnet Admin, Recruiter, Coordinator; Viewer reads). Contact details are shown only to Admin, Recruiter and Coordinator. |
| Drive             | `campus_drives`: college, job, mode (online or on campus), venue, time zone, dates, registration window, the linked test (a published Phase 3B assessment), the linked walk-in drive (Phase 3), optional TPO approval, capacity. Status: draft, registration open, testing, results, closed. Stages (registration, test, GD, interview, results) are listed and follow the status.                              |
| Students          | `campus_students`: one row per person per drive, tied to a candidate and an application. Status: registered, late, invited, tested, no show, shortlisted, waitlisted, not selected, offered, withdrawn.                                                                                                                                                                                                         |
| TPO portal        | `/tpo/<token>`: a magic link per placement officer. See below.                                                                                                                                                                                                                                                                                                                                                  |
| Drive page        | `/drive/<slug>`: the microsite and the registration form. See below.                                                                                                                                                                                                                                                                                                                                            |
| Bulk batches      | `campus_batches`: every previewed bulk action with the hash of what was previewed.                                                                                                                                                                                                                                                                                                                              |

## Registration

The drive page (`/drive/<slug>`) is public once a person publishes it (and only while the drive is past draft). It shows what the job already makes public
(never pay unless the job shows it) and the form: name, email, phone, roll number, branch, graduation year, CGPA, a consent box, an optional WhatsApp box.

- The window comes from the drive. Before it opens the form says so. After it closes, or while the drive is in the test stage, or when `capacity` is reached, a new student is
  **late**: saved, put on a waiting list, not invited. Results and closed drives refuse registration (410).
- A repeat registration (same email or phone, in this drive or already in Magnet) never makes a second candidate, a second application or a second student, and the answer is the same as for a first
  registration (no probing who is registered). **A match is somebody else's record**: the public form and the TPO list never link it to the drive, never write consent rows for it (no processing
  consent, no phone based WhatsApp opt-in) and never describe it; the result is `already_registered` (the TPO only sees the count). Consent from the form (processing, and WhatsApp when the box is ticked)
  is written only for a candidate that the same call created. A person who is already in an old record is added by staff (`addStudent`, which links on purpose and writes no consent).
  The TPO list shows the name typed on that drive's own row (`campus_students.display_name`), never a name read from the candidate record; older rows without one show "Student <reference>".
  **Open:** an e-mail double opt-in (a verification link before WhatsApp consent from a public form counts) is not built. Until it is, the WhatsApp box on the form is the student's own word, unverified; nothing
  is sent on WhatsApp by this module itself (the hub still needs consent, an approved template and a person's confirmation), and a typo or a prank can only create consent for a candidate that did not exist before.
- Guards: honeypot field (accepted silently, nothing saved), a limit per address per drive (`CAMPUS_REGISTER_PER_IP`, default 800 per 10 minutes because a college shares one address) and per
  email (`CAMPUS_REGISTER_PER_EMAIL`, default 5), a read limit (`CAMPUS_PUBLIC_READ_PER_IP`, 300), a body cap of 4 KB. The consent box is required (422 without it). Source is `campus`.
  A **per-drive hourly cap** (`CAMPUS_REGISTER_PER_DRIVE_HOUR`, default 1500, whatever the address) answers 429; the first time it is hit in an hour it writes the log line `campus registration cap reached`
  and the audit entry `campus.registration_cap_reached`, so the team can look. The **captcha adapter** is used when `CAREERS_CAPTCHA=on` and a verifier is registered (send `captcha_token` in the body).
  Limits are keyed by the client address, read with `TRUSTED_PROXY_HOPS` (default 1: the number of reverse proxies that append to `X-Forwarded-For`, counted from the right; `0` ignores the header). Set it to the
  real number behind your proxy, or every visitor shares one address (or one can be spoofed).
- `tpo_approval` on a drive holds every registered student back (`approved = false`) until the TPO, or staff, approves. Late students are never let in by "approve all pending": staff use
  `include_late` on purpose (one click: "Let late students in").

## The TPO portal

A placement officer is not a Magnet user. Staff add them as a contact of a college and make a **portal link** (`POST /campus/contacts/{id}/portal-link`, shown once, only its SHA-256 is stored,
valid 14 days by default, up to 60). The officer can also ask for a new link at `/tpo` with their email: the answer is always the same, a link valid for 24 hours is sent by email, and requests are
limited (3 per address and 20 per connection per hour). The answer is given before the lookup, the token and the send happen, so the response time says nothing about whether the address is known. Staff can revoke every link of a contact.

The link fixes the college. No college id comes from the caller, so there is nothing to tamper with. The portal shows:

- the drives of their college (not drafts), with registered, waiting for approval, late, invited and (after publication) shortlisted counts;
- the students of their college in a drive: name, roll number, branch, year, CGPA, a plain status. **No email, no phone, no marks, no result** until a person published the results of that drive; then
  the result (shortlisted, waitlisted, not selected) and the test percent;
- an upload of the college's own list (up to 1000 rows per call, 20 calls per link per hour). Rows are enrolled already approved; repeats in the file, people already registered and bad rows are counted, never doubled;
- approval of waiting students. Naming students of another college approves nothing; another college's drive answers 404, the same as a drive that does not exist.

`tests/campus/campus.test.ts` ("the TPO portal: one college only") and `tests/campus/passmark.test.ts` hold the permission tests.

## Test, no-shows and results

- **Bulk test invites**: preview (who gets the test, who is held back and why: late, waiting for approval, no application), then confirm with the batch id and the preview hash. It calls the Phase 3B invite engine
  (`createInvites`, 400 at a time), so invites are single use, expire, and respect opt-outs for email and WhatsApp. Channel `link` returns the links instead of sending.
- **Collecting scores**: moving the drive to _results_ (or `POST /campus/drives/{id}/close-testing`, or the 5 minute job during testing) copies finished scores onto the students and marks every invited student who never opened the test
  as _did not attend_. It is set-based and safe to repeat. Students whose answers still wait for grading are counted as "awaiting grading" in the preview.
- **Results**: a **proposal** from a cut-off (`cutoff_percent`, optional `shortlist_max`, `waitlist_from_percent`). A person's own decision for named students (`/decisions`) wins over the rule. Publishing needs a signed-in
  person in the web app, the batch id and the preview hash; if scores or decisions changed since the preview it refuses and asks for a new preview. Publishing sets the campus label and the publication time, which is what
  lets the TPO see it. **It never rejects, moves or closes an application.** Published results are final in this module.

## Day-of tools (reusing the Phase 3 walk-in drive)

`POST /campus/drives/{id}/walk-in/setup` creates the Phase 3 walk-in drive (`src/server/interviews/drives.ts`) from the drive's dates: bulk slots, the QR check-in link (shown once), the token queue.
Nothing is duplicated: `walkInStudent` calls `registerWalkIn`, check-in is the Phase 3 `/checkin/<token>` page (token number plus the last 4 digits of the phone), and "call next" is `callNext`.
A walk-in who is not registered is typed in at the desk (same enrolment path, source `staff`). Check-ins are copied onto the students (`syncCheckins`, every 5 minutes and whenever the dashboard is read) and
fire `campus.checked_in`.

The **live dashboard** (`GET /campus/drives/{id}/dashboard`, polled every 5 seconds by `/campus`): registrations, waiting for approval, late, checked in, test invited/started/submitted, did not attend, shortlisted,
waitlisted, not selected, results published, registrations per hour, branches, and the walk-in queue (registered, checked in, waiting, done, next up).

## Bulk tools

All bulk tools are preview first, confirm second. A confirm carries the hash of the preview, so the people acted on are the people shown.

| Tool                                         | Reuses                                                                        | Confirm by                                                              |
| -------------------------------------------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Test invites                                 | Phase 3B `createInvites`                                                      | anyone with `campus.manage` (API key or MCP too; preview hash required) |
| Interview scheduling across panels and rooms | Phase 3 `createInterview`                                                     | `campus.manage` and `interviews.manage`                                 |
| Messages to one stage                        | Phase 6A hub: `createBulk` (a bulk send of the hub)                           | a person in the hub: **Inbox > Bulk sends**                             |
| Status letters                               | same, one bulk send per published result, each from its own approved template | a person in the hub                                                     |
| Results publishing                           | this module                                                                   | a person in the web app                                                 |
| Offers                                       | Phase 4 `createOffer` + `submitOffer` (the approval chain)                    | a person in the web app with `offers.manage`                            |

- **Scheduling**: students (status _shortlisted_, no interview yet) go to the panels in turn; each panel's room fills slot after slot from the start time (`planSchedule`, a pure function). Conflicts, working hours
  and loads are checked by the interview engine per student; a clash is reported for that student and does not fail the rest. `override` follows the interview engine's rule (Admin and Recruiter only).
- **Messages and letters never bypass the hub.** The audience is the students of the stage; the hub's preview shows who would and would not get it (opted out, no consent, no contact), only approved templates are used,
  and confirming (and, above 200 people, the Magnet Admin rule) is the hub's. Opt-outs, consent, quiet hours and provider caps are applied there. Nothing in this module sends a message by itself.
- **Offers**: one draft offer per shortlisted student with a published result and no open offer, then each is submitted to the approval chain (HR approves, a person sends). The pay in the batch settings is encrypted
  (`campus_batches.params` holds only ciphertext for offers) and the preview hash does not include it. Students become _offered_. Nothing moves to Hired.

## Drive page and talk material

- `POST /campus/drives/{id}/microsite/generate` writes the page text from the job (title, team, approved description, must-have skills, locations) and the drive (dates, venue, stages, what to bring, a small FAQ).
  A person edits it (`PUT .../microsite`) and publishes (`POST .../microsite/publish`; the job must be open). Salary never appears.
- `GET /campus/drives/{id}/talk` returns the **pre-placement talk** material: slides with speaker notes (welcome, the role, skills, how the drive works, how to register, what to bring, questions) and a one page handout in Markdown.
  Company values and policies are not copied: add them from HRIS through the bridge when it is connected.

## Events, audit, limits

Webhook events: `college.created`, `college.updated`, `tpo.link_created`, `tpo.student_list_uploaded`, `campus.drive_created`, `campus.drive_status_changed`, `campus.student_registered`, `campus.student_late`,
`campus.student_approved`, `campus.checked_in`, `campus.invites_sent`, `campus.results_published`, `campus.offers_submitted`, `campus.letters_sent`, `campus.messages_queued`, `campus.interviews_scheduled`. Payloads carry ids and counts, never contact details.
Every change is in the audit log (actor label `tpo:<name> (<college>)` for the portal, `campus (registration form)` for the public form).

Jobs: `campus.sweep` (every 5 minutes: scores during testing, check-ins) and `prescreen.expire` (every 15 minutes).

Environment (none is secret): `CAMPUS_REGISTER_PER_IP`, `CAMPUS_REGISTER_PER_EMAIL`, `CAMPUS_PUBLIC_READ_PER_IP`, `CAMPUS_REGISTER_PER_DRIVE_HOUR`.

Staff views and blind mode: the student list follows the job's blind mode like every other surface. For a blinded student the name is the alias, `email` and `roll_no` are null, and the search `q` is
not applied to blinded candidates, so a search cannot confirm who someone is (`notBlindedSql`).

One-time secrets (the portal link, the walk-in check-in link) are never kept for replay: with an `Idempotency-Key` the stored answer is a redacted note, and idempotency rows older than 24 hours are deleted.

## Pass marks (measured)

See `tests/campus/passmark.test.ts`. A 300 student drive runs end to end with zero manual fixes: 300 registrations through the public form (25 repeats, a robot, bad rows, 20 late), 280 invites, 250 attempts on stubs
(200 right, 50 wrong, 30 no-shows), scores and no-shows settled by the move to results, results published after a preview and a confirm, 200 shortlisted students messaged through the hub, late students let in with one click.
Counts reconcile: 300 students, 300 candidates, 300 applications, none without an application, no duplicate. A TPO sees only their own college (the permission tests in `tests/campus/campus.test.ts`).

## Not built / open

- Pooled drives for several colleges at once (one drive is one college).
- A PDF letter generator: status letters are messages from approved templates through the hub.
- Student self-service result page (students learn results by the status letter or the TPO); no student login.
- Sending the portal link by WhatsApp (email only).
- Rate limits are per process.
