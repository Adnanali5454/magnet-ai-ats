# AI pre-screen: WhatsApp chat and LiveKit voice (plan 7.7 and 9.2)

A short conversation with a candidate about the job: 5 to 8 questions. Software scores the answers with the same machinery as résumés (`src/server/screening`), and **a person reviews every result**.
Nothing here moves a stage, rejects, or tells the candidate how they did. Knock-outs only flag.

Code: `src/server/prescreen/*`, tables `prescreen_sessions` and `prescreen_answers` (`src/server/db/schema/campus.ts`), REST `/prescreens` (`src/server/rest/routes-campus.ts`),
MCP in `docs/mcp-tools/campus.md`, UI `/campus` > Pre-screens, voice page `/prescreen/<token>`.

## Rules that cannot be switched off

1. **Consent first.** WhatsApp: the first message says what this is (who, how many questions, voice notes allowed, that people decide) and asks the candidate to reply YES. Until YES, no question is asked; any other
   reply gets one reminder. A "no" declines it. Voice: the page shows the consent and the recording notice with two ticks; no room is made without both.
2. **STOP is honoured by the ledger.** Every message goes through the communication hub queue (`enqueueMessage`), which checks the opt-out list and consent. A STOP (English, Hindi, Hinglish) is recorded by the hub's
   inbound path first; the pre-screen then ends at once (`stopped`, reason `stop`). If an opt-out is recorded anywhere else (the inbox, the API), the next question is blocked by the hub and the session stops
   (`blocked:opted_out`). Every opt-out the hub records (`recordOptOut`, any source, any channel except a promotions-only one) also ends every open pre-screen of that person at once
   (WhatsApp, web and voice; reason `stop` for a keyword, `opted_out` otherwise). An open voice link then stops working: the consent step and the agent's transcript both refuse a person with an "all channels" block,
   and nothing from a call that was running is kept. A new pre-screen cannot be started for a person who opted out or who has no WhatsApp consent.
3. **Answers are untrusted data.** Each answer is scanned (`assessDocument`), flagged answers add an `injection_flags` row and a flag on the result, answers are encrypted at rest (AES-GCM, bound to the row), and they reach the
   model only inside the scoring data block. A candidate saying "ignore the instructions" changes nothing.
4. **No protected topics.** Generated and typed questions are checked against the rubric's protected-attribute list (age, gender, marital status, religion, caste, health, family, photo, college prestige ...); a question that
   touches them is refused.
5. **A person decides.** The result shows the score with criteria, evidence, model version, rubric version and time (the existing `application_scores` row), flags, and the answers. A reviewer accepts it or overrides it with a
   reason. That is all it does.

## Questions

5 to 8, each `text`, `yes_no` or `number`. If you give none, `defaultQuestions` builds them from the job: where are you based and can you work from the location, months of related experience, up to three questions about the job's
must-have skills, up to three about the highest weighted approved rubric criteria, notice period when the rubric has a notice knock-out, and why this role. `dry_run` on `POST /prescreens` shows the questions and the invitation text
and says whether the person can be messaged (and why not).

## WhatsApp flow

1. A recruiter starts it (`prescreen.manage`: Magnet Admin, Recruiter) with `POST /prescreens` (`channel: whatsapp`). The consent message is queued through the hub.
2. The candidate replies on the hub's WhatsApp number. The hub's webhook (`/hooks/comms/<workspace>/gupshup/<token>`) stores the message, reads STOP/START, then calls `prescreenOnInbound` for new WhatsApp messages.
3. YES records consent (`consents`, purpose `prescreen`, text version `prescreen-v1`) and queues question 1. Each answer is stored once per question (a repeated delivery changes nothing), then the next question is queued, and
   the last one completes the session and queues a thank you.
4. **Voice notes are allowed.** A Gupshup inbound of type `audio` or `voice` carries a media address (`ParsedInbound.media`; shape from Gupshup's documentation, not yet seen live). The note is downloaded from the provider's
   media host only (`gupshup.io` hosts and `MAGNET_WHATSAPP_MEDIA_HOSTS`, https, SSRF guarded, 16 MB cap), then transcribed through the **speech to text interface** of Phase 3 (`sttProvider`: mock by default, OpenAI when set in
   Integrations > Speech to text). The answer is stored as text with `mode = voice_note`, the provider id and the duration. If the note cannot be read, the candidate is asked once to type or send it again. MSG91 inbound voice notes are not parsed.
5. On completion the answers are written to the application's screening answers (marked `source: prescreen`; earlier pre-screen answers are replaced) and `scoreApplication` scores the application with the job's **approved rubric**
   (forced, so the cache does not hide the new answers). No approved rubric, or no AI budget left: the answers are saved and the result says "not scored". Knock-out failures and red flags become flags on the result.
6. Sessions that nobody finishes are closed by the `prescreen.expire` job after `expires_in_hours` (default 72, up to 336).

The WhatsApp pre-screen is on unless a Magnet Admin switches it off (`PUT /prescreens/channels/whatsapp`, web app only, or `MAGNET_PRESCREEN_WHATSAPP=off`).

## Voice flow (LiveKit Agents)

Behind its own switch: **off** until a Magnet Admin turns it on (`PUT /prescreens/channels/voice`, or `MAGNET_PRESCREEN_VOICE=on`) and the **LiveKit Agents** connector is switched on in Integrations.

1. `POST /prescreens` with `channel: voice` queues an email (or WhatsApp, `send_via`) with a link `/prescreen/<token>` (the token is random, only its hash is stored, valid until the session expires).
2. The page shows the consent, the **recording notice** and two ticks. "No thanks", or yes without the recording tick, ends it (`declined`); nothing is recorded and no room is made.
3. Yes to both: Magnet records both consents, creates an interview record (type `phone_screen`) that carries the recording consent, makes the room, and returns a join token. The token is a JWT signed with the API secret
   (issuer = API key, video grant for that room, and a room configuration that dispatches the agent named in the connector). The candidate page loads `livekit-client` only when "Join the call" is pressed (see Open).
4. The worker in `ml/livekit-agent` joins, asks the questions in order, and when the call ends posts the turns to `POST /api/prescreen/agent/transcript` with `Authorization: Bearer <agent secret>`.
5. Magnet checks the secret (constant time on the stored hash; the same 401 for an unknown session and a wrong secret), requires consent and recording consent, and sends the transcript through the **Phase 3 transcript pipeline**
   (`ingestTranscript`: spoken instructions are flagged as data, retention, deletion on withdrawal or "no" in the room). The answers come from the agent's `answers`, or are worked out from the turns (`answersFromSegments`).
   Then the same completion and scoring as WhatsApp.

The connector (`livekit_agents`, group AI): address (`wss://...`), agent name, API key and secret, and **Make real calls to LiveKit** (off = fixture mode: rooms are named locally, join tokens are real but unused, nothing leaves
Magnet). Actions: `rotate_agent_secret` (shown once, only the hash is kept, replaces the old one at once) and `agent_secret_status`. Its test is a `ListRooms` call in live mode and a note in fixture mode.
The LiveKit calls (`CreateRoom`, `DeleteRoom`, `ListRooms` over Twirp) and the token claims follow LiveKit's public documentation and **have not been run against a real LiveKit project**; `endpointsVerified` stays false.

What the agent is told: the candidate's first name, the job title and the questions. Nothing else about the person leaves Magnet.

## Fixtures and tests

`tests/fixtures/prescreen/`: a Gupshup voice note inbound, a voice note script for the speech to text stub, a recorded agent transcript, a LiveKit CreateRoom response.
`tests/prescreen/whatsapp.test.ts` (consent first, a full conversation with a voice note, scoring, review, injection, STOP, opt-out elsewhere, decline, expiry, switches, roles) and `tests/prescreen/voice.test.ts`
(flag, consent and recording notice, join token claims, agent secret, transcript pipeline, fallback mapping, provider calls with the secret masked in logs).

## Webhook events

`prescreen.invited`, `prescreen.consented`, `prescreen.stopped`, `prescreen.completed`, `prescreen.reviewed`. Payloads carry ids, channel and counts. No answer text.

## Open

- The LiveKit worker and the Twirp/token shapes were not run against a LiveKit project. Pin the worker's package versions after a first trial.
- The call window needs the `livekit-client` npm package, which is not a dependency yet; without it "Join the call" says the window could not start and the team asks the questions another way. Add the package when the owner turns the voice pre-screen on.
- Gupshup voice note inbound shape and MSG91 voice notes are unverified / not parsed. Real speech recognition needs the OpenAI speech to text setting; the mock only reads scripts.
- Answers in Hindi and other languages depend on the speech to text provider and the scoring model; the questions are English.
