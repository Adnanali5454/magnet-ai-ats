# Magnet Forms (Phase 5 part A)

A candidate-facing form studio in the style of Typeform. Plan section 7.4. Code: `src/lib/forms/*` (model, logic, themes, languages, templates, sharing; browser safe), `src/server/forms/*` (service, public side, wiring, analytics, AI, recovery), `src/components/forms/*` (runner and studio), REST `src/server/rest/routes-forms.ts`, MCP `src/server/mcp/tools/forms.ts`. Migrations `p5a_forms` (5 tables) and `p5f_review_fixes` (review fixes below). Not to be confused with the HRIS's internal HR forms.

## Where things are

| Address                                                               | What                                                                  |
| --------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `/forms`                                                              | Staff: list, new from template, "Describe a form" (AI)                |
| `/forms/<id>?tab=build\|design\|settings\|share\|responses\|insights` | The studio                                                            |
| `/f/<slug>?source=&campaign=&job=&referrer=&lang=&a.<question id>=`   | The public form (no login, `noindex`). `r=<secret>` resumes a partial |
| `/api/forms/public/<slug>/save\|submit\|upload\|slots\|resume`        | Public doors used by the page                                         |
| `/magnet-forms.js`                                                    | Embed script (standard, popup, slider, side tab, popover)             |
| `/api/v1/forms...`, `/mcp` tools `forms_*`                            | Public API and MCP, see `docs/mcp-tools/forms.md`                     |

## What a form is

One JSON definition per version (`FormDefinitionSchema`). A form has settings (not versioned), a draft and a live version per variant (A, and B during an A/B test). Publishing copies the draft to a new live version and opens a new draft; responses keep the version they were made on, so editing never breaks answers already given.

Question types: short text, long text, email, phone with country code, number, website, date, multiple choice, picture choice, dropdown, yes or no, legal consent, opinion scale, rating, NPS, ranking, matrix, file upload, video answer, audio answer (recorded in the browser, with a file picker when recording is not supported), statement, group, contact block, address, calendar booking, signature (drawn or typed, stored as a PNG) and a LinkedIn profile link step. Payment is not built (the plan says only if ever needed).

Layouts: one question at a time (Enter continues, letter keys pick choices, Y and N for yes or no, Ctrl Enter in long text, slide transitions that respect reduced motion) or all questions on one page. Welcome screen, several endings, progress bar.

## Logic

All of it runs in `src/lib/forms/logic.ts`, in the browser for speed and again on the server for every save and submit. The server never trusts what the browser computed.

- **Conditions:** is, is not, contains, starts with, more or less than, between, one of, empty, not empty, combined with all, any, not. They can look at any earlier answer, `hidden.<name>`, `var.<name>`, `score` and `knockouts`.
- **Show or hide** (`showIf`), **required rules** (`requiredIf`), **jumps** (first matching rule after a question; only forward or to an ending, so a walk always ends; checked when you save).
- **Hidden fields** from the URL: `source`, `campaign`, `job`, `referrer` and names you add. `source` must be a plain channel key, `campaign` a tidy name, `job` a job code; anything else is dropped.
- **Recall:** `{{name}}`, `{{q3}}`, `{{hidden.source}}`, `{{var.bonus}}`, `{{score}}`, with a fallback `{{name|there}}`. One pass only, so an answer containing `{{...}}` is never expanded. Output is plain text.
- **Scoring:** option scores, quiz points for correct answers, number weights (a weight only works on a number, rating or scale question; a weighted number question needs a highest allowed number, and one question never adds more than its stated maximum; numbers beyond 1,000,000,000 are refused and the stored score is clamped to fit its column); variables and calculator steps; **endings by score** (a condition such as `score >= 8`). Scores are visible in the page source: use Assessments for real tests.
- **Knock-outs only flag.** A question can have a knock-out rule. A failing answer sets the response's flags and, when an application exists, `knocked_out` plus a `knockout_flagged` event and the `form.knocked_out` webhook. Nothing is rejected, the candidate is never told pass or fail, and the publish check warns if an ending looks like a rejection.

## Design

Five themes with AA contrast, colours, system font stacks (no third-party request), radius, logo, background image or muted looping video, and **sandboxed custom CSS**: every selector is placed under `.mf-root`; `url()`, `@import`, `@font-face`, `expression`, `behavior`, fixed or sticky position, large `z-index` and `content` are removed and reported. The CSS is cleaned on save and again on every page render. Contrast warnings show next to the colour pickers. Multi-language: add languages, translate every text, built-in interface words for English and Hindi; the page picks the visitor's browser language or `?lang=`. Accessibility: labelled groups, error summary tied by `aria-describedby`, `role=alert` errors, focus moves to each question, 44 px targets, visible focus, progress bar with `role=progressbar`, typed alternative to the drawn signature, ranking with buttons, no motion for reduced-motion users.

## Sharing

Link, QR code (SVG), full page, standard embed, popup, slider, side tab and popover (`public/magnet-forms.js`: iframe only, never reads answers), WhatsApp, SMS and email share text, and pre-filled links (hidden fields and `a.<question id>=value`). The Share tab builds all of them with copy buttons. The embed needs the page to be framed, so do not add `X-Frame-Options: DENY` for `/f/*` at the proxy.

## Data and protection

- **Partial responses:** the page saves 600 ms after the last change and when the tab is hidden. The first save creates the response and returns a secret; only its hash is stored (the secret is derived from the response id and `SESSION_SECRET`, so the recovery message can rebuild the link). Answers are stored encrypted (`answers_enc`). Coming back on the same device or through `?r=` restores answers and position.
- **Spam and abuse:** honeypot field, per-address and per-email limits, per-response save cap, a speed check (finishing faster than `FORMS_MIN_MS_PER_ANSWER` per answer is kept as `spam`, never wired; a saved response is timed from its first save, a single POST by a signed cookie set when the page was opened, and a POST that never opened the page counts as too fast), an optional captcha through the same adapter as the careers site (`setCaptchaVerifier`, `CAREERS_CAPTCHA=on`, form setting "captcha"), bodies capped even with chunked uploads.
- **Duplicate prevention:** one finished response per email address per form (setting). A unique partial index on `(form_id, dedupe_key)` enforces it, and the finish step is one transaction (only the first writer moves a partial response to completed, the response limit is checked under a lock on the form). A second response for an email the form already has is never refused and never attached to the first person: it is saved with status `review`, not wired, audited as `forms.response_parked`, and a person decides in the Responses tab (filter "Needs a look"). This stops someone squatting on another person's email and also never locks the real person out. The public answer is the same thank-you either way, so the page does not reveal whether an email was used.
- **Network address:** the real client address is passed to every public step (page load, resume, save, submit, upload). When no address can be known, per-address limits are skipped rather than put in one shared bucket; per-response, per-token and per-email limits still apply.
- **A/B and analytics:** the variant is assigned by the server and kept in a signed cookie (`mfv_<slug>`); a link, query value, unsigned cookie or request body cannot choose a side. The browser's `visited` list is ignored (the server records the current question and the answered ones). Counted page views are limited per address (`FORMS_VIEWS_PER_IP`).
- **Limits and dates:** response limit, opens at, closes at, closed message; a closed form answers `410` with the message.
- **Uploads:** type judged from the bytes (documents and pictures; webm, ogg, mp4, wav, mp3 for recordings; PNG for signatures), size caps, virus scan (ClamAV when configured; if a configured scanner cannot answer, the upload is refused with 503 and nothing is kept; with no scanner the file is stored as `skipped` and the timer `forms.rescan_files` scans it again every 10 minutes, deleting an infected file and the candidate file made from it), stored through the intake storage, shown to staff only through five minute links, and checked at submit so an answer can only point at files uploaded in the same response and question.
- **Retention:** unfinished and spam responses are deleted after 90 days (daily job); a response that created a candidate follows the candidate's retention.
- **Audit:** create, save draft, publish, close, archive, A/B, recovery changes, response reads, file reads, exports, deletes and AI use are all written to the audit log.

## Wiring

On submit (`wire.ts`) the answers become a candidate through `submitApplication` (the same door as the careers site and every channel), with `processNow`. Settings choose **what is created**: nothing (answers stay on the form), a candidate, or a candidate and an application for the linked job (or the job named in the `job` URL value). A job from the URL value must pass the same test as the careers site (open, approved description, visible on the careers site, not a template, not expired); a linked job must be open and not a template, otherwise only the candidate is created and the note says so. A consent question for processing is required for any form that creates people; the exact words shown are saved in `consent_texts` per form version and question and linked from each `consents` row, together with talent pool and WhatsApp ticks. Source and campaign come from the hidden fields (an unknown source becomes "Magnet Form"), with the form's own campaign as a fallback. Other uploaded files are attached to the candidate. A booked time is checked against the interview slot engine again at submit and then created with `createInterview` (fixed time, the interviewers chosen on the question). Links to a talent pool and a drive are saved; the drive appears on the application timeline event `form_submitted`. Webhooks: `form.published`, `form.closed`, `form.archived`, `form.response_started`, `form.submitted`, `form.knocked_out`, `form.recovery_sent`, `form.ai_drafted` (these names are also the automation trigger names; the Workflow Automation page of Phase 6 reads the same catalogue).

## Drop-off recovery

People who typed an email and stopped get ONE message with a link to carry on, after the delay you choose (default 24 hours, never after 7 days). A person approves the exact words in Settings (web app only; changing the words removes the approval); nothing is sent for a form without that approval. It goes through the candidate messaging abstraction (email, plus WhatsApp only when the person ticked the WhatsApp consent on the form). The provider is the `console` one until the Phase 6 connectors exist, so by default nothing real is sent.

The address or number is typed by the visitor and is not proven, so recovery cannot be turned against a stranger: the visitor's name is never put in the message (the `{{name}}` word becomes "there"), one address or one phone number gets at most 2 recovery messages a day across all forms (`FORMS_RECOVERY_PER_CONTACT_DAY`), nobody is reminded for a form they already finished with that address, and WhatsApp goes only to a number whose owner ticked the WhatsApp consent on that form. There is no email verification step yet; see open items below.

## AI

All AI goes through the gateway (Mock AI when no key is set) with fixed JSON outputs and no tools. Candidate text is only ever inside data blocks (plan 9.6).

- **Describe the form you want** (`form_draft`): the output is converted into a real definition (new ids, trimmed text, a consent question, at least one ending), validated against the schema, and saved as a **draft marked "AI drafted"**. It cannot be published until a person clicks "I have reviewed it" in the web app (REST and MCP refuse that step). The review records a fingerprint of the draft it covered: saving the draft again clears the review, and publishing needs a review of the current content every time. A duplicate of an AI draft is still an AI draft; it keeps the review only while its content is the reviewed content.
- **Knock-out ideas from a job** (`form_knockouts`): suggestions from the job's rubric and screening questions with a ready-to-paste question; nothing is saved.
- **Summary of open answers** (`form_summary`): themes, counts, sentiment for one text question over up to 300 answers; audited; describes, never ranks people.

## Analytics

Views (bots excluded) per variant, day and device; starts; completions; completion rate; average time; per-question reached and stopped-here counts (a partial counts as stopped after 30 minutes without a save); devices; sources; knocked-out count; average score; A/B comparison with a two-proportion test that names a winner only after 30 starts each side and 95% confidence.

## Performance (measured 20 Oct 2026, production build, local server)

The public page is server rendered, uses system fonts, plain CSS, no third-party request, and ships no editor code.

## Open items

- Payment question: not built.
- The pre-joining template says it can hand off to the HRIS onboarding form; the bridge is Phase 4, so today it only records the template's `handoff` marker.
- LinkedIn step: asks for a profile link only. Importing data from a profile needs LinkedIn approval and is not built.
- Rate limits are per process (same as the careers site).
- Captcha has an adapter but no provider.
- Drag and drop reordering in the builder is buttons only (works with keyboard and screen readers).

## Review fixes (migration `p5f_review_fixes`)

Adds `forms.reviewed_hash`, `form_responses.dedupe_key` (with the unique partial index `form_responses_dedupe_uq`) and `form_responses.recovery_phone_idx`. Response status gains `review`. New environment variables (none secret): `FORMS_VIEWS_PER_IP` (default 120 counted views per 10 minutes) and `FORMS_RECOVERY_PER_CONTACT_DAY` (default 2). New job `forms.rescan_files`.

Open items: recovery to an unverified address is limited but not proven (a click-to-verify step would let a form message only verified contacts); a single POST from a browser that blocks cookies counts as too fast and is kept as `spam` for a person to release; the A/B cookie is first party, so an embed in a browser that blocks third party cookies gets a fresh random side on each load.
