# Capture channels (Phase 5 part B)

Every way a candidate can arrive, in one place: the jobs mailbox, Meta Lead Ads, WhatsApp, LinkedIn, pasted text and Google Sheets or
Excel Online. Plan: sections 7.3, 7.5, 8.2, 8.5, 9.6 and Phase 5. Code: `src/server/capture/`, UI: `/capture`, jobs:
`src/server/queue/jobs/capture.ts`, REST: `/api/v1/capture/*`, MCP: `docs/mcp-tools/capture.md`.

All channels end in the same intake pipeline (`submitApplication`, `docs/INTAKE.md`): store the original, scan, parse, protect, dedupe, route.
Capture never sends a message to a candidate on its own, never rejects anyone, and treats every mail, answer and comment as data
(plan 9.6): anything that is free text goes through intake's hidden-instruction scan, and no capture code calls a model.

## The one idea: write it down first

```
provider  ->  receiver (checks the proof)  ->  LEDGER row (encrypted)  ->  answer 200  ->  process  ->  intake
```

- `capture_events` has one row per provider event, unique per channel and provider id (leadgen id, Message-ID, WhatsApp message id,
  sheet row identity). A redelivery, a backfill and a replay all meet that row, so nothing is counted twice.
- The receiver writes the row before it answers. If the process dies after the 200, the row is still there and the **sweep job** (every minute)
  processes it. The lead can be late; it cannot be lost.
- Processing claims the row (one worker at a time), runs the channel handler and records the result. Failures wait 1, 5, 30 and 120
  minutes, then the event moves to the **dead-letter view** (fifth failure). A failure that retrying cannot fix (a lead with no email or phone,
  an expired file link, a refused file type) goes there at once, with the reason in plain words.
- The raw payload is encrypted at rest (`capture_event:<id>:payload`) and emptied 30 days after the event finished
  (`MAGNET_CAPTURE_PAYLOAD_DAYS`). No API returns it; the ledger views carry no contact details.
- The **lost-lead guard**: the sweep processes anything overdue; if something stays stuck for 15 minutes the ops alert fires (at most hourly) and
  the dashboard turns red. A Meta **backfill** every 30 minutes compares Meta's own list with the ledger.
  If a token or provider outage outlasted the retry schedule, the backfill gives those events a fresh start with the lead it holds.
- Two events for the same person (same email or phone) are serialised with a Postgres advisory lock, so a race cannot create two candidates.

## Status of each channel

| Channel               | Built                                                                                          | Needs a live provider                                                     |
| --------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Jobs mailbox          | Graph and Gmail adapters, poll, push-ready receiver, aliases, guards, thread dedupe, health    | Mailbox permissions (Mail.Read), Gmail scopes (reconnect once)            |
| Meta Lead Ads         | Webhook (signature), lead fetch, field maps, backfill, health, attribution                     | A Meta app with leads_retrieval approved, page token, app secret          |
| WhatsApp CV (Gupshup) | Inbound webhook (secret token), media download adapter, consent prompt drafts                  | A Gupshup app and number; the inbound body shape is from docs, unverified |
| LinkedIn              | Share kit and share window (no access needed), API post, comment capture adapter (flag), paste | LinkedIn's grant of `r_organization_social` (comments) or `w_*_social`    |
| Paste capture         | Complete (no provider)                                                                         | none                                                                      |
| Sheets and Excel      | Google Sheets v4 and Graph workbook adapters, import and export                                | Google Workspace and Microsoft 365 connections                            |

Every adapter is complete and tested against recorded fixtures (`tests/capture/fixtures`). Endpoints follow each provider's public docs and have
not been run against a live account: `endpointsVerified` stays honest in the Control Center, and every channel is switched on or off there.

## 1. Jobs mailbox (plan 7.3)

- Connect Microsoft 365 (shared mailbox, Graph application permission `Mail.Read`; `Mail.ReadWrite` lets Magnet tag processed mail
  "Magnet: captured") or Google Workspace (the connected account is the mailbox; scopes `gmail.readonly` and `gmail.modify`, reconnect once).
  Settings in Capture > Channels: provider, mailbox, alias domain (defaults to the careers site apply domain), staff domains.
- **Polling** every 2 minutes is the safety net: it lists mail since its cursor (with a 5 minute overlap), writes each message id to the ledger
  and moves on. The message itself is read and processed by the event handler, so a provider hiccup retries instead of losing mail.
  **Push** (`POST /capture/mailbox/push`) only makes it faster: Graph change notifications to `/api/hooks/capture/mailbox` (handshake and
  `clientState` checked) or a Gmail `watch` into your Pub/Sub topic (a secret rides in the push URL). A forged notification can cost one poll.
- **Per-job aliases**: `jobs+job-0007@domain`. The aliases made by the careers site (`jobs+job-0007-linkedin@domain`) are looked up in
  `job_email_aliases` first, and the channel in the alias is the source of the application. An unknown code or a closed job falls back to the
  mailbox default job or pool and says so in the event note.
- **What becomes what**: the best resume attachment of a candidate's mail is the application (signature images, logos and inline pictures are
  ignored; PDF, Word, RTF, ODT, text, HTML, photos); the body without quoted replies and signature is the cover note (scanned like the
  resume). With no attachment, the sender and the note are saved and the application waits in Review ("ask for a resume").
- **Forwarded resumes**: mail from a staff member (a Magnet user, or a staff domain) that is a forward reads the original sender; every resume
  in it is its own application, credited to the colleague. A colleague's own address is never used as the candidate's. Staff are trusted
  only when the mail is **authenticated** (the receiving server's topmost `Authentication-Results` says `dmarc=pass`, or the provider proves
  the sender). A bare From header proves nothing: unauthenticated mail that claims a staff address is read as an outside candidate.
- **Guards** (each skip is a ledger row with its reason, so nothing disappears silently): `Auto-Submitted`, `X-Auto-Response-Suppress`,
  `Precedence: bulk`, `List-Id`, bounces and system senders, out-of-office subjects, mail from our own mailbox or aliases (loop), spam headers
  (`X-Spam-Flag`, SCL 5 or more, DMARC fail, SPF and DKIM fail), link farms, the block list, and more than N mails an hour from one sender
  (default 5; staff are exempt), more than `maxPerHour` mails an hour for the whole mailbox (default 300) and more than
  `maxPerDomainPerHour` from one sender domain (default 40; free mail providers are exempt). A cap that holds mail back raises an ops alert
  at most once an hour per kind. Magnet sends no automatic reply, so it cannot answer a machine.
- **Unverified senders never join an existing person**: when the mail is not authenticated and its e-mail matches someone already in Magnet,
  nothing is added to that person. Intake opens a review item ("The sender could not be verified ...") and the event is recorded as skipped
  with `needs_review`. New people from unauthenticated mail are created as before (they are external candidates).
- **Thread dedupe**: a reply in a thread already captured from the same sender, with nothing new attached, is recorded as a duplicate.
  A repeated file is caught by intake's file hash.
- **Health**: `GET /capture/mailbox/health` and the 15 minute connector health check (can it read the mailbox).

## 2. Meta Lead Ads (plan 7.5)

1. In Integrations > Meta: page id, page access token, app secret, and a verify token you invent. Required permissions per Meta's docs:
   `leads_retrieval`, `pages_manage_metadata`, `pages_show_list`, `pages_read_engagement`, `ads_management` (confirm exact names and app
   review needs in Meta's current docs; Magnet's business verification is done).
2. In the Meta app: webhook callback `https://<APP_URL>/api/hooks/capture/meta`, the same verify token, subscribe the `page` object field
   `leadgen`. Then **Subscribe page** in Capture (it calls `POST /{page-id}/subscribed_apps` with `subscribed_fields=leadgen`).
3. Capture > Channels > Meta: map each lead form to a job (and a campaign label if you want one), optionally map questions to candidate fields.
   Standard question names (`full_name`, `email`, `phone_number`, `city`, `company_name`, `job_title`) map by themselves; other questions
   become answers on the application. Date of birth, gender, marital status, military status, address and zip are never stored.

- **Webhook**: `X-Hub-Signature-256` is the HMAC-SHA256 of the raw body with the app secret, compared in constant time; the GET handshake
  compares the verify token the same way. A wrong signature writes nothing. While the connector is off the endpoint answers 503 so Meta retries.
- **Lead**: fetched from the Graph API with the token in an `Authorization` header (never in a URL), fields: ids, campaign, ad set, ad,
  platform, answers. Source is `meta_lead_ads`; campaign is the Meta campaign name made URL-safe (or the form's label); the referrer keeps
  `meta:<fb|ig>:ad:<id>:adset:<id>`. The lead is then scored by the job's existing screening (the job's "score new applicants" switch and approved
  rubric; flag only, nothing is rejected). Knock-out questions of the careers site are not evaluated for lead forms.
- **Backfill** (`POST /capture/meta/backfill`, and every 30 minutes): per mapped form, `GET /{form-id}/leads` with a `time_created` filter and
  paging; recorded by leadgen id, so webhook leads are skipped; exhausted events are revived. `dry_run` only counts.
- **Health check** (every 15 minutes): token valid, page subscribed to `leadgen`, and, when "my ads are live" is ticked, an ops alert if no lead
  arrived for N hours (default 24, at most once a day). Conversions API feedback is not built (behind a later flag).

## 3. LinkedIn (plan 7.5 and 8.5)

- **Sharing works now.** `POST /capture/linkedin/share-kit` builds the post text (short and long), the tracked link
  (`/j/<slug>?src=linkedin&cmp=...`), the per-job apply address, a QR code and LinkedIn's share window link. A recruiter posts it with LinkedIn's own
  window; no API access is needed. When the connector holds a token with `w_member_social` (or `w_organization_social`, which LinkedIn must approve),
  `POST /capture/linkedin/share` posts through the Posts API; `dry_run` shows the exact request.
- **Comment capture needs access granted by LinkedIn.** Reading comments of a company page post needs the Community Management API
  (`r_organization_social`, the member a page admin). The Control Center shows each permission and "Waiting for LinkedIn access" until the grant
  includes the scope. Capture runs only when the connector setting "Comment capture" is `on` AND the scope is granted; then, every 10 minutes,
  comments of the tracked posts (Capture > Channels > LinkedIn) with an email address become candidates (source `linkedin_comment`, campaign
  `comment`) and a welcome email is **drafted** with the tracked apply link, a consent line and a "reply STOP" opt out. A person approves it.
- Comments on a personal profile post cannot be read by API (`r_member_social_feed` is restricted). Use **paste capture**, source "LinkedIn
  comments". Magnet never scrapes LinkedIn. Lead Gen Forms need `r_ads_leadgen_automation` and are not built; use a CSV through the Sheets or paste.

## 4. WhatsApp "send your CV" (Gupshup)

- In Integrations > Gupshup add the app name, API key and an **inbound token** (any long random text). In Gupshup set the callback to
  `https://<APP_URL>/api/hooks/capture/whatsapp?token=<inbound token>` (Gupshup does not sign callbacks, so the secret is in the address;
  compared in constant time).
- A file message becomes an application: the media is downloaded by an adapter (https only, Gupshup hosts only, private addresses refused,
  size limit), checked for type, and sent through intake with the sender's number; a job code in the caption (`JOB-0007`) picks the job, otherwise
  the WhatsApp default job or pool. A text message gets one drafted consent prompt per number per day.
- **Consent comes first.** A CV counts as the answer to the consent prompt only when that prompt was actually **sent** to the number (a person
  approved it and the provider took it) within 30 days. A file from a number with no sent prompt is not downloaded or read: the event is
  skipped with `awaiting_consent`, a prompt is drafted, and the candidate sends the CV again after it. The draft id is the proof kept with the
  event; `submitCaptured` refuses a WhatsApp submit without it.
- **STOP.** `STOP`, `UNSUBSCRIBE`, `CANCEL`, `END`, `QUIT`, `OPT OUT` as the whole message, "please remove me from your mailing list",
  "do not contact me", Hinglish ("message mat bhejo", "band karo", "nahi chahiye") and Hindi ("बंद करो", "नहीं चाहिए", "रोको") put the number on
  the **communication hub's opt-out list** (`comms_suppressions` and the append only `comms_consent_ledger`; there is one list for the whole
  product, and the reader is `comms/intent.ts`, see `docs/COMMS.md`). A sentence that only contains the word ("I quit my job") and a bare "No"
  do nothing. Nothing is drafted for that number afterwards, a draft already waiting is refused when someone clicks Approve (also when the hub
  recorded the STOP), and its files are not read. `START` or `UNSTOP`, exactly, brings the number back and only if it is on the list; it is not
  consent ("Start date?" and "yes" change nothing). A STOP text never creates a CV request. The old `capture_suppressions` table was folded into
  the hub list by migration `p6f_review_fixes`.
  The table is general (`channel` is `whatsapp`, `email` or `sms`) so the communications hub can use the same list.
- Replies are **drafts** (`capture_drafts`, templates `whatsapp_cv_prompt`, `whatsapp_cv_received`, `whatsapp_cv_unreadable`, each with a
  "reply STOP" line). Capture > Drafted replies lists them with the number masked; a person clicks Approve and send, which goes through the
  candidate message provider. API keys and MCP cannot approve. WhatsApp sending through Gupshup arrives in Phase 6; until then the console
  provider logs and the draft is marked approved.

## 5. Paste capture

Capture > Paste (or `capture_paste`): paste one profile or resume, several separated by a line of `---`, or many lines like
`Name, email, phone`. The parser is rules only (a hostile page cannot instruct it) and bounded. The preview lists what was found with problems;
saving needs the recruiter to confirm, **in the web app**, that the people agreed to be contacted or that Magnet may keep their details (an
agent or an API key can preview and dry-run, never save: consent is a person's statement); each entry then goes through
intake (a pasted resume as a text file, a line as a row), so low confidence lands in Review. The same paste twice changes nothing.

## 6. Google Sheets and Excel Online

Capture > Sheets (or `capture_sheet_*`). One sync per tab, two directions:

- **import**: header row mapped with intake's column mapper (auto, or a saved mapping); rows become candidates (new rows since the last run, and a full
  rescan once a day). Re-running adds nobody: a row is the same person by email or phone and name.
- **export**: a snapshot of one job's pipeline (application id, name, stage, status, score, source, applied on, city, experience) is written to
  the tab, replacing its contents. Names follow blind mode; contact details are never exported. Every text cell that starts with `=`, `+`,
  `-`, `@`, a tab or a carriage return is written with a leading quote so a spreadsheet never runs it as a formula (`safeCell`). "Both ways" is one import tab and one export tab.
- Google: Sheets API v4 `values.get`, `values.clear`, `values.update`. Excel Online: Graph `workbook/worksheets/{tab}/usedRange` and
  `range(address=...)` with the drive id from the Excel Online connector. Both borrow the Google Workspace or Microsoft 365 credentials.

## The channel switch

A channel takes in or processes anything only when its own switch (`capture_channels.enabled`) **and** its connector are on (`gate.ts`).
Off means: the Meta webhook answers 503 (Meta retries, the backfill catches the rest), the WhatsApp webhook records the message as `parked`,
paste, LinkedIn paste, sheet syncs and the mailbox poll refuse, and events recorded before the switch-off are `parked` instead of processed.
Parked events are not overdue; the sweep puts them back as soon as both switches are on. The dashboard shows `accepting` and a parked count.

## Dashboard (`/capture`, plan 8.5)

Health: one card per channel (Working, Needs a look, Broken, Off, Not set up), last event, last success, 24 hour counts, the guard, the Meta
lead latency (median, 95th percentile). Retries and dead letters (Try again, Retry everything that failed). Drafted replies. Paste. Sheets.
Channels (settings and setup instructions). Roles: Magnet Admin, Recruiter and Coordinator view; Magnet Admin and Recruiter change things.

## Replay tool

- `POST /capture/events/{id}/replay` (`capture_event_replay`): a finished event is refused unless `force`; a forced run still cannot make a second candidate.
- `POST /capture/replay/failed`: every failed and dead event of a channel, optionally in a time window; `dry_run` counts.
- `POST /capture/replay/raw`: a saved Meta or Gupshup webhook body goes back through the same parser and ledger (signature not checked: admin action).
- Webhook events: `lead.received` (an event became a candidate), `lead.failed`, `capture.event_dead`, `capture.channel_unhealthy`, `capture.draft_created`.
  Audit actions: `capture.*`.

## Pass marks (measured, local, every provider stubbed)

Run: `MAGNET_TEST_PREFIX=p5b_ npx vitest run tests/capture/pass-marks.test.ts` (the lines starting `MEASURED` print the numbers).

| Mark                                                                               | Result                                                                                                                                                                                                                                                                                                                                   |
| ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A Meta lead becomes a scored candidate with source and campaign in under 2 minutes | median 0.12 s, slowest 0.31 s over 10 leads (webhook received to score stored; real queue and AI latency add to it)                                                                                                                                                                                                                      |
| Zero lost leads in a 24 hour webhook replay                                        | 264 leads from 240 people, 303 deliveries (39 duplicates, shuffled), a 3 hour server outage (62 deliveries never arrived), a 3 hour token outage (API 401), 31 HTTP 500 and 11 HTTP 429 from Meta, the connector switched off for 2 hours (23 refused with 503), 12 forged calls: **0 lost, 0 unsettled, 240 candidates for 240 people** |
| Same day for mail and WhatsApp                                                     | 50 messages with duplicates, bounces and thread replies over a 6 hour provider outage, 30 WhatsApp CVs delivered twice with media failures: 70 candidates for 70 people                                                                                                                                                                  |

The real queue adds seconds (pg-boss polling) and the real AI score adds the model latency; the 2 minute mark is not measured against live
providers. The simulation uses a logical clock for retry waits.

## Review fixes (Phase 5 part B review)

| Finding                           | Fix                                                                                                                                                                                                                                               |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Provider bodies in connector logs | `FetchOptions.noBody`; Meta, LinkedIn, Gupshup, Google Workspace, Microsoft 365, Excel and Sheets calls log status, size and time only. The connector detail view redacts older rows. Job `connectors.logs-purge` deletes logs older than 30 days |
| Forgeable staff trust and caps    | Authenticated mail only; global and per-domain caps with alerts; unverified senders never attach to an existing person                                                                                                                            |
| Channel switch                    | One gate for every receiver and the processor (see above)                                                                                                                                                                                         |
| WhatsApp consent and STOP         | Consent only after a sent prompt; opt-out list honoured before any draft and at approval                                                                                                                                                          |
| Blind jobs                        | Intake reasons use the stored alias; capture event views and paste results swap a real name for it                                                                                                                                                |
| Formula injection                 | `safeCell` on every exported cell                                                                                                                                                                                                                 |
| Paste regex cost                  | Linear e-mail finder, line length cap; 500,000 characters parse in milliseconds                                                                                                                                                                   |
| Double send                       | `decideDraft` claims the draft with one conditional update (`draft` to `sending`) before sending                                                                                                                                                  |
| Agents and consent, push secret   | `capture_paste` and `leads_linkedin_capture` are preview or dry-run for agents; the Gmail push secret is returned once, to the web session only                                                                                                   |

New mailbox settings: `maxPerHour` (10 to 5000, default 300) and `maxPerDomainPerHour` (1 to 500, default 40). New migration:
`p5g_review_fixes` (`capture_suppressions`, `capture_drafts.to_hash`); `p6f_review_fixes` moved `capture_suppressions` into the hub's `comms_suppressions` and dropped it.

## Settings and environment

| Variable                      | Meaning                                                                                              |
| ----------------------------- | ---------------------------------------------------------------------------------------------------- |
| `MAGNET_CAPTURE_INLINE`       | `on` processes captured events inside the web process (demos; falls back to `MAGNET_INTAKE_INLINE`)  |
| `MAGNET_CAPTURE_CONCURRENCY`  | parallel `capture.process_event` jobs per worker (default 4)                                         |
| `MAGNET_CAPTURE_PAYLOAD_DAYS` | days to keep the raw payload of finished events (default 30)                                         |
| `MAGNET_INTEGRATION_LOG_DAYS` | days to keep connector call logs (default 30)                                                        |
| `MAGNET_WHATSAPP_MEDIA_HOSTS` | extra allowed hosts for WhatsApp media downloads, comma separated (Gupshup hosts are always allowed) |

None is secret. Provider secrets live in the connectors (encrypted), never in the environment.

## Open items

- Run each adapter once against a live account and mark `endpointsVerified`: Graph mail, Gmail, Meta Lead Ads (needs app review for
  `leads_retrieval`), Gupshup inbound and media, LinkedIn posts and social actions, Sheets and Excel.
- LinkedIn comment access and Lead Gen Forms depend on LinkedIn approving the app. Instagram DM and comment keywords (Spur), the Google Ads lead
  form webhook and the Meta Conversions API are not built (the inbound webhook `lead.received` source and the generic webhook door cover them for now).
- Gmail service-account delegation is not implemented; the connected OAuth account must be the mailbox.
