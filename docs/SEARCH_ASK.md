# Search, rediscovery, Ask Magnet and AI usage (Phase 2 part B)

Plan references: 7.6 (rediscover), 9.1, 9.4 (Ask Magnet), 9.5 (cost log), 10. REST `/api/v1` (and `/api/app` for the web app), MCP tools in
`docs/mcp-tools/search.md`. Migration `drizzle/0006_phase2b_search_ask.sql`.

## 1. Search and rediscovery

- **Vectors.** `candidate_embeddings` holds one vector per candidate (pgvector, 1536 dimensions, HNSW cosine index) and `job_embeddings` one per job.
  The text that is embedded is the role, company, skills, location, experience entries and education: **never the name, e-mail or phone**
  (`src/server/search/text.ts`). Mock AI makes hash vectors, so everything works offline; a real key uses the `embed` model (default
  `text-embedding-3-small`) through the AI gateway, so cost, budget and `ai_calls` logging apply. The model name is part of the content hash: change the
  model and the sweep re-embeds everyone, and search only compares vectors of the same model.
- **Jobs on the queue.** `search.embed_candidate` runs when a candidate or profile is created or changed (best effort, singleton per candidate),
  `search.embed_backfill` is a sweep every 10 minutes (up to 1,000 per pass: no vector, old vector, or profile newer than the vector) and
  `chat.purge` removes old Ask Magnet history. With `MAGNET_INTAKE_INLINE=on` the vector is made inside the web process. Admin button: `POST /search/reindex`.
- **Hybrid ranking.** `src/server/search/query.ts`: the semantic list (top 100 by cosine distance) and the keyword list (top 100 by `ts_rank_cd` over
  `to_tsvector('simple', search_text)`, words joined with OR) are fused by reciprocal rank fusion, `score = 1/(60+rank_sem) + 1/(60+rank_kw)`.
  The page shows `relevance` = score relative to the best possible (first in both lists). Modes: `hybrid` (default), `semantic`, `keyword`.
- **Filters.** city, notice period up to N days, experience range, skills (all of), source, current stage, pool, `consent=future_jobs`, and
  `exclude_job_id`. Source, stage, pool and consent are for internal roles only (a filter must not become a way to learn hidden facts).
- **Role scope is never bypassed.** The Phase 1A `candidateScope` SQL runs inside both lists, so a Hiring Manager only finds candidates of their jobs,
  an Interviewer only assigned ones, an Agency user only their own submissions, and workspaces never mix (tested). Results never carry contact or pay.
- **Rediscovery** (`GET /jobs/{id}/rediscover`, button "Find past candidates" on the job page, Ctrl K entry): the job text is embedded (cached by hash),
  only people with the latest `talent_pool` consent given and not withdrawn ("keep me in mind for future jobs") appear, only `active` candidates, nobody who
  already has an application for the job, nobody with an open duplicate review. Each result says why: matched skills, similar past roles
  (current and earlier titles), and earlier applications with their outcome.
- **Add to job** (`POST /jobs/{id}/rediscover/add`, `dry_run` supported): every chosen person is checked again (consent, status, duplicates, scope) and
  added through the normal `addApplication` (job rules, first stage, `application.created` webhook, audit) with source **Rediscovery**. One extra audit entry
  `rediscovery.added` and webhook `rediscovery.added` carry the ids. Re-running adds nobody twice.
- **UI.** `/search` (J and K or arrows to move, Enter to open, filters, mode), Ctrl K shows matching people and "Search everyone for ...", the job page
  has the rediscovery dialog (tick, review the dry run, add).

### Measured (10,000 invented candidates, a laptop, PostgreSQL 16 + pgvector 0.8, mock embeddings, 300 runs each, `npm run perf:search`)

| Query                                      | p50   | p95    | p99    |
| ------------------------------------------ | ----- | ------ | ------ |
| hybrid, no filters                         | 90 ms | 105 ms | 119 ms |
| hybrid, city + notice + experience + skill | 17 ms | 22 ms  | 27 ms  |
| hybrid, consent + source                   | 12 ms | 16 ms  | 24 ms  |
| rediscover for a job (job vector cached)   | 57 ms | 73 ms  | 95 ms  |

Pass mark: p95 under 500 ms. With a real provider the query text is embedded once per distinct query (cached 10 minutes), which adds that provider's
network time; not measured (no key). Filtered scans use `hnsw.iterative_scan = relaxed_order` (pgvector 0.8).

## 2. Ask Magnet

Chat panel on every staff page (button bottom right, `/ask` page, Ctrl K), aware of the page (job, candidate, report) and of the cards ticked on the pipeline.
Code: `src/server/chat/*`, UI `src/components/ask/*`.

- **Closed tool set** (`chat/tools.ts` `ASK_TOOLS`, 23 entries: 16 reads, 7 changes, shown in Settings > Ask Magnet where an admin can switch single tools off). They are
  Magnet's own MCP tools, called with the signed-in person's identity (audit label `mcp:ask-magnet (email)`), so each tool checks role and data scope itself.
  Not on the list, so impossible from chat: reject, withdraw, reopen, hire, create or delete anything, merge, send messages, settings, keys, SQL.
- **Model protocol.** Each step the model returns JSON `{action: tool | answer, tool, args_json, answer}` (structured output, validated with zod, one retry on bad JSON,
  at most 6 steps). Candidate text reaches it only inside data blocks (`<<DATA ...>>`, random boundary) and only after scrubbing: contact and pay fields removed,
  e-mail and phone masked, instruction-like sentences cut out (the Phase 1B detector) and counted. If anything looked like an instruction the turn is marked,
  a note is shown, and **no change can be prepared in that turn**. Numbers and charts come from the tools, never from the model.
- **Changes only through a confirmation card.** For a write tool the model only names what it wants (candidate ids, a stage name). The server builds the real call
  (stage ids resolved per job, ids checked against the person's scope), runs it as a **dry run** and shows the card: each person, from stage, to stage, what is
  blocked and why, and the effects. The call is stored (`chat_pending_actions`, 15 minutes). **Confirm** runs exactly that call, once (claimed atomically), as the
  person; Cancel or expiry leaves everything as it was. Another person cannot confirm it. **Only a person signed in to the web app can confirm or cancel**: `POST /ask/actions/:id/confirm` and `/cancel` answer 403 to API keys and agents, and there is no MCP tool for it (`ask_magnet_ask` is a write-scope tool that can only prepare a card). Cards for tags, pool members and tasks name the candidate (alias in blind mode) and the tag, pool or task, are scope checked and dry run when proposed, and an id that does not exist or is out of scope is rejected at proposal time.
- **Blind mode.** Names, headlines and cities of candidates on a blind job (not un-blinded by this person) are replaced by the alias `Candidate 7QF2` in every tool result, card and dry run, and name or city searches skip them (`screening/blind.ts`, `maskIdentityRows`; the same helper covers search and rediscovery). Text stored for others (task titles) uses the alias for everyone.
- **Sensitive topics** (`chat/sensitive.ts`, checked before any model or tool): listing, searching, filtering, ranking or judging by religion, caste, gender, age (also
  "under 30"), marital status, disability, nationality, looks, name origin and similar, with or without a decision word ("Show me Muslim candidates" is refused). A second
  check sits in the tool layer: the `q`, `skill`, `skills`, `city` and `filters` arguments of the candidate search tools are refused when they name a protected attribute,
  so a model cannot get around the first check; asking for an individual's pay; legal, immigration or medical advice; "reject or hire everyone"; asking for the
  prompt, keys or other people's chats. Each gets a fixed, kind answer and an audit entry with the topic only.
- **Limits.** Per person: questions per minute (default 12) and a daily cost cap (default $2, from `ai_calls`); company-wide the monthly AI budget of the gateway.
  Every model step is one `ai_calls` row (task `chat`, prompt version `ask_magnet.v1`, user, tagged with the job and the conversation).
- **History.** `chat_conversations` / `chat_messages`: titles, messages and cards are AES-GCM encrypted per row (`security/crypto.ts`); every query filters on the owner,
  so nobody, Magnet Admin included, can read, list, delete or continue another person's conversation (a stranger's id looks like a missing one). Deleted
  30 days after the last message (job `chat.purge`, also hidden at once), delete one or all from the panel. Logs and titles pass `redactIds`
  (e-mail, phone, id). Audit entries hold tool names and ids, never text.
- **Offline assistant (Mock AI).** With no key, a small rule based planner answers a fixed set with real tool calls: "How many candidates are in Screening for each
  open job?" (loose stage names: Screening finds Screen), "Show me stuck candidates", "Move these 3 to Phone screen" (uses the cards ticked on the board, or the last
  list it showed), "Find past candidates for this job", funnel, sources, open jobs, candidate summary. Anything else gets a help message. It is labelled Mock AI.
- **Analytics views** used by the chat (also REST and MCP): `analytics_stage_counts`, `analytics_stuck_candidates`, `analytics_funnel`, `analytics_sources`
  (`src/server/analytics/pipeline.ts`, scope applied, `reports.view`).

## 3. AI usage (Analytics page, Magnet Admin only, capability `ai.usage`)

`src/server/ai-usage/report.ts` reads `ai_calls` (and `ai_call_tags` for jobs and conversations): cost per task, per day, per person, per job and per model, tokens in
and out, cache hit rate, typical and slowest 5% wait (cache hits excluded), failed calls, the ten most expensive calls (counts only, no prompts or answers),
budget used against the monthly cap with the alert state (80% and 100% alerts are raised once per month by the gateway: `ai.budget_alert.<month>`), and a CSV export.
Jobs are only attributed where a call is tagged (Ask Magnet does it now; the screening work should tag its calls with `ai_call_tags` the same way).
`npm run seed:demo` adds 1,400 invented AI calls so the page has something to show.

## 4. Settings and operations

- Settings > Ask Magnet (admin): on or off, chat model, daily cost per person, questions per minute, tool list. `PUT /ask/config`.
- `MAGNET_SEARCH_EMBED=off` stops queueing a vector per change (the sweep still catches up). No new secrets. No new dependencies.
- Known limits: the real provider path (OpenAI structured output for the step protocol, real embeddings) is built and unit tested against doubles, not run
  against OpenAI; the keyword side uses the `simple` text config (no stemming, no Hindi analyser); rate limits are per process like the rest of the app.
