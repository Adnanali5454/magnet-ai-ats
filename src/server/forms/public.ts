/**
 * Magnet Forms, public side (the /f/<slug> page and /api/forms/public/*). No login. This is an untrusted input surface:
 *  - the slug finds exactly one published form; a draft, an archived form or a missing one answers 404 and reveals nothing
 *  - a response is reached only with its secret token (stored as a hash), never by id
 *  - every answer is cleaned and checked again here with the same engine the page uses; nothing the browser computed is trusted
 *  - rate limits per network address and per response, a honeypot, an impossible-speed check and an optional captcha adapter
 *  - answers are stored encrypted and are data, never instructions (AI reads them only inside data blocks)
 */
import { createHash } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { AtsError, E } from "../ats/ctx";
import { blindIndex, decField, encField } from "../ats/pii";
import type { Db } from "../db/client";
import { uuidv7 } from "../db/id";
import { formFiles, formResponses, formVersions, formViews, forms } from "../db/schema";
import { hit } from "../careers/guards";
import { getVirusScanner } from "../intake/virus";
import { sniff } from "../intake/filetype";
import { getStorage, newStorageKey } from "../intake/storage";
import { computeSlots } from "../interviews/service";
import { fire } from "../ats/ctx";
import { emit } from "../webhooks/outbound";
import { log } from "../log";
import { allQuestions, cleanText, sanitiseAnswers } from "@/lib/forms/logic";
import { sanitiseCss } from "@/lib/forms/css";
import { isCampaign, isChannelKey } from "@/lib/careers";
import type { Answers, FormDefinition, FormSettings, Question } from "@/lib/forms/types";
import {
  TOKEN_SHAPE,
  formsLimits,
  linkedinEnabled,
  parseSettings,
  resumeToken,
  readDefinition,
  readVariantCookie,
  sha256,
  type FormRow,
  type VersionRow,
} from "./common";

export interface PublicCtx {
  ip: string | null;
  ua: string;
  /** the raw Cookie header, for the signed A/B variant cookie */
  cookie?: string | null;
}
/**
 * Per address limit. With no known address nothing is limited here: one shared "unknown" bucket would let a single caller lock every
 * visitor out. The per response, per email and per token limits still apply.
 */
export const ipAllows = (kind: string, c: PublicCtx, max: number, windowMs: number) =>
  c.ip ? hit(`forms:${kind}:ip:${c.ip}`, max, windowMs) : true;
const variantOf = (slug: string, c: PublicCtx) => readVariantCookie(slug, c.cookie);
export const ipHash = (c: PublicCtx) =>
  c.ip ? createHash("sha256").update(`ip:${c.ip}`).digest("hex").slice(0, 24) : null;
export const deviceOf = (ua: string): "mobile" | "tablet" | "desktop" =>
  /ipad|tablet|kindle/i.test(ua)
    ? "tablet"
    : /mobi|android|iphone|ipod/i.test(ua)
      ? "mobile"
      : "desktop";
export const isBot = (ua: string) =>
  /bot|crawl|spider|preview|slurp|facebookexternalhit|lighthouse|headless/i.test(ua);

const GONE = () => new AtsError(404, "not_found", "This form is not available.");
export const aadAnswers = (id: string) => `form_response:${id}:answers`;

export type FormState = "open" | "not_open" | "closed";
export async function completedCount(db: Db, formId: string): Promise<number> {
  const [r] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(formResponses)
    .where(and(eq(formResponses.formId, formId), eq(formResponses.status, "completed")));
  return r?.n ?? 0;
}
export async function stateOf(db: Db, f: FormRow, s: FormSettings): Promise<FormState> {
  if (f.status === "closed") return "closed";
  if (s.closeAt && Date.parse(s.closeAt) <= Date.now()) return "closed";
  if (s.opensAt && Date.parse(s.opensAt) > Date.now()) return "not_open";
  if (s.responseLimit && (await completedCount(db, f.id)) >= s.responseLimit) return "closed";
  return "open";
}

export async function findForm(db: Db, slug: string): Promise<FormRow> {
  if (!/^[a-z0-9][a-z0-9-]{2,60}$/.test(slug)) throw GONE();
  const [f] = await db.select().from(forms).where(eq(forms.slug, slug));
  if (!f || (f.status !== "published" && f.status !== "closed")) throw GONE();
  return f;
}
async function liveVersion(db: Db, formId: string, variant: string): Promise<VersionRow | null> {
  const [v] = await db
    .select()
    .from(formVersions)
    .where(
      and(
        eq(formVersions.formId, formId),
        eq(formVersions.variant, variant),
        eq(formVersions.status, "published"),
      ),
    );
  return v ?? null;
}
/** Which variant a new visitor gets. A wanted variant (cookie or link) is honoured when it is live. */
export async function pickVariant(
  db: Db,
  f: FormRow,
  s: FormSettings,
  wanted?: string | null,
  rnd = Math.random(),
): Promise<{ variant: "A" | "B"; version: VersionRow }> {
  const a = await liveVersion(db, f.id, "A");
  if (!a) throw GONE();
  if (s.ab.enabled) {
    const b = await liveVersion(db, f.id, "B");
    if (b) {
      if (wanted === "B") return { variant: "B", version: b };
      if (wanted === "A") return { variant: "A", version: a };
      return rnd * 100 < s.ab.weightB ? { variant: "B", version: b } : { variant: "A", version: a };
    }
  }
  return { variant: "A", version: a };
}

/** The definition a visitor may see: no knock-out rules, no internal field mapping, no interviewer ids. */
export function publicDefinition(def: FormDefinition): FormDefinition {
  const strip = (q: Question): Question => {
    const { knockout: _k, mapsTo: _m, ...rest } = q;
    void _k;
    void _m;
    return {
      ...rest,
      booking: q.booking ? { ...q.booking, interviewerIds: [] } : undefined,
      children: q.children?.map(strip),
    } as Question;
  };
  const css = sanitiseCss(def.theme.customCss);
  return {
    ...def,
    questions: def.questions.map(strip),
    theme: { ...def.theme, customCss: css.css || undefined },
  };
}

export interface PublicForm {
  slug: string;
  name: string;
  variant: "A" | "B";
  state: FormState;
  closedMessage: string;
  definition: FormDefinition | null;
  captcha: boolean;
  linkedinImport: boolean;
  minutes: number;
}

export async function loadPublicForm(
  db: Db,
  slug: string,
  wantedVariant?: string | null,
): Promise<PublicForm> {
  const f = await findForm(db, slug);
  const s = parseSettings(f.settings);
  const state = await stateOf(db, f, s);
  const { variant, version } = await pickVariant(db, f, s, wantedVariant);
  const def = readDefinition(version.definition);
  const base = {
    slug: f.slug,
    name: f.name,
    variant,
    state,
    closedMessage: s.closedMessage,
    captcha: s.captcha,
    linkedinImport: linkedinEnabled(),
  };
  if (state !== "open") return { ...base, definition: null, minutes: 0 };
  const pub = publicDefinition(def);
  const n = allQuestions(def).filter((q) => q.type !== "statement" && q.type !== "group").length;
  return {
    ...base,
    definition: pub,
    minutes: def.welcome.minutes ?? Math.max(1, Math.round(n / 4)),
  };
}

export async function recordView(
  db: Db,
  f: Pick<FormRow, "id" | "workspaceId">,
  variant: string,
  ua: string,
  ip: string | null = null,
) {
  if (isBot(ua)) return;
  // a page load is a cheap request: one address cannot inflate the counts without bound
  if (ip && !hit(`forms:view:ip:${ip}`, formsLimits().viewsPerIp, formsLimits().windowMs)) return;
  const day = new Date().toISOString().slice(0, 10);
  await db
    .insert(formViews)
    .values({
      workspaceId: f.workspaceId,
      formId: f.id,
      variant,
      day,
      device: deviceOf(ua),
      views: 1,
    })
    .onConflictDoUpdate({
      target: [formViews.formId, formViews.variant, formViews.day, formViews.device],
      set: { views: sql`${formViews.views} + 1` },
    });
}

// ---- hidden fields ----------------------------------------------------------------------------------------------------------------
export function cleanHidden(
  def: Pick<FormDefinition, "hiddenFields">,
  raw: unknown,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const k of def.hiddenFields) {
    const v = cleanText((raw as Record<string, unknown>)[k], 200);
    if (!v) continue;
    if (k === "source") {
      if (isChannelKey(v.toLowerCase())) out[k] = v.toLowerCase();
    } else if (k === "campaign") {
      if (isCampaign(v)) out[k] = v;
    } else if (k === "job") {
      if (/^[A-Za-z0-9._-]{1,40}$/.test(v)) out[k] = v;
    } else if (k === "referrer") {
      try {
        out[k] = new URL(v).hostname.slice(0, 120);
      } catch {
        out[k] = v.replace(/[^\w.:/-]/g, "").slice(0, 120);
      }
    } else out[k] = v;
  }
  return out;
}

// ---- helpers over answers --------------------------------------------------------------------------------------------------------
export function readAnswers(row: { id: string; answersEnc: string | null }): Answers {
  const t = decField(row.answersEnc, aadAnswers(row.id));
  if (!t) return {};
  try {
    return JSON.parse(t) as Answers;
  } catch {
    return {};
  }
}
/** The email a person gave, from a mapped or typed email question or a contact block. */
export function emailOf(def: FormDefinition, answers: Answers): string | null {
  for (const q of allQuestions(def)) {
    const v = answers[q.id];
    if (typeof v === "string" && (q.type === "email" || q.mapsTo === "email")) return v;
    if (
      q.type === "contact" &&
      v &&
      typeof v === "object" &&
      typeof (v as { email?: unknown }).email === "string"
    )
      return (v as { email: string }).email;
  }
  return null;
}
const findByToken = async (db: Db, formId: string, token: string) => {
  if (!TOKEN_SHAPE.test(token)) return null;
  const [r] = await db
    .select()
    .from(formResponses)
    .where(and(eq(formResponses.formId, formId), eq(formResponses.tokenHash, sha256(token))));
  return r ?? null;
};
const versionById = async (db: Db, id: string) => {
  const [v] = await db.select().from(formVersions).where(eq(formVersions.id, id));
  return v;
};
/** Questions the person got to see: what they already had, what the page says it showed, and everything they answered. Analytics only. */
function mergeVisited(
  def: FormDefinition,
  prev: unknown,
  add: string[],
  answered: string[],
): string[] {
  const ids = new Set(allQuestions(def).map((q) => q.id));
  const out: string[] = Array.isArray(prev) ? (prev as string[]).filter((x) => ids.has(x)) : [];
  for (const id of [...add, ...answered]) if (ids.has(id) && !out.includes(id)) out.push(id);
  return out.slice(0, 400);
}

// ---- save (partial response) ----------------------------------------------------------------------------------------------------
export const SaveInput = z.object({
  token: z.string().max(60).optional(),
  variant: z.enum(["A", "B"]).optional(),
  answers: z.record(z.string().max(40), z.unknown()).default({}),
  hidden: z.record(z.string().max(40), z.unknown()).optional(),
  current: z.string().max(40).optional(),
  visited: z.array(z.string().max(40)).max(400).optional(),
  locale: z.string().max(12).optional(),
  /** a hidden field real people leave empty */
  website: z.string().max(200).optional(),
});
export type SaveInput = z.infer<typeof SaveInput>;

export async function saveResponse(db: Db, slug: string, raw: unknown, ctx: PublicCtx) {
  const L = formsLimits();
  const input = SaveInput.safeParse(raw);
  if (!input.success) throw E.invalid("That could not be saved. Please reload the page.");
  const body = input.data;
  const f = await findForm(db, slug);
  const s = parseSettings(f.settings);
  if (body.website && cleanText(body.website, 200))
    return { ok: true, token: `${"x".repeat(32)}`, saved: false };
  if ((await stateOf(db, f, s)) !== "open") throw new AtsError(410, "closed", s.closedMessage);
  if (!ipAllows("save", ctx, L.savePerIp, L.windowMs))
    throw new AtsError(
      429,
      "rate_limited",
      "Too many saves from this connection. Please wait a few minutes.",
    );

  let row = body.token ? await findByToken(db, f.id, body.token) : null;
  if (body.token && !row)
    throw new AtsError(404, "not_found", "This link is not valid. Start the form again.");
  if (row?.status === "completed") return { ok: true, done: true, token: body.token };
  if (row?.status === "spam") return { ok: true, token: body.token, saved: false };

  let version: VersionRow;
  let created = false;
  if (row) version = await versionById(db, row.versionId);
  else {
    if (!ipAllows("start", ctx, L.startPerIp, L.windowMs))
      throw new AtsError(
        429,
        "rate_limited",
        "Too many forms started from this connection. Please wait a few minutes.",
      );
    const pick = await pickVariant(db, f, s, variantOf(f.slug, ctx));
    version = pick.version;
    created = true;
  }
  if (row && row.saveCount >= L.savePerResponse)
    throw new AtsError(
      429,
      "rate_limited",
      "This form has been saved too many times. Please submit it.",
    );
  const def = readDefinition(version.definition);
  const hidden = row
    ? ((row.hidden ?? {}) as Record<string, string>)
    : cleanHidden(def, body.hidden);
  const san = sanitiseAnswers(def, body.answers, hidden, false);
  const email = emailOf(def, san.answers);
  // what the browser says it showed (`visited`) is never trusted: the server records the current question and what was answered
  const visited = mergeVisited(
    def,
    row?.visited,
    body.current ? [body.current] : [],
    Object.keys(san.answers),
  );
  const answered = Object.keys(san.answers).length;
  const id = row?.id ?? uuidv7();
  const token = body.token ?? resumeToken(id);
  const patch = {
    answersEnc: encField(JSON.stringify(san.answers), aadAnswers(id)),
    currentQuestion:
      body.current && allQuestions(def).some((q) => q.id === body.current)
        ? body.current
        : (row?.currentQuestion ?? null),
    visited,
    answeredCount: answered,
    emailIdx: email ? blindIndex("email", email) : null,
    locale: body.locale ? cleanText(body.locale, 12) : (row?.locale ?? null),
    source: hidden.source ?? null,
    campaign: hidden.campaign ?? null,
    lastSavedAt: new Date(),
  };
  if (row) {
    await db
      .update(formResponses)
      .set({ ...patch, saveCount: sql`${formResponses.saveCount} + 1` })
      .where(eq(formResponses.id, row.id));
  } else {
    [row] = await db
      .insert(formResponses)
      .values({
        id,
        workspaceId: f.workspaceId,
        formId: f.id,
        versionId: version.id,
        variant: version.variant,
        status: "partial",
        tokenHash: sha256(token),
        hidden,
        device: deviceOf(ctx.ua),
        ipHash: ipHash(ctx),
        saveCount: 1,
        ...patch,
      })
      .returning();
  }
  if (created) {
    try {
      await emit(db, f.workspaceId, "form.response_started", {
        form_id: f.id,
        slug: f.slug,
        variant: version.variant,
        source: hidden.source ?? null,
        campaign: hidden.campaign ?? null,
      });
    } catch (e) {
      log.warn("form.response_started webhook failed", { error: String(e) });
    }
  }
  return {
    ok: true,
    token,
    saved: true,
    answered,
    reference: row.id.replace(/-/g, "").slice(-8).toUpperCase(),
  };
}

export async function resumeResponse(db: Db, slug: string, token: string, ctx: PublicCtx) {
  const f = await findForm(db, slug);
  const s = parseSettings(f.settings);
  if (
    !ipAllows("resume", ctx, 60, formsLimits().windowMs) ||
    !hit(`forms:resume:tok:${sha256(token)}`, 30, formsLimits().windowMs)
  )
    throw new AtsError(429, "rate_limited", "Too many tries. Please wait a few minutes.");
  const row = await findByToken(db, f.id, token);
  if (!row)
    throw new AtsError(404, "not_found", "This link is not valid. You can start the form again.");
  if (row.status === "completed") return { done: true as const };
  if ((await stateOf(db, f, s)) !== "open") throw new AtsError(410, "closed", s.closedMessage);
  const version = await versionById(db, row.versionId);
  const def = publicDefinition(readDefinition(version.definition));
  return {
    done: false as const,
    variant: row.variant,
    definition: def,
    answers: readAnswers(row),
    hidden: row.hidden,
    current: row.currentQuestion,
    visited: row.visited,
    locale: row.locale,
  };
}

// ---- files ------------------------------------------------------------------------------------------------------------------------
function sniffMedia(b: Uint8Array): { mime: string; ext: string; video: boolean } | null {
  const at = (o: number, s: string) => [...s].every((c, i) => b[o + i] === c.charCodeAt(0));
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3)
    return { mime: "video/webm", ext: "webm", video: true };
  if (at(0, "OggS")) return { mime: "audio/ogg", ext: "ogg", video: false };
  if (at(4, "ftyp")) return { mime: "video/mp4", ext: "mp4", video: true };
  if (at(0, "RIFF") && at(8, "WAVE")) return { mime: "audio/wav", ext: "wav", video: false };
  if (at(0, "ID3") || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0))
    return { mime: "audio/mpeg", ext: "mp3", video: false };
  return null;
}
const isPng = (b: Uint8Array) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
const FILE_OK = new Set(["pdf", "docx", "odt", "doc", "rtf", "txt", "image"]);

export async function uploadFile(
  db: Db,
  slug: string,
  input: { token: string; questionId: string; filename: string; bytes: Uint8Array },
  ctx: PublicCtx,
) {
  const L = formsLimits();
  const f = await findForm(db, slug);
  const s = parseSettings(f.settings);
  if ((await stateOf(db, f, s)) !== "open") throw new AtsError(410, "closed", s.closedMessage);
  if (!ipAllows("upload", ctx, L.uploadPerIp, L.windowMs))
    throw new AtsError(
      429,
      "rate_limited",
      "Too many uploads from this connection. Please wait a few minutes.",
    );
  const row = await findByToken(db, f.id, input.token);
  if (!row || row.status !== "partial")
    throw new AtsError(404, "not_found", "Start the form first, then add your file.");
  const version = await versionById(db, row.versionId);
  const def = readDefinition(version.definition);
  const q = allQuestions(def).find((x) => x.id === input.questionId);
  if (!q || !["file_upload", "video_answer", "audio_answer", "signature"].includes(q.type))
    throw E.invalid("This question does not take a file.");
  const bytes = input.bytes;
  if (!bytes.length) throw new AtsError(422, "invalid_request", "The file is empty.");
  const cap =
    q.type === "file_upload"
      ? Math.min(L.maxFileBytes, (q.maxMb ?? 10) * 1048576)
      : q.type === "signature"
        ? 300 * 1024
        : Math.min(L.maxMediaBytes, (q.maxMb ?? 50) * 1048576);
  if (bytes.length > cap)
    throw new AtsError(
      413,
      "too_large",
      `The file is larger than ${Math.max(1, Math.round(cap / 1048576))} MB. Try a smaller one.`,
    );
  const [{ n: total }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(formFiles)
    .where(eq(formFiles.responseId, row.id));
  if (total >= 20)
    throw new AtsError(429, "rate_limited", "This response already has the most files allowed.");
  let mime: string;
  let kind: "file" | "video" | "audio" | "signature";
  if (q.type === "file_upload") {
    const sn = sniff(bytes);
    if (!FILE_OK.has(sn.kind))
      throw new AtsError(
        422,
        "invalid_request",
        "This file type is not supported. Upload a PDF, Word document, picture or text file.",
      );
    if (
      q.accept?.length &&
      !q.accept.some(
        (a) =>
          a.toLowerCase().replace(/^\./, "") === sn.ext ||
          (sn.kind === "image" && ["jpg", "jpeg", "png", "image"].includes(a.toLowerCase())),
      )
    )
      throw new AtsError(422, "invalid_request", `Upload one of: ${q.accept.join(", ")}.`);
    mime = sn.mime;
    kind = "file";
  } else if (q.type === "signature") {
    if (!isPng(bytes))
      throw new AtsError(
        422,
        "invalid_request",
        "The signature could not be read. Please sign again.",
      );
    mime = "image/png";
    kind = "signature";
  } else {
    const m = sniffMedia(bytes);
    if (!m || (q.type === "video_answer" && !m.video && m.mime !== "audio/ogg"))
      throw new AtsError(
        422,
        "invalid_request",
        q.type === "video_answer"
          ? "This video format is not supported. Record again."
          : "This audio format is not supported. Record again.",
      );
    mime = m.mime;
    kind = q.type === "video_answer" ? "video" : "audio";
  }
  const verdict = await getVirusScanner().scan(bytes, input.filename);
  if (verdict.status === "infected")
    throw new AtsError(422, "invalid_request", "This file was blocked by the virus scanner.");
  // fail closed: a scanner that is configured but could not answer means the file is not kept
  if (verdict.status === "error")
    throw new AtsError(
      503,
      "scan_unavailable",
      "We could not check this file right now. Please try again in a few minutes.",
    );
  const storageKey = newStorageKey(f.workspaceId);
  await getStorage().put(storageKey, bytes, mime);
  const name = cleanText(input.filename, 120).replace(/[^\w.\- ()]/g, "_") || "file";
  const [file] = await db
    .insert(formFiles)
    .values({
      workspaceId: f.workspaceId,
      formId: f.id,
      responseId: row.id,
      questionId: q.id,
      name,
      mime,
      kind,
      sizeBytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      storageKey,
      // "skipped" (no scanner configured) is scanned again by the timer (forms.rescan_files)
      scan: verdict.status === "clean" ? "clean" : "skipped",
    })
    .returning();
  return { id: file.id, name: file.name, size: file.sizeBytes, mime: file.mime };
}

// ---- booking slots ---------------------------------------------------------------------------------------------------------------
export async function bookingSlots(db: Db, slug: string, questionId: string, ctx: PublicCtx) {
  const f = await findForm(db, slug);
  const s = parseSettings(f.settings);
  if ((await stateOf(db, f, s)) !== "open") throw new AtsError(410, "closed", s.closedMessage);
  if (!ipAllows("slots", ctx, formsLimits().slotsPerIp, formsLimits().windowMs))
    throw new AtsError(429, "rate_limited", "Too many tries. Please wait a few minutes.");
  const a = await liveVersion(db, f.id, "A");
  const b = s.ab.enabled ? await liveVersion(db, f.id, "B") : null;
  for (const v of [a, b]) {
    if (!v) continue;
    const q = allQuestions(readDefinition(v.definition)).find(
      (x) => x.id === questionId && x.type === "booking",
    );
    if (!q?.booking?.interviewerIds.length) continue;
    const r = await computeSlots(
      db,
      f.workspaceId,
      {
        duration_min: q.booking.durationMin,
        participants: q.booking.interviewerIds,
        to: new Date(Date.now() + q.booking.daysAhead * 86_400_000).toISOString(),
        limit: 200,
      },
      { failClosed: true },
    );
    // the person sees only when, never who is free
    return {
      slots: r.slots.map((x) => ({ starts_at: x.starts_at, ends_at: x.ends_at })),
      duration_min: q.booking.durationMin,
    };
  }
  throw E.notFound("No booking question here");
}

export { fire };
export { variantOf as variantFromCtx };
