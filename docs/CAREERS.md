# Careers site (Phase 1 part C)

Public, no login, same app as the staff UI. Plan sections 7.2, 7.13 and 11. Code: `src/server/careers/*`, UI `src/components/careers/*` and `src/routes/careers*.tsx`.

## Addresses

| Address                                                                       | What                                                                                  |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `/careers`                                                                    | Home (Puck page: hero, values, perks, team stories, live job list)                    |
| `/careers/jobs`, `/careers/jobs/<title>-<job code>`                           | All jobs with filters; one job with JobPosting JSON-LD and the apply form             |
| `/careers/applied`                                                            | Confirmation page (noindex)                                                           |
| `/j/<job-slug>?src=<channel>&cmp=<campaign>`                                  | Tracked link: counts the click, redirects to the job page with `src`, `cmp`, `tl`     |
| `/feeds/jobs.json`, `/feeds/jobs.xml`, `/feeds/indeed.xml`                    | Generic JSON, generic XML, Indeed style XML (re-check Indeed's 2026 rules at go-live) |
| `/sitemap.xml`, `/robots.txt`                                                 | Careers pages and open jobs only; the staff app is disallowed                         |
| `POST /api/careers/apply`, `POST /api/careers/parse`, `GET /api/careers/jobs` | Public JSON/multipart doors used by the pages                                         |

A job is public when it is `open`, its description is approved, it is not a template, "show on careers site" is on and its apply-by date has not passed.
Anything that was public and no longer is answers **410 Gone** (page, redirect, apply) and leaves the feeds and the sitemap on the next request. A job that was never
public, or does not exist, answers 404 and reveals nothing. Editing the approved description of an open job puts it on hold until it is approved again.

## What the public can never see

`toPublicJob` (`careers/jobs.ts`) copies an explicit list of fields. Salary appears only when "show salary" is on and a number exists. Hiring team, rubric, requisition, budget, knock-out
answers (`knockoutExpected`) and other candidates are never copied. Knock-out questions are checked on the server after the application exists: the application is only flagged
(`knocked_out`, event `knockout_flagged`) for a person; the candidate is never told pass or fail and nothing is rejected.

## Apply flow

Form fields: name, email, phone with country code, resume (type judged from the bytes, 10 MB, `CAREERS_MAX_FILE_MB`), the job's screening questions, optional cover note and links,
three consent boxes (this job is required; future jobs and WhatsApp/SMS are optional and recorded only when ticked). The resume is read by `POST /api/careers/parse` (nothing is stored)
to pre-fill the form; the candidate can edit everything. Submit goes through `submitApplication` (`intake/ingest.ts`, `careers` extras), the pipeline creates the person and application,
then `careers/post-apply.ts` records attribution (channel, campaign, referrer, tracked link), the link's apply counter, extra consents, knock-out flags and sends the confirmation through the candidate
messaging abstraction (`messaging/candidate-message.ts`, console provider until the email and WhatsApp connectors exist).

Guards: honeypot field (silently accepted, nothing saved), IP limit (8 per 10 min, `CAREERS_APPLY_PER_IP`), e-mail limit (3 per 10 min), parse limits (12 per IP and 300 per hour), body size cap that
cannot be dodged by chunked uploads, one application per e-mail and job (409), optional captcha adapter (`CAREERS_CAPTCHA=on` plus a verifier registered with `setCaptchaVerifier`; none ships), virus scan
and prompt-injection scan in the pipeline. Errors are plain sentences tied to a field (`aria-describedby`, an error summary that takes focus).

Consent texts are versioned in `src/lib/careers.ts` and copied to `consent_texts`; `consents.text_version` points at the exact words. The retention sentence is: "We keep inactive candidate data for 5 years, then anonymise it. HR handles requests to see, correct or delete your data."

## Tracked links, sources and aliases

`/j/<slug>?src=linkedin&cmp=oct` finds or makes a `tracked_links` row (known source only, tidy campaign name, at most 200 links per job), counts the click (`job_traffic`), and redirects.
The job page counts a view per source. Staff: job page, tab "Sources and links" (views, clicks, applies per channel; link builder with copy button and QR code; the unique apply e-mail
`jobs+<job code>-<channel>@<domain>` per channel is stored in `job_email_aliases`; parsing inbound mail arrives with the mailbox connector).

## careers.example.com on the same container

Set `CAREERS_PUBLIC_URL=https://careers.example.com` (canonical links, feeds, sitemap, JSON-LD and QR/tracked links use it) and keep `APP_URL` as the staff URL.
Tech team: (1) DNS: a CNAME `careers` to the same load balancer or host as the staff URL; (2) certificate: add `careers.example.com` to the TLS certificate; (3) reverse proxy: route the host to
the same container and pass the original `Host` header (and `X-Forwarded-Host` if it rewrites it). When the `Host` starts with `CAREERS_HOST_PREFIX` (default `careers.`), `/` shows the careers home and every
staff path answers 404, so the staff app is not reachable on the careers address. No second deployment is needed.

## Performance and accessibility

Public pages use the system font (no third-party font request), plain CSS, one script bundle, server rendered. The editor (Puck, MIT) loads only inside the staff page. Measured with Lighthouse
Accessibility: skip link, landmarks, labelled fields, error summary with focus, visible focus, 44 px targets, AA contrast in light and dark, reduced motion respected.

## Environment variables

`CAREERS_PUBLIC_URL`, `CAREERS_HOST_PREFIX` (default `careers.`), `CAREERS_WORKSPACE` (workspace slug, default `internal`), `CAREERS_GRIEVANCE_EMAIL` (fallback when the setting is empty; **set a real address before go-live**),
`CAREERS_APPLY_EMAIL_DOMAIN`, `CAREERS_MAX_FILE_MB`, `CAREERS_APPLY_PER_IP`, `CAREERS_APPLY_PER_EMAIL`, `CAREERS_PARSE_PER_IP`, `CAREERS_PARSE_GLOBAL`, `CAREERS_CAPTCHA` (off), `CANDIDATE_MESSAGE_PROVIDER` (console). None is secret.
