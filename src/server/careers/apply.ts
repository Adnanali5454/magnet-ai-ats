/**
 * Public "apply" and "parse my resume" for the careers site. No account, no cookie: the request is checked here and handed to
 * submitApplication (src/server/intake/ingest.ts), the same door every other channel uses.
 *
 * Checks, in this order: honeypot (silently accepted, nothing saved), captcha (adapter, off by default), IP limit, job is open,
 * fields, file type and size by content, consent, e-mail limit, one application per e-mail and job, then submit.
 * Errors are plain sentences with a `field` so the form can point at the exact input (accessible error messages).
 */
import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client";
import { applications, candidateIdentities } from "../db/schema";
import { blindIndex } from "../ats/pii";
import { sniff, RESUME_KINDS } from "../intake/filetype";
import { submitApplication } from "../intake/ingest";
import { extractProfile } from "../intake/pipeline";
import { assessDocument } from "../intake/security";
import { getIntakeMlClient } from "../ml/client";
import { getVirusScanner } from "../intake/virus";
import { latestRole } from "../intake/profile";
import { captchaOk, captchaRequired, careersLimits, hit } from "./guards";
import { lookupPublicJob } from "./jobs";
import { publicWorkspaceId } from "./site";
import { ensureConsentTexts } from "./consent";
import { CONSENT_PURPOSES, isCampaign, isChannelKey, stripControl } from "@/lib/careers";

export interface ApplyInput {
  slug: string;
  fullName: string;
  email: string;
  /** with country code, for example +919876543210 */
  phone: string;
  city?: string;
  linkedin?: string;
  coverNote?: string;
  links?: string[];
  answers?: { id: string; answer: string }[];
  consents: { processing?: boolean; talent_pool?: boolean; whatsapp?: boolean };
  attribution?: { src?: string; cmp?: string; tl?: string; ref?: string };
  resume?: { filename: string; bytes: Uint8Array } | null;
  /** hidden field that real people leave empty */
  website?: string;
  captchaToken?: string;
  ip?: string | null;
  idempotencyKey?: string;
  processNow?: boolean;
}
export type ApplyResult =
  | { ok: true; status: 201; reference: string; duplicate?: false }
  | { ok: false; status: 400 | 404 | 409 | 410 | 413 | 422 | 429; error: string; field?: string };

const clean = (s: unknown, max: number) =>
  typeof s === "string" ? stripControl(s).trim().slice(0, max) : "";
const EMAIL =
  /^[^\s@<>()[\]\\,;:"]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

export async function handleApply(db: Db, input: ApplyInput): Promise<ApplyResult> {
  const L = careersLimits();
  const fail = (
    status: 400 | 404 | 409 | 410 | 413 | 422 | 429,
    error: string,
    field?: string,
  ): ApplyResult => ({ ok: false, status, error, field });
  // honeypot: a robot fills every field. Say "received" and save nothing.
  if (clean(input.website, 200)) return { ok: true, status: 201, reference: fakeRef() };
  if (!(await captchaOk(input.captchaToken, input.ip ?? null)))
    return fail(400, "Please complete the check and send again.", "captcha");
  if (!hit(`apply:ip:${input.ip ?? "unknown"}`, L.applyPerIp, L.windowMs))
    return fail(
      429,
      "Too many applications from this connection. Please try again in a few minutes.",
    );
  const wsId = await publicWorkspaceId(db);
  if (!wsId) return fail(404, "This job is not available.");
  const found = await lookupPublicJob(db, wsId, input.slug);
  if (found.state === "gone")
    return fail(410, "This job is closed and no longer takes applications.");
  if (found.state !== "open") return fail(404, "This job is not available.");
  const job = found.job;

  const fullName = clean(input.fullName, 120);
  if (fullName.length < 2) return fail(422, "Enter your full name.", "fullName");
  const email = clean(input.email, 200).toLowerCase();
  if (!EMAIL.test(email))
    return fail(422, "Enter a valid email address, for example name@example.com.", "email");
  const phoneRaw = clean(input.phone, 30);
  const phone = phoneRaw.replace(/[\s()-]/g, "");
  if (!/^\+[1-9]\d{7,14}$/.test(phone))
    return fail(
      422,
      "Enter a phone number with the country code, for example +91 98765 43210.",
      "phone",
    );

  // screening questions: required ones answered, choices valid. Knock-out rules are checked later and never shown.
  const answers: { id: string; question: string; answer: string }[] = [];
  for (const q of job.questions) {
    const raw = clean(input.answers?.find((a) => a.id === q.id)?.answer, 2000);
    if (!raw) {
      if (q.required) return fail(422, `Answer this question: ${q.question}`, `q:${q.id}`);
      continue;
    }
    if (q.type === "yes_no" && !/^(yes|no)$/i.test(raw))
      return fail(422, "Choose Yes or No.", `q:${q.id}`);
    if (q.type === "choice" && !q.options.includes(raw))
      return fail(422, "Choose one of the options.", `q:${q.id}`);
    answers.push({ id: q.id, question: q.question, answer: raw });
  }

  if (!input.consents?.processing)
    return fail(
      422,
      "Please tick the box that lets us consider your application.",
      "consent_processing",
    );

  // resume: size and type are judged from the bytes, never from the name
  if (!input.resume || !input.resume.bytes.length)
    return fail(422, "Attach your resume (PDF or Word).", "resume");
  if (input.resume.bytes.length > L.maxFileBytes)
    return fail(
      413,
      `The file is larger than ${Math.round(L.maxFileBytes / 1048576)} MB. Try a smaller copy.`,
      "resume",
    );
  const sn = sniff(input.resume.bytes);
  if (!RESUME_KINDS.includes(sn.kind) || sn.kind === "eml" || sn.kind === "html")
    return fail(
      422,
      "This file type is not supported. Upload a PDF, Word document, picture or text file.",
      "resume",
    );

  if (!hit(`apply:email:${email}`, L.applyPerEmail, L.windowMs))
    return fail(
      429,
      "Too many attempts with this email address. Please try again in a few minutes.",
      "email",
    );

  // one application per email and job
  const [dupe] = await db
    .select({ id: applications.id })
    .from(applications)
    .innerJoin(candidateIdentities, eq(candidateIdentities.candidateId, applications.candidateId))
    .where(
      and(
        eq(applications.workspaceId, wsId),
        eq(applications.jobId, job.id),
        eq(candidateIdentities.kind, "email"),
        eq(candidateIdentities.valueIdx, blindIndex("email", email)),
      ),
    )
    .limit(1);
  if (dupe)
    return fail(
      409,
      "We already have an application for this job from this email address. You do not need to apply again.",
      "email",
    );

  await ensureConsentTexts(db, wsId);
  const ticked = CONSENT_PURPOSES.filter((c) => input.consents[c.purpose]);
  const cmp =
    input.attribution?.cmp && isCampaign(input.attribution.cmp) ? input.attribution.cmp : undefined;
  const src =
    input.attribution?.src && isChannelKey(input.attribution.src)
      ? input.attribution.src
      : undefined;
  const referrer = referrerHost(input.attribution?.ref);
  const links = (input.links ?? [])
    .map((l) => clean(l, 300))
    .filter((l) => /^https?:\/\//i.test(l))
    .slice(0, 5);
  const note = [clean(input.coverNote, 4000), links.length ? `Links: ${links.join(" ")}` : ""]
    .filter(Boolean)
    .join("\n\n");

  const res = await submitApplication({
    workspaceId: wsId,
    sourceKey: "careers_site",
    jobId: job.id,
    resume: { filename: clean(input.resume.filename, 200) || "resume", bytes: input.resume.bytes },
    fields: {
      fullName,
      email,
      phone,
      city: clean(input.city, 80) || undefined,
      linkedin: clean(input.linkedin, 300) || undefined,
    },
    coverNote: note || undefined,
    answers: answers.map((a) => ({ question: a.question, answer: a.answer })),
    consent: { given: true, channel: "careers_site", textVersion: CONSENT_PURPOSES[0].version },
    idempotencyKey: input.idempotencyKey ? `careers:${job.id}:${input.idempotencyKey}` : undefined,
    processNow: input.processNow,
    careers: {
      jobCode: job.code,
      attribution: {
        source: src,
        campaign: cmp,
        referrer,
        trackedLink:
          input.attribution?.tl && /^[a-z0-9]{8}$/.test(input.attribution.tl)
            ? input.attribution.tl
            : undefined,
      },
      answers,
      consents: ticked.map((c) => ({ purpose: c.purpose, version: c.version })),
      email,
      phone,
      name: fullName,
    },
  });
  if (!res.ok) return fail(422, res.error, res.error.includes("file") ? "resume" : undefined);
  return {
    ok: true,
    status: 201,
    reference: res.itemId.replace(/-/g, "").slice(-10).toUpperCase(),
  };
}

const fakeRef = () => Math.random().toString(36).slice(2, 12).toUpperCase();
function referrerHost(r?: string): string | undefined {
  if (!r) return undefined;
  try {
    const u = new URL(r);
    return /^https?:$/.test(u.protocol) ? u.hostname.slice(0, 120) : undefined;
  } catch {
    return undefined;
  }
}

// ---- resume preview -----------------------------------------------------------------------------------------------------------

export interface ParsePreview {
  fullName?: string;
  email?: string;
  phone?: string;
  city?: string;
  currentCompany?: string;
  currentTitle?: string;
  experienceYears?: number;
}
let hourStart = 0;
let hourCount = 0;

/**
 * Reads a resume and returns the few fields the form can pre-fill. Nothing is saved: the file is held in memory only for this call.
 * Resume text is untrusted: only the neutralised `modelText` ever reaches a model, and the candidate can edit every value.
 */
export async function parseResumePreview(
  db: Db,
  file: { filename: string; bytes: Uint8Array },
  ip: string | null,
): Promise<
  { ok: true; fields: ParsePreview } | { ok: false; status: 413 | 422 | 429 | 503; error: string }
> {
  const L = careersLimits();
  if (!hit(`parse:ip:${ip ?? "unknown"}`, L.parsePerIp, L.windowMs))
    return {
      ok: false,
      status: 429,
      error: "Too many tries. Please fill the form by hand or wait a few minutes.",
    };
  const now = Date.now();
  if (now - hourStart > 3_600_000) {
    hourStart = now;
    hourCount = 0;
  }
  if (++hourCount > L.parseGlobal)
    return {
      ok: false,
      status: 429,
      error: "Reading resumes is busy right now. Please fill the form by hand.",
    };
  if (!file.bytes.length || file.bytes.length > L.maxFileBytes)
    return {
      ok: false,
      status: 413,
      error: `Use a file under ${Math.round(L.maxFileBytes / 1048576)} MB.`,
    };
  const sn = sniff(file.bytes);
  if (!RESUME_KINDS.includes(sn.kind) || sn.kind === "eml" || sn.kind === "html")
    return {
      ok: false,
      status: 422,
      error: "This file type is not supported. Upload a PDF, Word document, picture or text file.",
    };
  const verdict = await getVirusScanner().scan(file.bytes, file.filename);
  if (verdict.status === "infected")
    return { ok: false, status: 422, error: "This file was blocked by the virus scanner." };
  const ml = await getIntakeMlClient();
  if (!ml)
    return {
      ok: false,
      status: 503,
      error: "Reading resumes is not available. Please fill the form by hand.",
    };
  try {
    const parsed = await ml.parse({
      filename: file.filename.slice(0, 200),
      contentType: sn.mime,
      dataBase64: Buffer.from(file.bytes).toString("base64"),
    });
    const text = parsed.text.trim();
    if (text.replace(/\s/g, "").length < 40) return { ok: true, fields: {} };
    const assessment = assessDocument({
      text,
      hidden: parsed.hidden,
      metadata: parsed.metadata,
      mlFlags: [],
      extra: [],
    });
    const wsId = (await publicWorkspaceId(db)) ?? "";
    const { profile } = await extractProfile(db, wsId, null, assessment.modelText);
    const role = latestRole(profile);
    const f: ParsePreview = {};
    if (profile.fullName) f.fullName = profile.fullName.slice(0, 120);
    if (profile.email) f.email = profile.email.slice(0, 200);
    if (profile.phone) f.phone = profile.phone;
    if (profile.location) f.city = profile.location.split(",")[0].trim().slice(0, 80);
    if (role.company) f.currentCompany = role.company.slice(0, 120);
    if (role.title) f.currentTitle = role.title.slice(0, 120);
    if (profile.totalExperienceMonths)
      f.experienceYears = Math.round((profile.totalExperienceMonths / 12) * 10) / 10;
    return { ok: true, fields: f };
  } catch {
    return {
      ok: false,
      status: 422,
      error: "We could not read this file. Please fill the form by hand.",
    };
  }
}
export { captchaRequired };
