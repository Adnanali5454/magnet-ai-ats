# Changelog

## Phase 6 part C: campus and bulk hiring, AI pre-screen

- Campus (plan 7.16): college directory, TPO portal with magic link (one college only), campus drives with stages, public drive page and registration (generated from the job), walk-in queue and QR check-in on the Phase 3 walk-in drive, live dashboard, bulk test invites, bulk interview scheduling across panels and rooms, bulk messages and status letters through the communication hub, results publishing and bulk offers with a preview and a person's confirm, pre-placement talk material. See `docs/CAMPUS.md`.
- Pre-screen (plan 7.7, 9.2): WhatsApp chat (consent first, STOP honoured through the hub ledger, voice notes through the speech to text interface, scored by the screening machinery, human review) and the LiveKit voice pre-screen (connector, agent worker in `ml/livekit-agent`, transcript through the Phase 3 pipeline, behind a switch). See `docs/PRESCREEN.md`.
- Comms: Gupshup and MSG91 callbacks can be authenticated by a secret in the callback address (shown once, hashed, rotatable). See `docs/COMMS.md`.
- REST `/api/v1/campus/*` and `/api/v1/prescreens*`, 36 MCP tools (`docs/mcp-tools/campus.md`), 21 webhook events. Migration `0022_p6c_campus_prescreen` (the lead renumbers at merge).

## Phase 2 part A: AI screening and shortlisting

- Rubric per job (weighted criteria, must-haves, nice-to-haves, red flags, evidence rules, versions) with AI drafting from plain words that a person approves in the web app; scoring with checked evidence, unknown is not zero, protected attributes stripped first; bulk runs with cost estimate, confirm, budget stop and live progress; shortlist with instant re-rank, explain, compare; blind mode with audited un-blind; weight suggestions from decisions; fairness monitor (report only); "Early signal" fit placeholder. See `docs/SCREENING.md`, `docs/mcp-tools/screening.md`. Migration `0006_phase2a_screening`. No new dependencies.

## Phase 2 part B: search, Ask Magnet, AI usage

- Search page and Ctrl K people search; hybrid ranking (meaning + words); filters; "Find past candidates" on every job with reasons and bulk add (source Rediscovery, only people who agreed to be considered for future jobs).
- Ask Magnet chat panel on every page: live numbers and charts, changes only through a confirmation card, private encrypted history kept 30 days, sensitive questions declined, works offline with Mock AI. Settings > Ask Magnet.
- Analytics > AI usage: cost per task, day, person, job; tokens, cache hit rate, wait, budget with 80% and 100% alerts, CSV export.
- REST and MCP for all of it (`docs/mcp-tools/search.md`). Migration `0006_phase2b_search_ask`. Guide: `docs/SEARCH_ASK.md`.

## Phase 1 part C: careers site

- Public careers site under `/careers` (and at the root of a `careers.` host): Puck page builder with versions, job list with filters, job page with Google for Jobs JSON-LD, fast apply with resume pre-fill, consent per purpose, knock-outs checked on the server, honeypot and rate limits, 410 for closed jobs, feeds (`/feeds/jobs.json`, `.xml`, `indeed.xml`), sitemap, robots. See `docs/CAREERS.md`.
- Tracked links `/j/<slug>?src&cmp`, per-job source stats, link builder with QR code, apply e-mail per job and channel. REST, MCP (`docs/mcp-tools/careers.md`). Migration `0005_phase1c_careers`.
- Carry-overs: parallel move test with real locks, Hired needs a free seat and a confirm dialog, recruiters can undo a hire with a reason, editing an approved text puts an open job on hold.

## Phase 1 part A: core ATS

- Requisitions with a configurable approval chain, jobs with pipeline templates, scorecards and SLAs, AI job description writer (human approves), kanban board and table (virtualised), Candidate 360, notes with @mentions, tags, tasks, talent pools, real Home counts.
- REST, MCP (`docs/mcp-tools/ats.md`), webhooks and audit for all of it. Interviewer, Agency and Viewer data scopes tested.

## Unreleased

### Phase 0 part 1: foundations (20 Oct 2026)

- Project skeleton: TypeScript, Node 22, TanStack Start, React 19, Vite, Tailwind 4, Radix, lucide, Drizzle, PostgreSQL 16 with pgvector, zod 4, Vitest, Playwright.
- Local environment: `docker-compose.yml` (Postgres 16 + pgvector on host port 5433), `.env.example`, `npm run setup`, web port 4100.
- Database foundation: workspaces (Internal seeded), users, roles (7), user_roles, audit_log, settings, connectors, connector_credentials, ai_calls.
- Field encryption helpers (AES-256-GCM, versioned envelope, key rotation).
- App shell in the HRIS family look with the Magnet accent: sidebar, top bar, command palette, keyboard shortcuts, dark mode, breadcrumbs and Back, teaching empty states, responsive layout.
- Home ("what needs me today") and Settings pages; the other pages show "coming in a later phase" empty states.
- Development only sign-in (refuses to run in production) with a signed session cookie; `/api/health`.
- Demo seed with invented users; tests for encryption, database, roles, health, dev login; Playwright smoke flow.

## Phase 0 part 2: platform (branch wave2-platform)

- Queue (pg-boss worker, schedules, run history, Settings > Background jobs), AI gateway (OpenAI, Anthropic, mock, budget, cache, Settings > AI), magnet-ml skeleton, production Docker files, DEPLOYMENT docs. Migration `0002_platform_queue_ai`.

## Phase 0 part 2: integrations

- Connector framework (`src/server/connectors/`), 21 definitions, Control Center at Integrations, health monitor job, Home status strip.
- Public REST API `/api/v1` with OpenAPI 3.1, API keys, rate limit, idempotency, cursor pagination; Settings > Developer.
- Inbound webhooks `/hooks/in/<token>` (mapper, HMAC, replay protection, log and replay); outbound subscriptions with outbox `processOutbox()`.
- MCP server `/mcp` with API key auth, `magnet_whoami`, connector and webhook tools (`docs/mcp-tools/`).
- Structured logs with request ids, optional error tracking, `/api/health/deep`, `sendOpsAlert`, weekly report skeleton.
- Migration `drizzle/0002_integrations_platform.sql` (rename on merge).

## Phase 1 part B: intake (20 Oct 2026)

- magnet-ml: real parsing (pdfminer, python-docx XML, Tesseract English and Hindi, HEIC, LibreOffice for legacy DOC, Docling and LLM Guard when the heavy image is built), hidden text detection, /parse /scan /redact.
- Intake pipeline as queue job `intake.process_item`; originals kept (local disk, S3 adapter), virus scan hook (clamd), type by content, profile extraction through the AI gateway, dedupe, review, routing.
- AI security layer: hidden text, injection patterns (English, Hindi), encoded payloads, visible "Manipulation attempt" flag with the exact text, `injection_flags`.
- Bulk upload (files, folders, ZIP) with live progress board (server-sent events), spreadsheet import with saved mappings, duplicates screen, merge with 7 day undo, review screen, parsing quality panel.
- REST `/api/v1/intake/*`, MCP tools (`docs/mcp-tools/intake.md`), `submitApplication` for the careers site (`docs/INTAKE.md`). Migration `0004_phase1b_intake`.

## Phase 4 (offers, verification, portal, referrals)

- Offer builder with templates and encrypted pay, HR approval with Teams cards and one-time decision links, send through the HRIS bridge (idempotent), signature webhooks with signature check and idempotency, one-minute safety timer, hand-off to a pending Employee (`docs/OFFERS.md`).
- Candidate portal at `/me` (status, interviews, documents, messages, offer, my data) and referral portal at `/referrals` (`docs/PORTAL.md`).
- Document checklists, employer verification emails with reminders, background check vendor adapter with a sandbox vendor, verification gate before the final offer (`docs/VERIFICATION.md`), DigiLocker research note.
- REST, MCP (`docs/mcp-tools/offers.md`, `verification.md`, `referrals.md`), webhook events, audit entries. Migration `0012_p4_offers_portal`.

## Phase 5 part A: Magnet Forms

- Candidate form studio: 26 question types, one-at-a-time or one-page layouts, logic jumps, show and hide, required rules, hidden fields, recall, scoring and calculator, endings by score, knock-outs that only flag, themes, sandboxed CSS, languages, sharing and embeds, partial responses with resume and a human approved reminder, spam protection, duplicate rule, limits and dates, A/B, analytics, AI form builder, knock-out ideas and answer summaries, 9 templates.
- Submissions create a candidate and application through the Intake door with source and campaign, consents with their exact words, files and a booked interview. REST, MCP (`docs/mcp-tools/forms.md`), webhook events, audit logs. Migration `p5a_forms`. Guide: `docs/FORMS.md`. No new dependencies.

## Phase 5 part B (capture channels)

- Capture ledger, retries, dead letters and a lost-lead guard; jobs mailbox (Microsoft 365 and Gmail), Meta Lead Ads, WhatsApp CVs (Gupshup), LinkedIn sharing and comment capture (flagged), paste capture, Google Sheets and Excel Online sync, a replay tool and the `/capture` dashboard (`docs/CAPTURE.md`).
- REST `/api/v1/capture/*`, MCP (`docs/mcp-tools/capture.md`), webhook events, audit entries. Migration `0016_p5b_capture`.
