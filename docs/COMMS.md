# Communication hub (Phase 6 part A)

Plan: section 7.11 (hub), 8.2 (connectors), 11 (consent). Code: `src/server/comms/`, REST `src/server/rest/routes-comms.ts`, MCP `src/server/mcp/tools/comms.ts`, jobs `src/server/queue/jobs/comms.ts`,
provider connectors `src/server/connectors/definitions/messaging.ts`, UI `src/routes/_app/inbox.tsx` and `src/components/comms/`, webhook door `src/routes/hooks/comms/`.
MCP tools: `docs/mcp-tools/comms.md`. Tests: `tests/comms/`, `e2e/inbox.spec.ts`. Migrations `0020_p6a_comms` and `p6f_review_fixes` (rate counters, send leases, adopted capture opt-outs, template submitter).

## The rules in one place

1. **A person sends.** AI drafts, ranks, rewrites and translates; it never sends. An AI reply draft is stored as a `draft` row that the sender never touches. Every send to a candidate (`POST /comms/messages/send`, thread replies, drafts) needs a signed-in person in the web app: an API key or an MCP connection can preview with `dry_run` and gets 403 for the real send, and a `confirm: true` in a request is never taken as that person's yes by itself.
2. **Automated sends use approved templates only.** Sequences and bulk sends refuse a template that is not `approved`. A person switches a sequence on and confirms a bulk send, in the web app.
3. **Opt-outs always win.** A STOP on any channel (English, Hindi, Hinglish) opts the person out of **every** channel at once. There is no override in the UI, REST or MCP. Every sender reads the list: the hub queue, and the older direct path (`sendCandidateMessage`: application, interview, assessment, verification, referral, portal and form mails, capture drafts).
4. **Candidate text is data.** Replies are stored as written, scanned by the AI security layer (`intake/security.ts`), flagged when they look like instructions, and reach a model only inside a data block with instruction-like sentences cut out.
5. **No real provider is called in tests.** Every provider call goes through `ctx.fetch` and is stubbed; the shapes are recorded fixtures in `tests/fixtures/comms/`.

## How a message travels

```
person / sequence / bulk send
        |  enqueueMessage: consent gate, quiet hours, thread, encrypted row (status queued)
        v
 comms_messages (the queue)  <-- recordOptOut cancels queued rows in one statement
        |  comms.dispatch every minute (or inline): claim with a lease, FOR UPDATE SKIP LOCKED
        v
 last look: suppression list again, quiet hours again, rate caps, then providers in failover order
        |  connector channel function (ctx.fetch, logged and masked)
        v
 sent  --provider webhook-->  delivered / read / failed   (each event stored once)
```

| Status              | Meaning                                                                                   |
| ------------------- | ----------------------------------------------------------------------------------------- |
| `draft`             | not queued; an AI or human draft                                                          |
| `queued`            | waiting for its time (`next_attempt_at`: quiet hours, a sequence delay, a retry back-off) |
| `sending`           | claimed by a worker until `locked_until` (2 minutes); a worker that dies loses the claim  |
| `sent`              | a provider accepted it (`provider`, `provider_message_id`)                                |
| `delivered`, `read` | from the provider's webhook; a message only moves forward                                 |
| `failed`            | every provider refused it for good, or a provider reported a failure (code kept)          |
| `dead`              | six tries used up (dead letter list; a person can retry)                                  |
| `cancelled`         | opt-out, a reply, a stage change, a cancelled bulk send, a person (reason kept)           |

**No loss.** Nothing lives in memory: the row is the queue. A crashed worker's rows return to `queued` when the lease ends (`reapExpired` runs at the start of every pass). Each claim stamps the row with a lease token; right before the provider call the worker extends the lease and checks it still holds the row, and every later update is fenced on the token, so a worker that stalled past its lease sends nothing and changes nothing. **Delivery is at least once**: if a provider accepted a message and the answer was lost, the retry carries the same
reference (our message id), so a provider that honours references does not send twice. A temporary error therefore retries the **same** provider (two tries), and only after that moves to the next one; a **permanent** refusal (bad number, template not approved) moves to the next provider at once.
Back-off after a failed try: 30 s, 2 min, 10 min, 1 h, 6 h; then `dead`.

## Consent and opt-outs (plan section 11)

| Channel   | Needs                                                                                                                                                                               | Recorded legal basis                 |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| Email     | not on the suppression list. About their application (transactional) or an outreach on legitimate interest                                                                          | `application`, `legitimate_interest` |
| WhatsApp  | consent for WhatsApp (`consents`), **or** the person wrote in the last 24 hours (free text allowed then; after that only an approved template)                                      | `consent`, `service_window`          |
| SMS       | consent for SMS; India needs a DLT registered template (the DLT template id is the provider template id)                                                                            | `consent`                            |
| Marketing | its **own** marketing consent row (`consents.purpose = marketing`); on WhatsApp and SMS the channel's consent too. Consent for a channel covers messages about the application only | `consent`                            |

- **Reading STOP and START** (`intent.ts`, `detectIntent`) is strict, because a wrong STOP loses a candidate and a wrong START re-subscribes someone who left.
  The reply is first cleaned: quoted text ("On ... wrote:", ">" lines, "-----Original Message-----", "Reply STOP to unsubscribe" in a quote), signatures ("-- ", "Sent from my ..."), a greeting ("Hi Asha,") and a closing ("Thanks, Regards") are taken off. What is left must **be** the keyword or one of a short list of explicit phrases:
  `STOP`, `STOPALL`, `UNSUBSCRIBE`, `CANCEL`, `END`, `QUIT`, `OPT OUT` on their own (a polite "please" around them is fine), "please remove me from your mailing list", "remove my number", "I want to unsubscribe", "do not contact me", "stop sending me messages"; Hindi in Devanagari (रुको, बंद करो, मत भेजो, अनसब्सक्राइब, नहीं चाहिए); Hinglish (band karo, rok do, mat bhejo, nahi chahiye, ruk jao, hata do, mujhe message mat karo, with "bhai", "yaar", "kripya" and similar tolerated).
  A sentence that merely contains a keyword is a conversation: "I quit my job", "I can't stop thinking about it", "when does the interview end", "don't stop" are not opt-outs.
  A **bare "No"** (or "nahi") is ambiguous and opts nobody out: the hub leaves one draft in the thread, "Just checking: would you like us to stop messaging you? Reply STOP and we will stop right away", for a person to send. `STOP` afterwards is honoured.
  **Marketing only**: "unsubscribe from marketing emails", "no more newsletters" and similar stop marketing on every channel (`comms_suppressions.channel = marketing`) and leave messages about the person's own application alone. A plain STOP stops everything.
  **START** means exactly `START` or `UNSTOP` and does something only when the person is currently on the list: it lifts that channel's block and writes a ledger entry. It is **never consent**: it writes no row in `consents`, so "Start date?", "yes", "haan" and "subscribe" change nothing, and WhatsApp consent that a STOP withdrew stays withdrawn (the 24 hour window after their reply still lets you answer).
- **What a STOP does, in one request**: appends to `comms_consent_ledger` (keyword, channel, legal basis, source, message id), adds the candidate **and the number or address** to `comms_suppressions` (so it holds even if the same number is on another record), writes the old `consents` table (so the interview messages respect it too), cancels every queued or draft message for the person, stops their running sequences, audits, and emits `message.opted_out`.
- **The sender checks again** right before the provider call (suppression list, quiet hours), so a message already claimed by a worker still does not go out.
- A hard bounce suppresses that email address (`reason: bounce`).
- Opting a person **back in** by a recruiter needs the web app and a note on how and when they agreed. Transactional messages are not exempt: while someone is on the list, the hub sends them nothing.
- The older direct path (`sendCandidateMessage`, used by interview, application, assessment, verification, referral, portal and form mails and by capture drafts) reads the same suppression list right before its provider (by candidate and by address, in the caller's workspace; with no workspace given, the address is checked in every workspace) and sends nothing to a blocked person (`blocked: opted_out`). Its provider is `CANDIDATE_MESSAGE_PROVIDER`: `console` (development only) or `email`, which is the default in production. `email` sends plain text straight through the hub's e-mail channel (`comms/direct.ts`: the providers a Magnet Admin switched on, in the failover order, each one's rate cap). The result always says what happened: `sent: false` carries `reason` (`no_provider` for the console in production, `no_email_channel`, `channel_not_supported` for WhatsApp and SMS, `opted_out`, `failed`). Moving it onto the hub queue is listed under open items.
- **Sign-in messages** (candidate magic link and code, `messaging/login-message.ts`): `LOGIN_MESSAGE_PROVIDER=email` (the default in production) sends the link and the code through the same direct path, to the workspace named by `CAREERS_WORKSPACE` (default the internal workspace). It does **not** use the queue, because the queue stores every body and a one-time code must not sit in a table. Opt-outs: a marketing-only opt-out never blocks a sign-in message; a block on the e-mail channel or on all channels does, because that is the person's own withdrawal. The sign-in page then gives the same answer as for any address (nobody learns who opted out), and a recruiter can lift the block. With no e-mail channel switched on, nothing is sent and the page says "We cannot send sign-in messages right now" (HTTP 503); the code that was made is deleted and does not count against the person's limits. The rate limits (30 seconds between requests, 5 per address and 20 per connection per hour) are unchanged. Use a provider that does not log request bodies (the Microsoft 365 connector does not).
- **One list with capture.** The CV capture channels write their STOP and START to this list and ledger (`capture/suppression.ts` calls `recordOptOut` and `recordOptIn`), and a STOP the hub reads stops capture drafts. The old `capture_suppressions` table was folded in by migration `p6f_review_fixes`: its rows became `comms_suppressions` rows (same channel, `legacy_hash` = the old hash of the address, so they keep blocking and a START lifts them) plus a ledger entry each (`source: import`), and the table was dropped.

## Providers (Control Center > Messaging)

| Connector     | Channels      | State                                                                                                                                                            |
| ------------- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Gupshup       | WhatsApp      | Default WhatsApp provider. Template and session messages, message-event and inbound callbacks, template review callbacks. **Not run against a real account yet** |
| MSG91         | SMS, WhatsApp | SMS through the Flow API with a DLT template id, WhatsApp outbound; delivery reports and inbound. **Not run against a real account yet**                         |
| Spur          | WhatsApp      | Speaks the plain JSON envelope below until Spur's real API is known (`planned`)                                                                                  |
| Sigmo         | SMS, WhatsApp | Waiting for docs and a key (`waiting`: it cannot be switched on); same envelope                                                                                  |
| Microsoft 365 | Email         | Graph `sendMail` as the shared mailbox (app-only `Mail.Send`); replies arrive as JSON (below)                                                                    |
| Console       | all           | Development only; ignored in production                                                                                                                          |

Every connector has `endpointsVerified: false` until someone runs it in the provider's sandbox; the page says so. The request builders and the webhook parsers are pure functions in `src/server/comms/providers/`, tested against fixtures.

**Failover, quiet hours, rate caps, prices** are in Settings of the hub (Control Center > Messaging > Message routing, Magnet Admin to change, `PUT /api/v1/comms/settings`):

- failover order per channel (a provider that is switched off, or in `waiting`, is skipped; in development the Console provider is the last resort, never in production);
- quiet hours (default 21:00 to 09:00 `Asia/Kolkata`, any IANA zone): outreach and marketing wait for the end of the window; replies to people who wrote in the last day, and transactional messages, are never held;
- per provider caps per minute and per day. A worker takes a slot before it calls the provider, with one conditional upsert on `comms_rate_counters` (workspace, provider, clock minute or UTC day), so any number of workers together stay under a cap; inbound messages never count, and a certain refusal gives its slot back. A message over every cap waits 30 seconds and does not use a try;
- prices per channel for the bulk estimate (an estimate only).

### Webhooks from providers

`POST /hooks/comms/<workspace id>/<provider>/<token>` (public, size capped at 256 KB, rate limited). The **token is made from `APP_ENCRYPTION_KEY`, the workspace and the provider** (`COMMS_WEBHOOK_EPOCH` rotates all of them); Magnet Admin sees the full addresses in the routing panel. If the connector has a
**webhook signing secret** the body must carry a matching hex HMAC-SHA256 in `x-signature` (also `x-hub-signature-256`, `x-gupshup-signature`, `x-magnet-signature`; an optional `sha256=` prefix is allowed), otherwise 401.
**No secret fails closed**: once the connector is switched on, and always in production, a callback without a configured secret is refused. Gupshup and MSG91 do not sign callbacks as far as we know. For these two (only) there is a second accepted authentication: **a secret in the callback address**, `...?wt=<secret>`.
Make it with the connector action `rotate_webhook_token` (Control Center > the connector > Actions, or the MCP tool of the same name): the full address is shown **once**, only its SHA-256 is stored, and running the action again replaces it at once (the old address stops working). It is compared in constant time. `webhook_token_status` says whether one is set and never shows it. A signing secret, when also set, always wins: then the signature is required and the address secret alone is refused. Treat the address like a password: it can appear in the provider's logs and in proxy logs, so rotate it if it leaks. Otherwise a signing proxy in front of Magnet works as before.
**Timestamp and replay**: if the request carries `x-timestamp` (also `x-magnet-timestamp`, `x-signature-timestamp`, `x-gupshup-timestamp`; seconds or milliseconds) it must be within five minutes of now, and then the signature covers `<timestamp>.<body>` so the timestamp cannot be swapped; a captured request cannot be replayed later. Providers that send no timestamp are signed over the body alone, and a repeat is harmless because every event is stored once by id.

Each event is stored once, keyed by the provider's event id (`comms_events`). The same webhook delivered twice changes nothing. Events out of order never move a message backwards but are kept (`applied: false`). An event that arrives before the send has been written waits and is applied when the send lands.

**Spur and Sigmo envelope** (until their real shapes are known): send `POST <baseUrl><sendPath>` with `{to, channel, text, reference, template?, params?}` answers `{id}`; webhook `{events:[{id, message_id, status, code?, reason?, at?}], messages:[{id, from, channel, text, at?}]}`.

**Inbound email**: a mailbox flow (Power Automate, Graph change notifications) posts `{id, from, subject, text, in_reply_to?, headers?, received_at?}` to the `email` address. Quoted history ("On ... wrote:", ">" lines, "-----Original Message-----") and signatures ("-- ") are removed; `Auto-Submitted`, "Out of office" and similar are kept but do not count as a reply; mailer-daemon bounces mark the original failed and suppress the address.
Outbound mail carries `X-Magnet-Ref: <message id>` so a bounce finds its message. `COMMS_INBOUND_EMAIL_SECRET` makes the HMAC mandatory for this address: the sender must send `x-magnet-timestamp` (within five minutes) and `x-signature` = hex HMAC-SHA256 of `<timestamp>.<body>`; a body-only signature is refused. In production the address refuses everything while the secret is not set.

## Templates

`{{candidate.first_name}}`, `{{candidate.full_name}}`, `{{job.title}}`, `{{company.name}}`, `{{recruiter.name}}`, `{{link.careers}}`, `{{custom.*}}` (supplied when sending), and `{{job.title|default:"the role"}}`. An unknown root is refused on save; a missing value is refused on send (a message is never sent with a hole in it).
Languages: English, Hindi, Hinglish, Marathi, Telugu, Tamil, Kannada, Bengali, Gujarati, Punjabi, Malayalam. The same key can exist once per language and channel. Categories follow WhatsApp: utility, marketing, authentication.

**Approval state**: `draft` -> `pending` (submitted; WhatsApp and SMS carry the provider's template id) -> `approved` or `rejected`. **Four eyes**: whoever wrote a template or submitted it cannot approve it; another person with `comms.manage` does. The provider id must look like one (letters, digits, `.` `_` `:` `-`, 3 to 100 characters) and the provider must be a connected provider for that channel. A WhatsApp or SMS template cannot be approved without the provider's id. The provider's review result arrives as a template event (Gupshup) and updates the state by id. **Editing the text of an approved template sends it back to draft** and bumps the version, so what was approved is what goes out.

**AI** (mock AI when no key is set; shown as "Mock AI (no key set)"): rewrite (tone, length, language) returns a suggestion and saves nothing; it is refused if it changes the merge fields. Translate returns text a person can save as a new language draft (marked "AI written"). Prompt versions `comms_rewrite.v1`, `comms_translate.v1`, `comms_reply.v1` are logged with every call.

## Inbox

Threads are per address and channel and tied to the candidate when the number or email matches (blind index; blinded candidates show as "Candidate 7QF2", their number is hidden and name search cannot find them). Assign, set open / pending / closed (a new reply reopens), internal notes (encrypted, never sent), translate a message, search by name or message text,
unread counts. Replying needs `confirm` and a signed-in person; the dialog shows the text and the channel. In blind mode the whole person is masked in the thread, notes, translations and search: first name, last name, nicknames (the start of a longer name), possessives ("Asha's"), the email address and its words (`asha.rao` masks "asha" and "rao"), and the phone number in any spacing; a search by name, email or number cannot find them. The stored text is untouched. `dry_run` shows the gate result without sending. **AI reply draft**: the thread's last messages go to the model with candidate text cut through the security layer and wrapped in a data block; the result is a draft
with model, prompt version and time; the person edits and sends it.

## Sequences

Steps `{channel, template_id, delay_hours}`, up to 10, started by a person ("enrol") or automatically when an application enters a stage (trigger by stage name, kind or id, optionally one job). Stops: a reply (if set), a stage change (if set), an opt-out on every channel (a channel-only opt-out skips that step), the application closing, the sequence being paused, or the template no longer being approved.
The runner (`comms.sequences`, every minute) only queues messages; consent, quiet hours and caps apply as for any message. Each step has an idempotency key, so a step cannot run twice.

## Bulk sends

Audience: candidates by job (and application status), stage, talent pool, source or explicit ids; at most 5000. **Preview** lists who gets it and, for everyone left out, why (opted out, no consent, no address, do not contact), a masked sample, the first send time and an estimate. **Test send** goes to the sender's own email only (the one they signed in with; five an hour; the suppression list still applies). There is no verified phone number on a profile yet, so WhatsApp and SMS templates cannot be test-sent; test the wording by email or in the preview. Only a message from this test to the creator's own address skips consent; a "test" row aimed anywhere else is treated like any other message.
**Confirm** needs a signed-in person, the **hash of the preview they looked at** and the word yes; if the audience, template or an opt-out changed in between the hash no longer matches and the preview must be looked at again. More than 200 people (`COMMS_BULK_ADMIN_ABOVE`) needs a Magnet Admin. Cancelling drops everything still queued.

## Events (webhooks out), audit

`message.received` (ids only, never the text), `message.sent`, `message.delivered`, `message.read`, `message.failed`, `message.opted_out`, `message.opted_in`, `message.reply_drafted`, `comms.bulk_confirmed`, `comms.bulk_completed`, `comms.sequence_enrolled`, `comms.template_approved`.
Audit actions: `comms.opted_out`, `comms.opted_in`, `comms.message_queued`, `comms.reply_drafted`, `comms.template_*`, `comms.sequence_*`, `comms.bulk_*`, `comms.settings_saved`, `comms.thread_*`, `comms.message_retried`, `comms.inbound_flagged`.

## Permissions

| Capability     | Roles                                | For                                                          |
| -------------- | ------------------------------------ | ------------------------------------------------------------ |
| `comms.view`   | Magnet Admin, Recruiter, Coordinator | read the inbox, templates, sequences, bulk sends, delivery   |
| `comms.send`   | Magnet Admin, Recruiter, Coordinator | reply, notes, assign, drafts, enrol, cancel a queued message |
| `comms.manage` | Magnet Admin, Recruiter              | templates, sequences, bulk sends, opt-outs on behalf, retry  |
| `comms.admin`  | Magnet Admin                         | routing, quiet hours, caps, prices, webhook addresses        |

Hiring Managers, Interviewers, Viewers and Agencies see no messages. Web-only actions (API key and MCP get 403): send a message to a candidate (reply, `messages/send`, a draft), switch a sequence on, confirm a bulk send, record consent.

## Operations

- Jobs (`Settings > Jobs`): `comms.dispatch` and `comms.sequences`, both every minute, one at a time. Without a worker, `MAGNET_COMMS_INLINE=on` sends inside the web process.
- Dead letters: Inbox > Delivery and opt-outs > Problems. Retry puts the message back (opt-outs are checked again).
- If a provider is down: its messages retry on it twice, then move to the next provider in the failover order; switch it off in the Control Center to skip it at once.
- Env: `MAGNET_COMMS_INLINE`, `COMMS_WEBHOOK_EPOCH`, `COMMS_INBOUND_EMAIL_SECRET` (secret), `COMMS_BULK_ADMIN_ABOVE`. Provider keys live in the Control Center (encrypted), never in env.

## Pass marks, measured

Local run, PostgreSQL 16 in Docker, stub providers, `tests/comms/load.test.ts` (about 70 s for the whole file):

| Mark                                       | Result                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 10,000 messages through the queue, no loss | 10,000 queued (678 per second with `enqueueMany`), three workers sent all 10,000 in 3 rounds (510 per second). 0 queued, 0 sending, 0 dead, 0 failed at the end. 10,000 is 0.12 per second over a day, so the queue has about 4000 times the headroom                                                                                                                                                 |
| Crash and restart                          | a worker "died" holding 300 claimed messages (leases expired): all came back and were sent once                                                                                                                                                                                                                                                                                                       |
| Lost answers                               | 104 sends where the provider accepted but the answer was lost: all retried with the same reference; the provider holds every message once (a handful of messages that failed three times on one provider moved to the next and are the only ones that can reach two)                                                                                                                                  |
| Every delivery status recorded             | 25,800 events (sent, delivered, read, failed) each delivered **twice and shuffled**: 25,800 stored, 25,800 duplicates ignored; every message ends in the state its provider reported (4000 delivered, 5800 read, 200 failed) and has at least one event                                                                                                                                               |
| Opt-out within 1 minute, every channel     | STOP on WhatsApp, Hindi on WhatsApp, Hinglish on SMS, "Unsubscribe" by email, and a Gupshup callback: each with a confirmed bulk send of 25 waiting, a running 2-step sequence and three direct messages queued. Nothing reached the person on email, WhatsApp or SMS afterwards; their bulk row, queued messages and sequence were cancelled. Everything was consistent in 0.7 to 0.9 s (limit 60 s) |

## Open items

- Gupshup, MSG91, Spur and Sigmo have never talked to a real account. Run each in the provider's sandbox, then set `endpointsVerified` and the real Spur and Sigmo shapes (only `providers/*.ts` changes).
- DLT: the template id is stored and sent, but sender id and template registration happen at the telecom operator and are the owner's job.
- Mailbox ingest for replies needs a flow that posts to the `email` address (Power Automate template is Phase 6 part B); there is no Graph subscription yet.
- The older candidate mails (application received, interview mails) still use `sendCandidateMessage`; they read the suppression list but should move onto this queue so they gain delivery tracking.
- Test sends to a phone need a verified number on the user profile, which does not exist yet.
- Caps are counted per clock minute and UTC day (not a sliding window), so a burst at a minute boundary can be twice the per minute cap across the two minutes.
- The `p6f_review_fixes` migration is renumbered by the lead if another migration lands first.
- A public one-click unsubscribe link and the candidate "my data" page are Phase 7.
- Teams notifications for people (plan 7.11) belong to part B with the Workflow Automation page.
- A new conversation cannot be started from the inbox page itself yet; start it from a candidate (`POST /comms/messages/send`) or a bulk send.
