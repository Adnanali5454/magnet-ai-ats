# Candidate portal and referral portal (Phase 4)

Code: `src/server/portal/`, `src/server/api/portal-http.ts`, `src/components/portal/Portal.tsx`, `src/server/referrals/`. Page: `/me`. API: `/api/portal/*`.

## Candidate portal v1

Magic link or 6 digit code (existing sign-in, no password). The message goes by e-mail through the Communication hub (`LOGIN_MESSAGE_PROVIDER=email`, the default in production; it needs an e-mail provider switched on, for example the Microsoft 365 connector; without one the sign-in page says it cannot send, HTTP 503, and nothing is pretended; rules in `docs/COMMS.md`). The session email is turned into candidate ids; **every query filters by those ids**. Writes need the same origin; reads and writes are rate limited per person and per address.

| Tab          | What the candidate sees                                                                                                                                                                      |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Applications | job title, date, one of a few plain labels (Application received, In review, Offer stage, You are hired, We are not moving forward, You withdrew). No scores, notes, stage names or reasons  |
| Interviews   | upcoming scheduled interviews of this candidate: time, place or meeting link, link to change the time                                                                                        |
| Documents    | the checklist items requested, upload (PDF or photo, type checked from the bytes, size and virus scan), accepted or "please upload again" with the reviewer's note                           |
| Messages     | thread per application with the hiring team; unread count; one message per 2 seconds                                                                                                         |
| Offer        | appears only once sent. Their own letter and pay. Accept (intent), Ask for a change, Decline (reason needed; cancels the signature request). "Sign the letter" opens the HRIS's signing page |
| My data      | what we hold (counts), the 5 year retention promise, choices (employer checks, background check), requests to get a copy, correct or delete                                                  |

"My data" is a **stub**: requests are queued for HR with a 30 day due date (`data_requests`); nothing is exported or deleted automatically. The HR request queue UI is Phase 7.
Consent text for employer and background checks is versioned (`verification-v1`, `background-v1`) and stored in `consents`.

## Referral portal

Page `/referrals` (staff session, Microsoft Entra / HRIS identity). Any signed-in person with a Magnet role except Agency can refer. The referrer picks an open public job, types the person's name and email,
and **confirms the person agreed** (`referral-v1` text stored with the referral). Magnet creates the candidate and application through the intake entry point with source "Employee referral", and emails
the person (what happened, link to the portal, how to opt out). The answer is the same whether or not the person was already known. A referral is **parked, never attached** when the address already belongs to someone in Magnet (they applied, or were added
earlier) or the same person was already referred for that job (by anyone, with plus tags, upper case and Gmail dots ignored). A parked referral has no application and no candidate link, sends no email to the person,
carries no bonus (the bonus cannot be set to eligible or paid) and shows the referrer the same "Received" status; HR sees it in the list as "Already known to us" (`duplicate: true`). The same employee sending the same person twice gets
their first referral back. Two database indexes enforce one bonus-bearing referral per application and per person and job. You cannot refer yourself: your own address is refused in any spelling (plus tag, case, Gmail dots).
The referrer sees their own referrals with a plain status (Received, In review, Offer stage, Hired, Not moving forward) and the bonus state. Bonus rules are set by Magnet Admin
(`PUT /api/v1/referrals/rules`); a hired referral becomes "eligible" by itself, HR and Recruiters set the state. Nobody changes the bonus of their own referral (403), and **paid needs a person in the web app** (an API key or MCP connection gets 403; `dry_run` works and says `requires_web_session`). Payout sync to HRIS is later.
**Open decision for the owner:** plain employees with no Magnet role cannot sign in (the default mapping gives them nothing). To let every employee refer, map the HRIS "Employee" role to a role in
Settings > Sign-in, or add a referral-only role (not done: the seven roles are fixed by plan section 7.14).

## Staff side

Candidate 360 shows Offers, Verification and the message thread for the current application. REST under `/api/v1/applications/{id}/messages`; MCP `portal_messages_list`, `portal_message_send`.
