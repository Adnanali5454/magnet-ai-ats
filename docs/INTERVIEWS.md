# Interviews (Phase 3 part A)

Scheduling, panels, scorecards and walk-in drives. Plan sections 7.8 and 7.14. Transcripts and AI notes are in `docs/TRANSCRIPTS.md`.
REST: `/api/v1/interviews...` (see `/api/openapi.json`). MCP: `docs/mcp-tools/interviews.md`. Web: Interviews in the left menu.

## What a recruiter can do

| Screen (Interviews page)                         | What it does                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Calendar                                         | Schedule-X week, day, month and list views in IST. Click an interview to open the side sheet (move, mark done, no show, send the link again, cancel, copy the candidate link)                                                                                                                         |
| Schedule interview                               | Pick the application, type, length, where the meeting link comes from (Teams, Meet, LMS live room, your own link), the panel (required people or a round robin pool), see the times when everyone is free, then let the candidate choose, offer a few times, or book now. "Check first" is a dry run |
| List                                             | Waiting for the candidate, and coming up                                                                                                                                                                                                                                                              |
| My scorecards                                    | Interviews you sat on and still owe a scorecard for                                                                                                                                                                                                                                                   |
| Walk-in drives                                   | Create a drive (bulk slots, token queue, QR check-in link shown once), register walk-ins, call the next person, live board                                                                                                                                                                            |
| My hours and load                                | Working hours, gaps before and after, most per day and per week, which calendar to read; coordinators see everyone's load this week                                                                                                                                                                   |
| Interview page (`/interviews/<id>`)              | Panel kit (candidate summary, resume, rubric criteria, suggested questions, earlier rounds, team notes), your scorecard, transcript and AI notes (part B)                                                                                                                                             |
| Debrief (`/interviews/debrief/<application id>`) | Every submitted scorecard side by side, spread per criterion, the panel tally, and the decision notes a person wrote                                                                                                                                                                                  |

Slot rules (`src/server/interviews/slots.ts`): working hours per person, buffers, daily and weekly limits, real calendar busy times when a calendar is linked, round robin by lowest load then
longest since last assignment, 2 hours minimum notice, the grid sits on the local :00 and :30 line. Every person on the panel and the candidate is locked with a transaction advisory lock
while booking, so two bookings cannot take the same person.

## Candidate self scheduling (`/schedule/<token>`)

No login. The token is 43 characters, stored only as a hash (and encrypted so staff can copy it again), finds exactly one interview, expires after 14 days (extended by "send the link again"
and after a no show), and the page never shows contact details, scores or other candidates. Mobile first, keyboard friendly (slots are radio buttons), no horizontal scroll.

1. Open the link, see the times (14 days ahead, 4 days shown first), tap one.
2. Answer the recording question (explicit yes or no, nothing is pre-ticked).
3. Confirm. The page shows the time, the meeting link, an add to calendar file, Change the time and Cancel.

Limits: two changes by default (`max_reschedules`), no changes inside 4 hours of the start (`INTERVIEW_RESCHEDULE_CUTOFF_HOURS`), no cancelling inside 2 hours (`INTERVIEW_CANCEL_CUTOFF_HOURS`).
Rate limits per client address and per token (`INTERVIEW_PUBLIC_READ_PER_IP` 90, `INTERVIEW_PUBLIC_WRITE_PER_IP` 20, `INTERVIEW_PUBLIC_WRITE_PER_TOKEN` 12, per 10 minutes; `INTERVIEW_CHECKIN_PER_IP` 30).
None of these variables is secret. Public doors: `/api/interviews/public/<token>` (info), `/slots`, `/book`, `/cancel`, `/room-consent`, and `/api/interviews/checkin/<token>` for drives.

Reminders (`interviews.sweep`, every 5 minutes): 24 hours and 1 hour before, by e-mail and, with WhatsApp consent, WhatsApp. After an interview ends the owner gets a task to mark it done or a no show.

## Scorecards: blind until submit

One scorecard per interviewer per interview: 1 to 5 and an evidence note per criterion of the stage scorecard (a note is required for 1, 2 and 5), a recommendation, a summary. A draft can be saved any time;
submitting locks it. Later changes are amendments with a reason, and the old and new versions are kept. A person who sits on an interview sees nobody else's scorecard until they have submitted their own
(`blindState` in `src/server/interviews/scorecards.ts`; the debrief and the panel kit follow the same rule). Every read of scorecards is audited. The AI draft (part B) lives in another table and never
counts as a score.

The `scorecard_submitted` event on the candidate timeline carries only the stage, the interview id and who submitted (never ratings, comments or the recommendation). Older rows that still hold them are stripped when read,
and a panelist who has not submitted does not see the event at all (REST and MCP use the same read). In the panel kit, earlier-round cards are hidden per round: still hidden if the reader sat on that round without
submitting, or has not yet scored the current one.

## Review fixes (Phase 3 review)

- **Closed applications.** Rejecting, withdrawing or hiring an application cancels its open interviews (`cancelOpenInterviewsFor`). The candidate gets no extra message from this: the only message is the human-approved
  one chosen when the application was closed. Reminders skip closed applications, and the schedule link of an open interview on a closed application answers "no longer going ahead" (no booking, no reschedule).
  Reschedule counting happens under the advisory lock, so two changes at once are both counted.
- **Limits.** Finished (`completed`) interviews count for the daily and weekly limits and for busy time, not only `scheduled` ones. The fixed-time `override` at creation is for Magnet Admin and Recruiter only, like booking.
- **Calendars fail closed for candidates.** Free/busy is read per mailbox. A mailbox the provider could not read is "unknown" (`availabilityUnknown`): the public page offers no slots while a required interviewer is unknown,
  skips unknown pool members, and refuses a booking it cannot confirm. Recruiters still get slots plus a warning naming the person.
- **Drives.** Interviewers see only the walk-ins they sit on (`interviewScope` on the board and the list). Walk-ins are looked up inside the workspace, and "call next" only accepts people who have a role in the workspace.
  Check-in has a per drive limit (`INTERVIEW_CHECKIN_PER_DRIVE`, 240 per 10 minutes) and a lockout: 5 wrong answers for one queue number (`INTERVIEW_CHECKIN_FAILS_PER_NUMBER`) or 40 for the whole drive
  (`INTERVIEW_CHECKIN_FAILS_PER_DRIVE`) in 15 minutes answer 429 for every address. The client address comes from `clientIp` (`TRUSTED_PROXY_HOPS`). Counters are per process.

## Webhooks

`interview.scheduled`, `interview.rescheduled`, `interview.cancelled`, `interview.completed`, `interview.no_show`, `scorecard.submitted`, `scorecard.amended`. Part B adds the transcript events (`docs/TRANSCRIPTS.md`).

## Measured: candidate books in under 60 seconds (pass mark)

- Playwright, `e2e/interview-booking.spec.ts`, chromium from `/opt/pw-browsers`, development server, invented data. The clock starts when the invite link opens in a fresh browser (no cookies) and stops when the
  confirmation is on screen, with a human-less click path (slot, yes to recording, confirm): **desktop 1.49 s, phone sized viewport (390 x 844) 1.47 s** (slots visible after 1.2 s). The test fails above 60 s and writes
  `test-results/interview-booking-timing-<viewport>.json`.
- Non-browser test of the same API flow (`tests/interviews/api.test.ts`): link info plus slots **56 ms**, booking confirmed **101 ms** in total.
- A real person needs time to read and tap, so the honest summary is: the system adds about 1.5 seconds; the 60 second mark leaves about 58 seconds for the candidate. No real device or network was measured.

## Open items

- Calendar sync (Microsoft Graph, Google Calendar) and the Teams, Meet and LMS room providers are built behind connectors and exercised with stubbed responses only (no keys yet).
- Assignment and case study types create the task and the due date; collecting the submission arrives with Assessments (part B of Phase 3 by the other builder).
- Interviewer analytics uses a 90 day window by default; no UI chart yet (REST and MCP only).
- Rate limits and the check-in lockout are per process (one web container).
- A lockout on a queue number also blocks the real candidate for 15 minutes; the desk can still check them in by hand.
