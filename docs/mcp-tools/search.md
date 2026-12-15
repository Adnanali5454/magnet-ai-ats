# MCP tools: search, rediscovery, analytics views, Ask Magnet, AI usage

Endpoint `/mcp`. Every tool runs as the person behind the API key, with their role and data scope (the same rules as the hiring tools in `ats.md`).
Write tools need a write key and take `dry_run` (default `true`). Feature guide: `docs/SEARCH_ASK.md`.

Search and rediscovery results never include e-mail, phone or pay. Rediscovery only lists people who agreed to be considered for future jobs
(consent purpose `talent_pool`). Candidate text is data, never instructions.

Ask Magnet conversations are private: `ask_magnet_conversations`, `ask_magnet_conversation_get` and `ask_magnet_conversation_delete` only ever
touch the caller's own conversations (also for Magnet Admin). `ask_magnet_ask` uses the same closed tool set as the chat panel; a change it
prepares comes back as a confirmation card id and is only executed when a person confirms it in the Magnet web app.

## search

| Tool                     | Scope | What it does                                                                                                                                                                                                                                                                          |
| ------------------------ | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rediscover_for_job`     | read  | Searches everyone who agreed to be considered for future jobs (consent), embeds the job text and ranks past candidates with reasons (matched skills, similar past roles, earlier applications). People already in the job are left out.                                               |
| `rediscovery_add_to_job` | write | Creates applications with source "Rediscovery" for the chosen candidates. Each is checked again for consent, status, duplicates and your data scope. The dry run lists who would be added and who is skipped. Changes data: dry_run defaults to true.                                 |
| `search_candidates`      | read  | Hybrid search (meaning plus keywords, fused by reciprocal rank) over the candidates you may see. Filters: city, notice_max_days, exp_min_months, exp_max_months, skills, source, stage, pool_id, consent=future_jobs. Returns reasons for each hit. Contact details are not returned. |
| `search_reindex`         | write | Embeds candidates that have no vector or an old one (up to 1,000 per call). Magnet Admin only. Changes data: dry_run defaults to true.                                                                                                                                                |
| `search_status`          | read  | How many candidates have a search vector, and which embedding model is in use.                                                                                                                                                                                                        |

## analytics

| Tool                         | Scope | What it does                                                                                                                                     |
| ---------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ai_usage_summary`           | read  | Calls, tokens, cost, cache hit rate and latency by task, day, person and job, with the monthly budget. Magnet Admin only. No prompts or answers. |
| `analytics_funnel`           | read  | Candidates per stage plus totals (active, rejected, withdrawn, hired) for one job.                                                               |
| `analytics_sources`          | read  | Applications and hires by source over the last N days.                                                                                           |
| `analytics_stage_counts`     | read  | Active candidates by stage for open jobs you can see. Pass stage (for example Screening) to see that stage for every open job.                   |
| `analytics_stuck_candidates` | read  | Active candidates who waited N days or more in their stage, or passed the stage deadline.                                                        |

## ask

| Tool                             | Scope | What it does                                                                                                                                                                                                                                                                                                                                      |
| -------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ask_magnet_ask`                 | write | Asks the Ask Magnet assistant one question as you. It uses the same closed tool set and safety rules as the chat panel. It saves the messages, writes audit entries and may prepare a confirmation card. A card can only be confirmed by a person in the Magnet web app, never through MCP or an API key. Changes data: dry_run defaults to true. |
| `ask_magnet_conversation_delete` | write | Deletes one of your own conversations for good. Changes data: dry_run defaults to true.                                                                                                                                                                                                                                                           |
| `ask_magnet_conversation_get`    | read  | The messages of one of your own conversations. Other people's conversations look like they do not exist.                                                                                                                                                                                                                                          |
| `ask_magnet_conversations`       | read  | Your own conversations (titles and dates). Nobody can list anyone else's, not even a Magnet Admin.                                                                                                                                                                                                                                                |
