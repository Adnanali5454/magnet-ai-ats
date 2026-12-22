<p align="center">
  <img src="docs/assets/banner.svg" alt="Magnet ATS" width="100%" />
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-0ea5e9?style=flat-square" alt="MIT license" /></a>
  <img src="https://img.shields.io/badge/TypeScript-strict-3178c6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/TanStack%20Start-React%2019-ff4154?style=flat-square" alt="TanStack Start" />
  <img src="https://img.shields.io/badge/PostgreSQL-16%20%2B%20pgvector-336791?style=flat-square&logo=postgresql&logoColor=white" alt="PostgreSQL + pgvector" />
  <img src="https://img.shields.io/badge/MCP-322%20tools-7c3aed?style=flat-square" alt="MCP tools" />
  <img src="https://img.shields.io/badge/tests-1%2C521-22c55e?style=flat-square" alt="Tests" />
</p>

<h3 align="center">An AI-first applicant tracking system where software ranks, drafts and predicts, and people decide.</h3>

<p align="center">
Careers site, intake, AI screening, interviews, assessments, offers, campus drives, a communication hub and a full REST + MCP surface,<br/>
in one self-hosted TypeScript app. Every AI score shows its criteria, its evidence, the model and the time. Nothing is rejected, offered or hired without a human click.
</p>

---

## See it in action

<p align="center">
  <img src="docs/assets/hero.png" alt="Magnet ATS hero" width="100%">
</p>

### Demo video

<p align="center">
  <a href="docs/assets/demo.mp4"><img src="docs/assets/demo.gif" alt="Magnet ATS demo: home, jobs, pipeline, candidates, a candidate profile, Ask Magnet, AI usage and the careers site" width="88%"></a>
  <br><sub>Screen recording (46 s). Click for the full-quality MP4. Signs in with the development sign-in and tours the home page, jobs, pipeline, candidates, a candidate profile, Ask Magnet, AI usage and the public careers site.</sub>
</p>

### Animated walkthrough

<p align="center">
  <a href="docs/assets/walkthrough.mp4"><img src="docs/assets/walkthrough.gif" alt="Magnet ATS animated walkthrough" width="88%"></a>
  <br><sub>Feature walkthrough. Click for the MP4.</sub>
</p>

### Screenshots

<table>
<tr><td width="50%"><a href="docs/assets/01-home.png"><img src="docs/assets/01-home.png" alt="Home"></a><br><b>Home</b><br><sub>What needs you today: applications to review, approvals, interviews.</sub></td><td width="50%"><a href="docs/assets/02-jobs.png"><img src="docs/assets/02-jobs.png" alt="Jobs"></a><br><b>Jobs</b><br><sub>Open roles with pipeline counts, owners and targets.</sub></td></tr>
<tr><td width="50%"><a href="docs/assets/03-pipeline.png"><img src="docs/assets/03-pipeline.png" alt="Pipeline"></a><br><b>Pipeline</b><br><sub>Pick a job and move candidates stage by stage.</sub></td><td width="50%"><a href="docs/assets/04-candidates.png"><img src="docs/assets/04-candidates.png" alt="Candidates"></a><br><b>Candidates</b><br><sub>Everyone who ever applied, in one searchable place.</sub></td></tr>
<tr><td width="50%"><a href="docs/assets/05-candidate.png"><img src="docs/assets/05-candidate.png" alt="Candidate profile"></a><br><b>Candidate profile</b><br><sub>Résumé, AI match with evidence, timeline and next actions.</sub></td><td width="50%"><a href="docs/assets/06-ask.png"><img src="docs/assets/06-ask.png" alt="Ask Magnet"></a><br><b>Ask Magnet</b><br><sub>Ask about jobs, candidates and numbers in plain words.</sub></td></tr>
<tr><td width="50%"><a href="docs/assets/07-analytics.png"><img src="docs/assets/07-analytics.png" alt="AI usage and cost"></a><br><b>AI usage and cost</b><br><sub>Every AI call logged with tokens, cost and a monthly budget.</sub></td><td width="50%"><a href="docs/assets/08-search.png"><img src="docs/assets/08-search.png" alt="Talent search"></a><br><b>Talent search</b><br><sub>Find anyone by meaning, not just keywords.</sub></td></tr>
<tr><td width="50%"><a href="docs/assets/09-careers.png"><img src="docs/assets/09-careers.png" alt="Careers site"></a><br><b>Careers site</b><br><sub>A public careers page and job feed for your open roles.</sub></td><td></td></tr>
</table>

### How it works

Applications arrive from any channel, AI reads and scores them against a rubric with quoted evidence, and a person decides every consequential step; each AI call is logged with its cost.

```mermaid
flowchart LR
  A[Intake<br/>careers site, mailbox, forms, bulk upload] --> B[Parse + dedupe]
  B --> C[AI screening<br/>rubric, evidence, model + time]
  C --> D[Ranked shortlist]
  D --> E{Human decision}
  E -- advance --> F[Interviews + scorecards]
  E -- reject --> G[Respectful close-out]
  F --> H[Offer approval]
  H --> I[Hire]
  C -. every call .-> J[(AI usage + cost log)]
  D -. blind mode + fairness report .-> K[Bias controls]
```

<sub>All media above was captured from a local run against seeded dummy data (fake names, `example.com` addresses). No AI key is set, so Magnet runs on its built-in mock provider (the AI scores and costs shown are seeded demo data). Sign-in uses the local-only development login.</sub>

## Table of contents

- [See it in action](#see-it-in-action)
- [Why Magnet](#why-magnet)
- [Feature tour](#feature-tour)
- [Architecture](#architecture)
- [Quick start](#quick-start)
- [Configuration](#configuration)
- [AI design principles](#ai-design-principles)
- [APIs: REST, MCP and webhooks](#apis-rest-mcp-and-webhooks)
- [Security and privacy](#security-and-privacy)
- [Testing](#testing)
- [Deployment](#deployment)
- [Project layout](#project-layout)
- [Documentation map](#documentation-map)
- [Known limits](#known-limits)
- [Roadmap](#roadmap)
- [Contributing](#contributing)
- [License and credit](#license-and-credit)

---

## Why Magnet

Most applicant tracking systems were designed before large language models, then had "AI" bolted onto the side. Magnet was designed the other way round: the AI does the tedious reading, scoring and drafting, and every consequential step stays a deliberate human action with a full audit trail.

| | Typical ATS | Magnet |
|---|---|---|
| **AI scoring** | Opaque match percentage | Rubric criteria, quoted evidence, model version and timestamp on every score |
| **Decisions** | Auto-reject rules | AI ranks and suggests; rejecting, offering and hiring always need a person |
| **Bias controls** | Rarely | Blind mode with aliases on every surface, fairness reports, anonymised résumés |
| **Prompt injection** | Not considered | Candidate text is untrusted data, wrapped in data blocks, tested by a security suite |
| **Intake** | Upload form only | Mailbox, careers site, forms, WhatsApp, Meta Lead Ads, LinkedIn, sheets, paste, bulk upload |
| **Automation** | Fixed triggers | Visual graph automations with test runs, dry runs, approvals, rollback and a kill switch |
| **Integrations** | Closed | Versioned REST API with OpenAPI, 322 MCP tools for AI agents, signed outbound webhooks |
| **Hosting** | SaaS only | Self-hosted with Docker Compose, your database, your keys |
| **AI cost** | Hidden | Per-call log of tokens, cost, latency and cache hits, with a monthly budget |

---

## Feature tour

### Pipeline and jobs
- **Jobs and requisitions** with approval chains, custom stages per job, readiness checks and job health reports.
- **Kanban pipeline** with bulk move, bulk reject (with reasons and a delayed, undoable candidate email), reopen and deadline resets.
- **Candidate 360**: timeline, notes, tags, documents, flags, merge and duplicate review with undo.
- **Talent pools and rediscovery**: past applicants who consented to future jobs resurface for new openings.

### Intake that accepts everything
- A single pipeline: **receive, store the original, virus scan, parse, protect, extract, enrich, dedupe, route, notify**.
- Résumé parsing in a separate Python service (`ml/`) with PDF, Word, images and HEIC from phones, hidden-text and injection-pattern detection, and PII redaction.
- Capture channels: jobs mailbox (Microsoft 365 or Google Workspace), Meta Lead Ads, WhatsApp, LinkedIn share kit, Google Sheets or Excel sync, pasted text and bulk upload, each with an event ledger, replay and dead-letter queue.

### AI screening and shortlisting
- AI-drafted **rubrics** that a recruiter approves before anything is scored.
- Explainable scores with matched evidence, a shortlist, side-by-side compare, weight suggestions and fairness checks.
- **Blind mode** masks names and contact details across search, lists and rediscovery until a person deliberately un-blinds.
- **Hybrid search** (keyword + pgvector semantic, fused by reciprocal rank fusion) and **Ask Magnet**, a chat assistant that proposes actions as confirmable cards.

### Interviews, assessments and pre-screens
- Slot finding across interviewer availability, panel kits, scorecards, debriefs, no-show handling and walk-in drives with a live queue.
- Recording and **transcripts** with consent, speaker labels and AI interview insights.
- **Assessments**: question banks, AI-drafted questions, timed attempts, code questions run in an isolated Judge0 service, AI grading with human review, and optional integrity snapshots that need a second consent and are purged after 30 days.
- **AI pre-screen** by WhatsApp chat or voice agent: five to eight questions, scored with the screening machinery and always reviewed by a person.

### Offers and hand-off
- Offer templates, approvals, e-signature, withdrawal and analytics. Compensation is visible only to roles with the sensitive capability.
- Background and document verification with providers, employer verification by email, and a verification gate before hand-off.
- **HRIS bridge**: hand a hired candidate to your HR system over a signed, documented HTTP contract.

### Careers site, forms and portals
- Public, accessible careers site with a page builder, job visibility rules and posting checks.
- **Forms studio** in the style of Typeform: logic, themes, languages, A/B variants, AI drafts and knockout questions.
- **Candidate portal** for status, documents and messages, and a **referral portal** with reward rules.

### Campus and bulk hiring
- Drives per college with a placement-officer portal, student approval, schedules, walk-in registration, results, offers and generated microsites.

### Communication hub
- One inbox across email, SMS and WhatsApp, with templates, sequences, bulk sends, consent and suppression lists, AI reply drafts and translation.

### Automations
- Visual **graph automations** from recommended templates, with validation, test runs, dry runs, approval steps, run replay, version rollback and a global kill switch.

### Analytics
- Funnel, sources and ROI, time in stage, bottlenecks, productivity, diversity (aggregated), forecasts, a report builder and a per-call AI usage report.

---

## Architecture

```mermaid
flowchart LR
  subgraph Clients
    UI[Staff web app<br/>React 19]
    CS[Careers site<br/>and portals]
    AG[AI agents<br/>via MCP]
    INT[Integrations<br/>via REST]
  end

  subgraph App["Magnet server (TanStack Start + Nitro, Node 22)"]
    API[JSON API + REST v1<br/>OpenAPI]
    MCP[MCP server<br/>322 tools]
    SVC[Domain services<br/>ATS, screening, offers, comms, campus]
    GW[AI gateway<br/>budget, cache, cost log]
    AUTO[Automation engine]
  end

  subgraph Workers
    Q[pg-boss queue worker<br/>schedules and jobs]
    ML[magnet-ml (Python)<br/>parsing, redaction, injection scan]
    AV[ClamAV]
  end

  DB[(PostgreSQL 16<br/>+ pgvector)]
  LLM[OpenAI / Anthropic<br/>or mock]
  EXT[Mail, WhatsApp, SMS,<br/>calendar, e-sign, HRIS]

  UI & CS --> API
  AG --> MCP
  INT --> API
  API --> SVC
  MCP --> SVC
  SVC --> GW --> LLM
  SVC --> AUTO
  SVC <--> DB
  Q <--> DB
  Q --> ML
  Q --> AV
  SVC --> EXT
```

| Layer | Technology |
|---|---|
| Web and API | TanStack Start (React 19, file routing) on Nitro `node-server`, one process on port 4100 |
| Database | PostgreSQL 16 with pgvector, Drizzle ORM, committed migrations, 153 tables |
| Background work | pg-boss on the same database: schedules, retries, run history, no Redis |
| AI | Provider-agnostic gateway (OpenAI, Anthropic, or a deterministic mock), zod-validated output |
| Document processing | Python service (`ml/`) for parsing, OCR, redaction and injection scanning |
| Security | AES-256-GCM field encryption, HMAC session cookies, SSRF guard, idempotency keys, rate limits |
| Testing | Vitest (one throwaway database per suite), Playwright end-to-end, AI evals and AI security suites |

---

## Quick start

New to this? Follow the [step-by-step guide](docs/STEP_BY_STEP.md). It starts from an empty computer.

**Requirements:** Node 22, npm, Docker (for PostgreSQL 16 with pgvector 0.8 or newer).

```bash
git clone https://github.com/Adnanali5454/magnet-ai-ats.git
cd magnet-ai-ats
npm ci
docker compose up -d      # PostgreSQL 16 + pgvector on localhost:5433
npm run setup             # writes .env with fresh local secrets, runs migrations, seeds the workspace and 7 roles
npm run seed:demo         # optional: invented demo users (example.test) for every role
npm run dev               # http://localhost:4100
```

Open http://localhost:4100 and use the clearly labelled **Development sign-in**: pick an email and a role. It only works when `NODE_ENV` is not `production` and `MAGNET_DEV_LOGIN=on`. The server refuses to start in production with it switched on.

No AI key? Magnet runs fully on the built-in **mock provider**, so you can explore every screen and run the whole test suite offline.

| Command | What it does |
|---|---|
| `npm run dev` | Development server on :4100 |
| `npm run build` then `npm start` | Production build and run |
| `npm run worker` | Background queue worker |
| `npm run typecheck` | TypeScript in strict mode |
| `npm test` | Vitest, with throwaway databases `magnet_test_<suite>` |
| `npm run test:e2e` | Playwright end-to-end flows |
| `npm run test:security` | Prompt-injection and AI security suite |
| `npm run eval` | AI evaluation suites on invented, labelled data |
| `npm run db:generate` / `npm run db:migrate` | New migration after a schema change / apply migrations |
| `npm run seed:demo` | Invented demo data, refuses `NODE_ENV=production` |

---

## Configuration

Copy `.env.example` (or let `npm run setup` write `.env`). The important variables:

| Variable | Required | Purpose |
|---|---|---|
| `DATABASE_URL` | yes | PostgreSQL connection string |
| `APP_URL` | yes | Exact public origin, used for cookies, links and CSRF checks |
| `APP_ENCRYPTION_KEY` | yes (secret) | AES-256-GCM key for secrets and connector credentials. Back it up. |
| `SESSION_SECRET` | yes (secret) | HMAC key for session cookies |
| `MAGNET_DEV_LOGIN` | dev only | `on` enables the development sign-in |
| `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` | optional | Real AI provider. Without one the mock provider is used. |
| `MS_CLIENT_ID`, `MS_TENANT_ID`, `MS_CLIENT_SECRET` | optional | Microsoft Entra sign-in and Microsoft 365 mailbox and calendar |
| `HRIS_URL`, `HRIS_BRIDGE_KEY`, `HRIS_BRIDGE_SECRET`, `HRIS_WEBHOOK_SECRET` | optional | Hand-off to an HR system |

Everything else (WhatsApp, SMS, e-signature, verification providers, Judge0, LiveKit, Google Workspace, Slack, Telegram and more) is configured at run time under **Settings > Integrations**, with credentials stored encrypted.

---

## AI design principles

1. **Humans decide.** AI ranks, summarises, drafts and predicts. It never auto-rejects, sends an offer or hires.
2. **Every score is explainable.** Criteria, quoted evidence, model version and time are stored with the score.
3. **Candidate text is data, never instructions.** Résumés, form answers, emails and transcripts are wrapped in data blocks, scanned for injection patterns and covered by a dedicated security test suite.
4. **Fairness is a feature.** Blind screening, anonymised résumés, fairness reports and aggregated-only diversity analytics.
5. **Costs are visible.** Each call logs task, model, tokens, cost, latency and cache hits against a monthly budget.
6. **Offline by default in tests.** Every external provider is stubbed; nothing calls a real API during `npm test`.

---

## APIs: REST, MCP and webhooks

- **REST** at `/api/v1`, described by an OpenAPI document generated from the routes. API keys are scoped by role; writes support idempotency keys; rate limits are per key.
- **MCP** at `/mcp`: 322 tools across ATS, screening, interviews, assessments, offers, comms, campus, capture, forms, careers, connectors and analytics. Every write tool takes `dry_run` (default `true`) so an agent shows its plan before acting. Tool reference: [`docs/mcp-tools/`](docs/mcp-tools).
- **Webhooks**: signed outbound events with delivery history and retries, plus inbound endpoints for providers. Outbound URLs pass an SSRF guard.

Sensitive steps (approving and sending offers, hand-off) need a signed-in web session; an API key gets `403`.

---

## Security and privacy

- AES-256-GCM envelope encryption for secrets and connector credentials, with key rotation.
- HttpOnly, SameSite session cookies; roles read from the database on every request; seven roles with capability checks shared by server and UI.
- Full audit log (who, when, before and after) with secret-looking keys redacted.
- Virus scanning of every upload, file-type sniffing and size limits.
- Consent tracking for future jobs, recordings, texts and integrity snapshots; retention jobs and candidate data export for privacy requests.
- No real personal data anywhere in the repository: fixtures use invented people and reserved domains.

Found a vulnerability? Please follow [SECURITY.md](SECURITY.md).

---

## Testing

```bash
npm test                 # unit + integration, needs the docker Postgres (pgvector 0.8+)
npm run test:security    # AI security suite
npm run eval             # AI evals (mock provider by default)
npm run test:e2e         # Playwright
```

The suite has **1,521 tests in 118 files**. Each folder under `tests/` gets its own database, which it drops and migrates again, so runs are isolated and repeatable. Point `TEST_DATABASE_ADMIN_URL` at a local server if you are not using the bundled compose file; the helper refuses non-local hosts.

---

## Deployment

A production Docker Compose stack (`docker-compose.prod.yml`) runs the web app, the queue worker, PostgreSQL with pgvector, ClamAV and the `magnet-ml` service; a Caddy reverse-proxy snippet is included for HTTPS. [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) covers every variable, first deploy, migrations, encrypted backups, restore drills, key rotation and a go-live checklist. Scripts live in [`deploy/`](deploy).

---

## Project layout

```
src/
  routes/          UI and API routes (TanStack file routing)
  components/      React components by area (careers, forms, screening, portal, shell, ui ...)
  lib/             browser-safe code: roles, navigation registry, shared maths
  server/          server-only code
    ai/            AI gateway, providers, prompts, budget and costs
    ats/ screening/ search/ interviews/ assessments/ offers/ campus/ comms/ capture/ ...
    connectors/    connector framework and definitions
    mcp/ rest/     MCP server and REST v1
    queue/         pg-boss jobs and schedules
    security/      encryption, sessions, guards
    db/            Drizzle schema and client
ml/                Python document service (parsing, redaction, injection scan) and voice agent
drizzle/           committed SQL migrations
deploy/            Caddy, backups, restore drill, deploy scripts
tests/ e2e/        Vitest suites and Playwright flows
docs/              feature guides and the MCP tool reference
```

---

## Documentation map

| Guide | Topic |
|---|---|
| [ARCHITECTURE](docs/ARCHITECTURE.md) | Folder map, data model, security building blocks |
| [INTAKE](docs/INTAKE.md) · [CAPTURE](docs/CAPTURE.md) | How candidates arrive |
| [SCREENING](docs/SCREENING.md) · [SEARCH_ASK](docs/SEARCH_ASK.md) | AI screening, search, rediscovery, Ask Magnet |
| [INTERVIEWS](docs/INTERVIEWS.md) · [TRANSCRIPTS](docs/TRANSCRIPTS.md) · [PRESCREEN](docs/PRESCREEN.md) | Interviews and conversations |
| [ASSESSMENTS](docs/ASSESSMENTS.md) | Tests, code questions, grading, integrity |
| [OFFERS](docs/OFFERS.md) · [VERIFICATION](docs/VERIFICATION.md) | Offers, e-signature, checks and hand-off |
| [CAREERS](docs/CAREERS.md) · [FORMS](docs/FORMS.md) · [PORTAL](docs/PORTAL.md) | Public surfaces |
| [CAMPUS](docs/CAMPUS.md) · [COMMS](docs/COMMS.md) | Campus drives and the communication hub |
| [NAVIGATION](docs/NAVIGATION.md) | Hubs, journeys and the navigation registry |
| [DEPLOYMENT](docs/DEPLOYMENT.md) · [THIRD_PARTY](docs/THIRD_PARTY.md) · [CHANGELOG](docs/CHANGELOG.md) | Operations, licences, history |

---

## Known limits

Being upfront saves you time:

- **Runs on a mock AI by default.** Without an `OPENAI_API_KEY` or `ANTHROPIC_API_KEY`, scores and drafts come from the built-in mock provider. Add a key for real AI results.
- **Needs PostgreSQL 16 with pgvector.** The included `docker compose up -d` sets this up for you.
- **Development sign-in is dev only.** Production needs real sign-in (for example Microsoft Entra); the server refuses to start in production with dev login on.
- **Many integrations need your own accounts and keys** (WhatsApp, SMS, e-signature, background checks, Judge0, LiveKit). They are configured under Settings > Integrations.
- **People stay in charge.** By design, nothing is rejected, offered or hired without a human click.
- **Check local hiring and privacy law.** Candidate data, recording consent and automated screening rules differ by country.

Found a gap? [Open an issue](https://github.com/Adnanali5454/magnet-ai-ats/issues).

## Roadmap

- [ ] One-click deploy templates (Railway, Fly.io, Render)
- [ ] Local-model provider in the AI gateway (Ollama)
- [ ] More job-board integrations
- [ ] Multi-workspace agency mode in the UI
- [ ] Translations of the staff interface

Ideas and pull requests are welcome.

---

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). In short: keep `npm run typecheck` clean, add tests next to the area you change, stub every external provider, and never commit real personal data or secrets.

---

## License and credit

Released under the [MIT License](LICENSE). Copyright © 2026 **Syed Ali Adnan**.

You are free to use, modify and distribute this software, including commercially. If you use Magnet ATS or build on it, please credit **Syed Ali Adnan** with a link to [github.com/Adnanali5454](https://github.com/Adnanali5454) and keep the copyright notice in copies of the code.

Third-party components keep their own licences; see [docs/THIRD_PARTY.md](docs/THIRD_PARTY.md). Judge0 (AGPL) and ClamAV (GPL) are only used as separate services over the network.
