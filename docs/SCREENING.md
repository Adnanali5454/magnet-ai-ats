# AI screening and shortlisting (Phase 2 part A)

Plan: sections 7.7, 9.2, 9.3, 9.6. Code: `src/server/screening/*`, shared maths `src/lib/screening.ts`, UI `src/components/screening/*` (job page tabs Shortlist and Screening, Candidate 360 AI panel), jobs `src/server/queue/jobs/screening.ts`, REST `rest/routes-screening.ts`, MCP `mcp/tools/screening.ts` (`docs/mcp-tools/screening.md`).

## Rules that are enforced in code and tests

- **AI never moves anyone.** No file in `src/server/screening` or the AI panel calls a stage move, reject, withdraw or reopen function, or updates `applications.stage_id` or `status` (a test greps for it and a flow test checks stages after a run). A failed must-have only sets the `knocked_out` flag.
- **Human approval.** A rubric is used only after a person approves a version. Scoring one application (`POST /applications/:id/ai/score`, MCP `applications_score`) with no approved rubric is refused with a plain 409; the job's skills are offered as a draft to review, never used silently. A version drafted by the `rubric_draft` task (or edited from one) can be approved only from the web session, never with an API key or MCP tool.
- **No tools, data blocks only.** The `score_match` prompt has no tools and returns JSON in a fixed schema; resume text and form answers only appear inside `dataBlock`s, after instruction-like text is cut (`intake/security.neutralise`).
- **Protected attributes are stripped first** (`redact.ts`): name, contact, links, photo mentions, gender cues (titles, pronouns, labelled fields), age and birth dates, marital status, religion, caste and community, nationality, family names, college names (setting `screening.strip_colleges`, on by default), education years, address. The ml `/redact` endpoint (Presidio in the container) runs first when a real engine answers; the rules always run. Lines are never deleted, so "resume line N" evidence stays valid.
- **Evidence is checked.** Every quote the model returns must be found in the redacted text (or a form answer); the server rewrites the source to `resume line N` or `form answer: ...`. A quote that is not there is dropped. A criterion without evidence is **unknown**: score `null`, low confidence, listed under "to verify", counted as 2 of 5 in the Match (never 0), with a range shown (all unknown at 0 to all at 5).
- **Match** = weighted sum of criterion scores, 0 to 100, with the breakdown; the same function runs in the browser (`computeMatch`, `rerank`).
- **Cache.** Key: sha256 of the redacted text plus rubric version, prompt version and model, per job. A re-run of unchanged input costs nothing; the gateway also has its own cache.
- Knock-out answers: a clear yes beats a later negation ("Yes, I am authorised and do not need sponsorship", "No problem, happy to relocate" pass); a negation makes it a no only when nothing affirms it; a conditional yes ("but I need sponsorship") is unclear. A question that asks "do you require" a visa or sponsorship reads No as the good answer, and Yes is left for a person.
- Stored in `application_scores`: score, criteria with evidence, summary, `details` (knock-outs, risks, questions, range, confidence, redaction counts), `model_version`, `prompt_version`, `rubric_version`, `resume_hash`, `cost_usd`, time.

## Rubric

`job_criteria` versions: criteria (key, label, weight 0 to 10, core or nice, keywords), knock-outs (location, notice period, work authorisation, minimum experience, specific skill; job form questions with an expected answer count too), red flags, evidence rules, plain-words source. Criteria that name age, gender, religion, caste, marital status, nationality, disability, appearance or college prestige are refused. A weights-only change recalculates all scores instantly from stored evidence (no model call); a criteria change marks scores out of date and re-scores on request, or automatically when the job's switch is on and the estimate fits the budget.

## Bulk scoring

`estimate` (applications, tokens, dollars, what is left of the monthly budget) then `start` with `confirm`. Over the budget the start is refused with a plain message unless `allow_partial` is set; a run that hits the cap stops as `budget_stopped` and keeps what it made. One queue job per application (`screening.score_application`, concurrency `MAGNET_SCREENING_CONCURRENCY`, default 8), live progress by SSE `GET /api/screening/runs/:id/events` (polling fallback in the UI). `MAGNET_SCREENING_INLINE=on` (or `MAGNET_INTAKE_INLINE=on`) runs jobs in the web process for single-process demos. Runs are idempotent: one running run per job (a second start gets a plain `run_in_progress` conflict, backed by a unique index), one `score_run_items` row per application so a queue job delivered twice is counted and charged once, and score writes take a per application lock so there is only ever one current score. Per job switch **Score all new applicants** (`jobs.auto_score_new`, off by default, queue job `screening.score_new`).

## Shortlist, explain, compare

The API returns every scored application with per-criterion scores; the browser re-ranks locally when a weight slider moves (1,000 rows in about 2 ms). Top N show reasons, borderline ones show why-not. Explain and compare read stored evidence, no AI call. Compare takes 2 to 4 candidates.

## Blind mode (`jobs.blind_mode`)

Hides name, headline, city, contact, original file names and the file itself, profile identity fields and college in the pipeline, candidate list and search, Candidate 360, shortlist and compare. The person shows as `Candidate 7QF2`. Name and city searches skip blinded people. A person un-blinds one application with a reason (`blind_reveals` plus an `application.unblinded` audit entry and webhook). Every output that returns a candidate name goes through one helper, `maskIdentityRows` in `screening/blind.ts` (search, rediscovery, similar candidates, pools, tasks, stuck candidates, Ask Magnet tools, duplicate lookup, interview lists, the interview panel kit and the walk-in drive board). Text that is stored for other people (task titles, SLA nudges, calendar subjects, intake notes) uses `storedAlias`. The profile inside Candidate 360 is built from an allowlist (skills, certifications, experience company, title and months, degree and field, total experience) and its text goes through the same redaction as scoring; summary, languages, links, location, pay and free text are dropped. The anonymised resume (`GET /applications/:id/anonymised-resume`) needs the screening view capability and an internal role: Interviewers (even on the panel) and Agency users are refused. A CI scan (`tests/screening/blind-surfaces.test.ts`) fails when a server file selects a candidate name without the helper unless it is on the allowlist with a reason.

## Learning (suggestions only)

Advance (forward stage move) and reject decisions are stored with the score at that moment (`screening_decisions`). With at least 10 decisions and 5 advances, Magnet may suggest a weight change ("You advanced 8 of 10 with strong portfolio despite low years of experience. Raise the portfolio weight?"). Accepting saves and approves a new version; dismissing keeps the rubric as is. A pending suggestion expires when the rubric moves on or when the decisions stop supporting it (it returns if they support it again). The older `POST /jobs/:id/criteria` endpoint follows the same rules: `approve` needs a web session and protected attributes are refused.

## Fairness monitor

`fairness.ts` measures outcomes, never inputs: pass rate (Match at or above `fairness.pass_match`, default 60, no failed must-have) and "advanced by a person", by college tier (from the parsed profile, tiers configurable in `screening.college_tiers`) and by consented self-declared fields (`demographic_declarations`, empty until a form collects them, never read by scoring: tested). Adverse impact ratio = group rate divided by the best group's rate, flagged under `fairness.threshold` (0.8); groups under `fairness.min_group` (10) are listed by name only: no head count, pass count or rate is returned, and they are never compared. Monthly queue job `screening.fairness_report` (1st, 06:00 IST) stores a report per job family and sends an ops alert plus the `fairness.alert` webhook on a gap. Approving a rubric runs a promotion check (worst ratio before and after). **Report only**: set `fairness.enforce` to `on` to refuse a version that widens a gap below the threshold.

## Fit predictions

Candidate 360 shows "Early signal": no prediction is made until there is enough hiring history (about 30 hires per job family, plan 9.3). The Match is evidence from the resume, not a prediction.

## Settings keys (table `settings`)

`screening.strip_colleges` (`off` keeps college names), `screening.college_tiers` (JSON `{tier1: [regex], tier2: [regex]}`), `fairness.threshold`, `fairness.min_group`, `fairness.pass_match`, `fairness.enforce` (`on`).

## Roles

Admin and Recruiter manage and run everything; Hiring Manager the same for their own jobs; Coordinator and Viewer read; Interviewer and Agency see nothing of scoring (403 on every route and tool, AI panel included).

## Eval and measurements

`npm run eval` (tests/ai-evals/screening.eval.ts): 200 invented labelled applications in 5 job families; shortlist found in top 30%, stability, injection shift, re-rank latency. `tests/screening/throughput.test.ts`: 1,000 applications with 8 workers. The recorded-output replay uses a recording made from the mock; record a real model with a key set and `EVAL_RECORD=1`.
