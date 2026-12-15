# Intake (Phase 1 part B)

All roads end in one pipeline: **receive, store the original, scan for viruses, parse, protect, extract, enrich, dedupe, route, notify**.
Code: `src/server/intake/`, parsers: `ml/`, jobs: `src/server/queue/jobs/intake.ts`. Plan: sections 7.3 and 9.6.

## Flow of one file (`processItem`, `intake/pipeline.ts`)

1. The original is stored first (`storage.ts`: local disk, or S3 with SigV4) under a server generated key. It is never deleted, except an infected file.
2. Content type from the bytes (`filetype.ts`), never from the name. Executables and unknown binaries are refused with a plain message.
3. Virus scan through clamd (`virus.ts`, `CLAMAV_HOST`). Infected files are blocked and deleted. No scanner means "skipped", and the item says so.
4. Exact same file (sha256) already in Magnet: attached to that person without parsing.
5. Parse with magnet-ml (`/parse`): visible text, layout, hidden text findings, metadata. Without `MAGNET_ML_URL` the built-in reader (`ml/local.ts`) reads text, HTML, e-mail, RTF, ODT, DOCX and simple PDFs; scans, photos and legacy DOC wait for the container.
6. Protect (`security.ts`): hidden text, injection patterns, encoded payloads. `modelText` is the only text a model sees: no hidden text, instruction-like sentences cut out. Findings are stored in `injection_flags`.
7. Extract with the AI gateway task `parse_resume` (fixed zod schema, structured output only, no tools). Fallback: the rule extractor. Mock AI uses the same rules, so the flow works offline.
8. Enrich and normalise (`profile.ts`, `lib/skills-taxonomy.ts`): E.164 phones (+91 default), canonical skills, latest role, total experience.
9. Dedupe (`dedupe.ts`): same email, or same phone / LinkedIn with a matching name, attaches to the existing person. Other phone, LinkedIn and fuzzy name plus company matches open a review (`duplicate_reviews`).
10. Create the candidate, store the file and a profile version, add to the batch's job or pool, queue a task and webhook when flagged.
11. Status: `processed`, `needs_review` (low confidence, missing name or contact, flagged, OCR e-mail), `duplicate`, `failed` (plain reason, retryable), `blocked`.

## Limits (all configurable, see `.env.example`)

25 MB per file, 2,000 files per batch, 50 per request, ZIP 2,000 entries, 1 GB unpacked, ratio 100:1 (ZIP bomb), spreadsheet 5,000 rows and 10 MB. ZIP names are reduced to a base name; nested archives are not opened.

## For the careers site and other callers: `submitApplication`

`src/server/intake/ingest.ts`. Contract is documented in the file header: never throws for bad candidate input (returns `{ ok: false, error }`), stores the file first, queues the work (`processNow: true` waits), `fields` beat the parsed resume, `coverNote` and `answers` are scanned like the resume, consent is required, `idempotencyKey` makes retries safe, same email joins the existing person.

## Screens

Intake (`/intake`): Upload (drop files, folders or a ZIP; live board by server-sent events with polling fallback), Import, Review (inline edits, confidence per field), Duplicates (merge or keep separate), Flags, Quality. Candidate 360 shows the "Manipulation attempt" banner and merge history with Undo.

## Merge and undo

`intake/merge.ts`: applications, files, notes, tasks, tags, pools, contacts and history move to the survivor in one transaction; rows that would collide stay on the merged record. `candidate_merges.snapshot` lists every moved id, so Undo (7 days) is exact.

## Running it

- Single process demo: `MAGNET_INTAKE_INLINE=on npm run dev`. Normal: `npm run dev` plus `npm run worker`.
- Parser container: `docker build -t magnet-ml ml` (light, about 1.5 GB with LibreOffice) or `--build-arg HEAVY=1` for Docling and LLM Guard.
- Tests: `npm test`, `npm run test:security`, `npm run eval` (parsing accuracy, no database), `npm run eval:intake` (500 resumes and duplicate precision), Python: `cd ml && pip install -r requirements.txt -r requirements-dev.txt && pytest`.
