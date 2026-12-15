/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * The candidate side (no login; the link token is the only credential and it opens exactly one attempt of one test).
 * Every clock is the SERVER clock: the deadline of the test, the deadline of each timed section and the typing window are stored
 * and enforced here, whatever the browser says. Answers autosave one row per question (a stale write cannot overwrite a newer one),
 * so a closed tab or a lost connection resumes where the candidate left off.
 */
import { createHash, createHmac } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import {
  assessmentAttempts,
  assessmentInvites,
  assessments,
  attemptAnswers,
  attemptFiles,
  candidates,
  codeRuns,
  integrityEvents,
  integritySnapshots,
  questionVersions,
} from "../db/schema";
import { AtsError } from "../ats/ctx";
import { encField } from "../ats/pii";
import { emit } from "../webhooks/outbound";
import { typingMetrics, type QuestionType } from "@/lib/assessments";
import { renderPlan, resolvePlan, type PlanSection } from "./builder";
import { hashToken } from "./invites";
import { finalizeAttempt } from "./grading";

const GRACE_MS = 4000;
const SNAPSHOT_DAYS = 30;
const MAX_EVENTS = 3000;
const MAX_ANSWER_BYTES = 2_500_000;

export class TestError extends AtsError {}
const err = (status: number, code: string, message: string) => new TestError(status, code, message);

function secret(label: string) {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32) throw new Error("SESSION_SECRET must be set");
  return createHmac("sha256", s).update(`magnet:${label}`).digest();
}
const keyedHash = (label: string, v: string) =>
  createHmac("sha256", secret(label)).update(v).digest("hex");

export interface Opened {
  invite: typeof assessmentInvites.$inferSelect;
  assessment: typeof assessments.$inferSelect;
  attempt: typeof assessmentAttempts.$inferSelect | null;
}

/** Finds the invite for a token. Wrong, revoked and expired tokens all look the same to the caller (404 / 410). */
export async function openToken(db: Db, token: string, now = new Date()): Promise<Opened> {
  if (!/^[A-Za-z0-9_-]{30,64}$/.test(token)) throw err(404, "not_found", "This link is not valid");
  const [invite] = await db
    .select()
    .from(assessmentInvites)
    .where(eq(assessmentInvites.tokenHash, hashToken(token)));
  if (!invite || invite.status === "revoked") throw err(404, "not_found", "This link is not valid");
  const [assessment] = await db
    .select()
    .from(assessments)
    .where(eq(assessments.id, invite.assessmentId));
  if (!assessment || assessment.status === "archived")
    throw err(404, "not_found", "This test is no longer available");
  const [attempt] = await db
    .select()
    .from(assessmentAttempts)
    .where(eq(assessmentAttempts.inviteId, invite.id));
  if (!attempt && invite.expiresAt <= now)
    throw err(410, "expired", "This link has expired. Ask the recruiter for a new one.");
  return { invite, assessment, attempt: attempt ?? null };
}

const mult = (a: { extraTimePct: number }) => 1 + Math.max(0, a.extraTimePct) / 100;

function sectionLimitMs(p: PlanSection, extraPct: number) {
  return p.timeLimitMin ? Math.round(p.timeLimitMin * 60_000 * (1 + extraPct / 100)) : null;
}
const isSequential = (plan: PlanSection[]) => plan.some((s) => s.timeLimitMin);

/** The per test start limit (campus drives share one address) and the test id it applies to. */
export async function startLimitFor(db: Db, token: string) {
  const o = await openToken(db, token);
  return { assessmentId: o.assessment.id, perHour: o.assessment.startsPerIpPerHour ?? null };
}

/** The info page before starting. */
export async function describeInvite(db: Db, token: string) {
  const o = await openToken(db, token);
  const [c] = await db
    .select({ name: candidates.fullName })
    .from(candidates)
    .where(eq(candidates.id, o.invite.candidateId));
  const a = o.assessment;
  const sections = a.sections as any[];
  return {
    assessment: {
      name: a.name,
      description: a.description,
      mode: a.mode,
      time_limit_min: a.timeLimitMin ? Math.round(a.timeLimitMin * mult(o.invite)) : null,
      sections: sections.map((s) => ({
        title: s.title,
        time_limit_min: s.time_limit_min ? Math.round(s.time_limit_min * mult(o.invite)) : null,
      })),
      integrity_enabled: a.integrityEnabled,
      webcam_enabled: a.webcamEnabled,
    },
    candidate_first_name: (c?.name ?? "").split(/\s+/)[0] || null,
    extra_time_pct: o.invite.extraTimePct,
    expires_at: o.invite.expiresAt.toISOString(),
    status: o.attempt ? o.attempt.status : "not_started",
    server_now: new Date().toISOString(),
  };
}

export interface StartInput {
  consent?: { integrity?: boolean; webcam?: boolean };
  device?: string;
}

/** Starts the attempt (once). Calling again resumes it. */
export async function startAttempt(
  db: Db,
  token: string,
  input: StartInput,
  ip: string | null,
  now = new Date(),
) {
  const o = await openToken(db, token, now);
  if (o.attempt) return getState(db, token, now);
  const a = o.assessment;
  if (a.status !== "published") throw err(409, "not_open", "This test is not open yet");
  if (a.integrityEnabled && !input.consent?.integrity)
    throw err(
      400,
      "consent_needed",
      "Please read and accept the notice about how this test is monitored to continue",
    );
  const webcam = !!(a.webcamEnabled && input.consent?.webcam);
  const attemptSeed = `${o.invite.id}`;
  const plan = await resolvePlan(db, a, attemptSeed);
  if (!plan.some((s) => s.items.length)) throw err(409, "empty", "This test has no questions yet");
  let deadline: Date;
  if (a.mode === "take_home") deadline = o.invite.expiresAt;
  else if (a.timeLimitMin)
    deadline = new Date(now.getTime() + Math.round(a.timeLimitMin * 60_000 * mult(o.invite)));
  else {
    const sum = plan.reduce((n, s) => n + (s.timeLimitMin ?? 0), 0);
    deadline = new Date(now.getTime() + Math.round((sum || 24 * 60) * 60_000 * mult(o.invite)));
  }
  const [row] = await db
    .insert(assessmentAttempts)
    .values({
      workspaceId: a.workspaceId,
      inviteId: o.invite.id,
      assessmentId: a.id,
      applicationId: o.invite.applicationId,
      plan: plan as any,
      startedAt: now,
      deadlineAt: deadline,
      currentSection: 0,
      sectionStartedAt: now,
      consent: a.integrityEnabled
        ? { integrity: true, webcam, at: now.toISOString(), notice: "integrity-2026-10-v1" }
        : {},
      deviceHash: input.device ? keyedHash("assessment_device", input.device.slice(0, 500)) : null,
      ipHash: ip ? keyedHash("assessment_ip", ip.split(".").slice(0, 3).join(".")) : null,
      lastSeenAt: now,
    })
    .onConflictDoNothing()
    .returning();
  if (!row) return getState(db, token, now);
  const versions = await db
    .select({
      id: questionVersions.questionId,
      version: questionVersions.version,
      type: questionVersions.type,
    })
    .from(questionVersions)
    .where(
      inArray(
        questionVersions.questionId,
        plan.flatMap((s) => s.items.map((i) => i.questionId)),
      ),
    );
  void versions;
  const rows = plan.flatMap((s) =>
    s.items.map((i) => ({
      attemptId: row.id,
      questionId: i.questionId,
      questionVersion: i.version,
      maxPoints: String(i.points),
    })),
  );
  if (rows.length) await db.insert(attemptAnswers).values(rows).onConflictDoNothing();
  await db
    .update(assessmentInvites)
    .set({ status: "started" })
    .where(eq(assessmentInvites.id, o.invite.id));
  void emit(db, a.workspaceId, "assessment.started", {
    assessment_id: a.id,
    application_id: o.invite.applicationId,
    attempt_id: row.id,
  }).catch(() => undefined);
  return getState(db, token, now);
}

/** Moves to the next timed section when the current one has run out. Returns the (possibly updated) attempt. */
async function settle(db: Db, o: Opened, now: Date) {
  let at = o.attempt!;
  if (at.status !== "in_progress") return at;
  const plan = at.plan as PlanSection[];
  if (now.getTime() > at.deadlineAt.getTime() + GRACE_MS) {
    await finalizeAttempt(db, at.id, "time_up");
    return (await db.select().from(assessmentAttempts).where(eq(assessmentAttempts.id, at.id)))[0];
  }
  if (isSequential(plan)) {
    let idx = at.currentSection;
    let started = at.sectionStartedAt ?? at.startedAt;
    let changed = false;
    for (;;) {
      const lim = plan[idx] ? sectionLimitMs(plan[idx], o.invite.extraTimePct) : null;
      if (lim && now.getTime() > started.getTime() + lim + GRACE_MS && idx < plan.length - 1) {
        idx++;
        started = new Date(started.getTime() + lim);
        changed = true;
      } else break;
    }
    if (changed) {
      await db
        .update(assessmentAttempts)
        .set({ currentSection: idx, sectionStartedAt: started })
        .where(eq(assessmentAttempts.id, at.id));
      at = { ...at, currentSection: idx, sectionStartedAt: started };
    }
  }
  return at;
}

function sectionDeadline(
  at: typeof assessmentAttempts.$inferSelect,
  plan: PlanSection[],
  extraPct: number,
): Date | null {
  const lim = plan[at.currentSection] ? sectionLimitMs(plan[at.currentSection], extraPct) : null;
  if (!lim || !isSequential(plan)) return null;
  const d = new Date((at.sectionStartedAt ?? at.startedAt).getTime() + lim);
  return d.getTime() > at.deadlineAt.getTime() ? at.deadlineAt : d;
}

export const SUBMITTED_VIEW_GRACE_MS = 15 * 60_000;

/** Everything the page needs: the clocks, the visible questions (never keys) and the saved answers. */
export async function getState(db: Db, token: string, now = new Date()) {
  const o = await openToken(db, token, now);
  if (!o.attempt) throw err(409, "not_started", "This test has not been started");
  const at = await settle(db, o, now);
  const plan = at.plan as PlanSection[];
  const rendered = await renderPlan(db, plan);
  const seq = isSequential(plan);
  const answers = await db.select().from(attemptAnswers).where(eq(attemptAnswers.attemptId, at.id));
  const byQ = new Map(answers.map((r) => [r.questionId, r]));
  const lastRuns = await db
    .select()
    .from(codeRuns)
    .where(eq(codeRuns.attemptId, at.id))
    .orderBy(sql`created_at desc`)
    .limit(60);
  const submitted = at.status !== "in_progress";
  // After a short grace (to show the "submitted" screen and let a retry land) the link no longer returns the questions.
  const expired =
    submitted &&
    !!at.submittedAt &&
    now.getTime() - at.submittedAt.getTime() > SUBMITTED_VIEW_GRACE_MS;
  const sd = submitted ? null : sectionDeadline(at, plan, o.invite.extraTimePct);
  return {
    server_now: now.toISOString(),
    status: at.status,
    mode: o.assessment.mode,
    deadline_at: at.deadlineAt.toISOString(),
    section_deadline_at: sd?.toISOString() ?? null,
    current_section: at.currentSection,
    questions_hidden: expired || undefined,
    sequential: seq,
    integrity: o.assessment.integrityEnabled
      ? { enabled: true, webcam: !!(at.consent as any)?.webcam }
      : { enabled: false, webcam: false },
    assessment: { name: o.assessment.name },
    sections: rendered.map((s, i) => ({
      ...s,
      locked: submitted || (seq && i !== at.currentSection),
      questions:
        expired || (seq && i !== at.currentSection && !submitted)
          ? []
          : s.questions.map((q) => {
              const a = byQ.get(q.id);
              const runs = lastRuns.filter((r) => r.questionId === q.id).slice(0, 1);
              return {
                ...q,
                answer: a?.answer ?? {},
                seq: a?.clientSeq ?? 0,
                typing_started_at: (a?.answer as any)?.started_at ?? null,
                last_run: runs[0]
                  ? {
                      passed: runs[0].passed,
                      total: runs[0].total,
                      status: runs[0].status,
                      visible: runs[0].visible,
                    }
                  : null,
              };
            }),
    })),
  };
}

function checkOpenForWrite(
  o: Opened,
  at: typeof assessmentAttempts.$inferSelect,
  questionId: string | null,
  now: Date,
) {
  if (at.status !== "in_progress") throw err(409, "submitted", "This test is already submitted");
  if (now.getTime() > at.deadlineAt.getTime() + GRACE_MS) throw err(409, "time_up", "Time is up");
  const plan = at.plan as PlanSection[];
  if (questionId) {
    const si = plan.findIndex((s) => s.items.some((i) => i.questionId === questionId));
    if (si < 0) throw err(404, "not_found", "That question is not part of your test");
    if (isSequential(plan)) {
      if (si !== at.currentSection) throw err(409, "section_closed", "That section is closed");
      const lim = sectionLimitMs(plan[si], o.invite.extraTimePct);
      if (lim && now.getTime() > (at.sectionStartedAt ?? at.startedAt).getTime() + lim + GRACE_MS)
        throw err(409, "section_time_up", "Time for this section is over");
    }
  }
}

/** Validates and shapes an answer for its type. Unknown fields are dropped; text is stored as plain text (never rendered as HTML). */
function cleanAnswer(
  type: QuestionType,
  content: any,
  raw: any,
  prev: any,
  now: Date,
): Record<string, unknown> {
  const o = raw && typeof raw === "object" ? raw : {};
  if (JSON.stringify(o).length > MAX_ANSWER_BYTES)
    throw err(413, "too_large", "That answer is too large");
  const text = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
  switch (type) {
    case "mcq_single":
    case "situational":
    case "mcq_multiple": {
      const ids = new Set((content.options as { id: string }[]).map((x) => x.id));
      let sel = (Array.isArray(o.selected) ? o.selected : []).filter(
        (x: unknown) => typeof x === "string" && ids.has(x),
      );
      sel = [...new Set<string>(sel)];
      if (type !== "mcq_multiple") sel = sel.slice(0, 1);
      return { selected: sel };
    }
    case "short_answer":
      return { text: text(o.text, content.max_chars ?? 500) };
    case "long_answer":
    case "case_study":
    case "take_home": {
      const t = text(o.text, Math.min(30_000, (content.max_words ?? 600) * 12));
      return {
        text: t,
        ...(type === "take_home"
          ? {
              url: /^https:\/\//i.test(text(o.url, 500)) ? text(o.url, 500) : "",
              ...(prev?.files ? { files: prev.files } : {}),
            }
          : {}),
        ...(prev?.pasted ? { pasted: prev.pasted } : {}),
      };
    }
    case "typing": {
      const typed = text(o.typed, (content.passage as string).length + 200);
      const started = prev?.started_at ?? (typed ? now.toISOString() : null);
      if (
        started &&
        now.getTime() - new Date(started).getTime() > (content.seconds ?? 60) * 1000 + GRACE_MS
      )
        return { ...prev, typed: prev?.typed ?? typed, started_at: started, finished: true };
      // server side timing of each save, so a single big PUT of the whole passage cannot pass as fast typing
      const added = Math.max(0, typed.length - ((prev?.typed as string | undefined)?.length ?? 0));
      return {
        typed,
        started_at: started,
        last_at: now.toISOString(),
        saves: ((prev?.saves as number | undefined) ?? 0) + 1,
        max_chunk: Math.max((prev?.max_chunk as number | undefined) ?? 0, added),
      };
    }
    case "coding": {
      const lang = text(o.language, 20);
      if (lang && !content.languages.includes(lang))
        throw err(400, "bad_language", "That language is not allowed for this question");
      return { language: lang || content.languages[0], source: text(o.source, 64_000) };
    }
    case "whiteboard": {
      const scene = o.scene && typeof o.scene === "object" ? o.scene : null;
      const png =
        typeof o.png === "string" &&
        o.png.startsWith("data:image/png;base64,") &&
        o.png.length < 1_200_000
          ? o.png
          : (prev?.png ?? null);
      return { scene, png };
    }
    case "figma_link": {
      const u = text(o.url, 500);
      let ok = "";
      try {
        const p = new URL(u);
        if (p.protocol === "https:" && /(^|\.)figma\.com$/i.test(p.hostname)) ok = p.toString();
      } catch {
        ok = "";
      }
      return { url: ok, note: text(o.note, 1000) };
    }
    case "file_upload":
    case "video_answer":
    case "audio_answer":
      return { ...(prev ?? {}), note: text(o.note, 500) };
    default:
      return {};
  }
}

export interface SaveInput {
  answer: unknown;
  seq?: number;
  time_spent_ms?: number;
  opened?: boolean;
}

/** Autosave. Out-of-order writes (a smaller seq) are ignored, so a slow request can never overwrite a newer answer. */
export async function saveAnswer(
  db: Db,
  token: string,
  questionId: string,
  input: SaveInput,
  now = new Date(),
) {
  const o = await openToken(db, token, now);
  if (!o.attempt) throw err(409, "not_started", "This test has not been started");
  const at = await settle(db, o, now);
  checkOpenForWrite(o, at, questionId, now);
  const [row] = await db
    .select()
    .from(attemptAnswers)
    .where(and(eq(attemptAnswers.attemptId, at.id), eq(attemptAnswers.questionId, questionId)));
  if (!row) throw err(404, "not_found", "That question is not part of your test");
  const [v] = await db
    .select()
    .from(questionVersions)
    .where(
      and(
        eq(questionVersions.questionId, questionId),
        eq(questionVersions.version, row.questionVersion),
      ),
    );
  const seq = Math.max(0, Math.floor(input.seq ?? row.clientSeq + 1));
  if (seq < row.clientSeq)
    return { saved: false, stale: true, seq: row.clientSeq, server_now: now.toISOString() };
  const type = v.type as QuestionType;
  const answer = cleanAnswer(type, v.content, input.answer, row.answer, now);
  const delta = Math.min(Math.max(0, Math.floor(input.time_spent_ms ?? 0)), 600_000);
  const filled = type.startsWith("mcq")
    ? ((answer as any).selected?.length ?? 0) > 0
    : Object.values(answer).some((x) => (typeof x === "string" ? x.length > 0 : x != null));
  const res = await db
    .update(attemptAnswers)
    .set({
      answer,
      clientSeq: seq,
      firstSeenAt: row.firstSeenAt ?? now,
      timeSpentMs: sql`least(${attemptAnswers.timeSpentMs} + ${delta}, 7200000)`,
      answeredAt: filled ? now : null,
    })
    .where(and(eq(attemptAnswers.id, row.id), sql`${attemptAnswers.clientSeq} <= ${seq}`))
    .returning({ seq: attemptAnswers.clientSeq });
  await db
    .update(assessmentAttempts)
    .set({ lastSeenAt: now })
    .where(eq(assessmentAttempts.id, at.id));
  return {
    saved: res.length > 0,
    stale: res.length === 0,
    seq,
    server_now: now.toISOString(),
    finished: (answer as any).finished === true,
  };
}

/** Shared by saves, uploads and code runs: the attempt must be open and the question must be in the open section. */
export async function openForWrite(db: Db, token: string, questionId: string, now = new Date()) {
  const o = await openToken(db, token, now);
  if (!o.attempt) throw err(409, "not_started", "This test has not been started");
  const at = await settle(db, o, now);
  checkOpenForWrite(o, at, questionId, now);
  const [row] = await db
    .select()
    .from(attemptAnswers)
    .where(and(eq(attemptAnswers.attemptId, at.id), eq(attemptAnswers.questionId, questionId)));
  if (!row) throw err(404, "not_found", "That question is not part of your test");
  const [v] = await db
    .select()
    .from(questionVersions)
    .where(
      and(
        eq(questionVersions.questionId, questionId),
        eq(questionVersions.version, row.questionVersion),
      ),
    );
  return { o, at, row, v };
}

export async function nextSection(db: Db, token: string, now = new Date()) {
  const o = await openToken(db, token, now);
  if (!o.attempt) throw err(409, "not_started", "This test has not been started");
  const at = await settle(db, o, now);
  checkOpenForWrite(o, at, null, now);
  const plan = at.plan as PlanSection[];
  if (at.currentSection >= plan.length - 1)
    throw err(409, "last_section", "This is the last section. Submit when you are ready.");
  await db
    .update(assessmentAttempts)
    .set({ currentSection: at.currentSection + 1, sectionStartedAt: now })
    .where(eq(assessmentAttempts.id, at.id));
  return getState(db, token, now);
}

export async function submitAttempt(db: Db, token: string, now = new Date()) {
  const o = await openToken(db, token, now);
  if (!o.attempt) throw err(409, "not_started", "This test has not been started");
  if (o.attempt.status !== "in_progress") return { status: o.attempt.status, already: true };
  await finalizeAttempt(db, o.attempt.id, "candidate", now);
  return { status: "submitted", already: false };
}

export interface EventIn {
  type: string;
  at?: string;
  question_id?: string;
  data?: Record<string, unknown>;
}
const EVENT_TYPES = new Set([
  "blur",
  "focus",
  "hidden",
  "visible",
  "paste",
  "copy",
  "cut",
  "fullscreen_exit",
  "offline",
  "online",
  "resize",
  "context_menu",
]);

/** Integrity events are only kept when the test has monitoring on and the candidate accepted the notice. */
export async function recordEvents(
  db: Db,
  token: string,
  events: EventIn[],
  ip: string | null,
  now = new Date(),
) {
  const o = await openToken(db, token, now);
  const at = o.attempt;
  if (!at || at.status !== "in_progress") return { stored: 0 };
  if (!o.assessment.integrityEnabled || !(at.consent as any)?.integrity) return { stored: 0 };
  const [{ n }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(integrityEvents)
    .where(eq(integrityEvents.attemptId, at.id));
  const room = Math.max(0, MAX_EVENTS - n);
  const rows = events
    .slice(0, Math.min(100, room))
    .filter((e) => EVENT_TYPES.has(e.type))
    .map((e) => ({
      attemptId: at.id,
      type: e.type,
      questionId:
        typeof e.question_id === "string" && /^[0-9a-f-]{36}$/i.test(e.question_id)
          ? e.question_id
          : null,
      occurredAt:
        e.at && Math.abs(new Date(e.at).getTime() - now.getTime()) < 3_600_000
          ? new Date(e.at)
          : now,
      // numbers only: lengths and durations. The pasted or copied text itself is never stored.
      data: Object.fromEntries(
        Object.entries(e.data ?? {})
          .filter(([, v]) => typeof v === "number" && Number.isFinite(v))
          .slice(0, 6),
      ),
    }));
  if (
    ip &&
    at.ipHash &&
    keyedHash("assessment_ip", ip.split(".").slice(0, 3).join(".")) !== at.ipHash
  )
    rows.push({ attemptId: at.id, type: "ip_change", questionId: null, occurredAt: now, data: {} });
  if (rows.length) await db.insert(integrityEvents).values(rows as any);
  return { stored: rows.length };
}

export async function recordSnapshot(
  db: Db,
  token: string,
  s: { image?: string; face_present?: boolean | null; faces?: number },
  now = new Date(),
) {
  const o = await openToken(db, token, now);
  const at = o.attempt;
  if (!at || at.status !== "in_progress") return { stored: false };
  if (!o.assessment.integrityEnabled || !o.assessment.webcamEnabled || !(at.consent as any)?.webcam)
    return { stored: false };
  const [{ n }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(integritySnapshots)
    .where(eq(integritySnapshots.attemptId, at.id));
  if (n >= 60) return { stored: false };
  let image: string | null = null;
  if (
    typeof s.image === "string" &&
    /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(s.image) &&
    s.image.length < 90_000
  )
    image = s.image;
  await db.insert(integritySnapshots).values({
    attemptId: at.id,
    takenAt: now,
    facePresent: typeof s.face_present === "boolean" ? s.face_present : null,
    faces: typeof s.faces === "number" ? Math.max(0, Math.min(9, Math.floor(s.faces))) : null,
    imageEnc: image ? encField(image, `assessment_snapshot:${at.id}`) : null,
    expiresAt: new Date(now.getTime() + SNAPSHOT_DAYS * 86_400_000),
  });
  return { stored: true };
}

const UPLOAD_RULES: Partial<Record<QuestionType, { types: RegExp; maxBytes: number }>> = {
  file_upload: {
    types:
      /^(application\/pdf|application\/zip|application\/vnd\.openxmlformats-officedocument\..+|application\/msword|text\/plain|text\/csv|image\/(png|jpeg|webp))$/,
    maxBytes: 10 * 1024 * 1024,
  },
  take_home: {
    types:
      /^(application\/pdf|application\/zip|application\/vnd\.openxmlformats-officedocument\..+|application\/msword|text\/plain|text\/csv|image\/(png|jpeg|webp))$/,
    maxBytes: 10 * 1024 * 1024,
  },
  video_answer: { types: /^video\/(webm|mp4)$/, maxBytes: 50 * 1024 * 1024 },
  audio_answer: { types: /^audio\/(webm|mp4|mpeg|ogg|wav)$/, maxBytes: 15 * 1024 * 1024 },
};
export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

export async function saveUpload(
  db: Db,
  token: string,
  questionId: string,
  file: { name: string; type: string; bytes: Buffer },
  now = new Date(),
) {
  const o = await openToken(db, token, now);
  if (!o.attempt) throw err(409, "not_started", "This test has not been started");
  const at = await settle(db, o, now);
  checkOpenForWrite(o, at, questionId, now);
  const [row] = await db
    .select()
    .from(attemptAnswers)
    .where(and(eq(attemptAnswers.attemptId, at.id), eq(attemptAnswers.questionId, questionId)));
  if (!row) throw err(404, "not_found", "That question is not part of your test");
  const [v] = await db
    .select()
    .from(questionVersions)
    .where(
      and(
        eq(questionVersions.questionId, questionId),
        eq(questionVersions.version, row.questionVersion),
      ),
    );
  const rule = UPLOAD_RULES[v.type as QuestionType];
  if (!rule) throw err(400, "no_upload", "This question does not take a file");
  const type = file.type.split(";")[0].trim().toLowerCase();
  if (!rule.types.test(type)) throw err(415, "bad_type", "That kind of file is not allowed here");
  const limit = Math.min(
    rule.maxBytes,
    ((v.content as any).max_mb ?? 10) * 1024 * 1024 || rule.maxBytes,
    rule.maxBytes,
  );
  if (file.bytes.length > limit)
    throw err(413, "too_large", `The file is too large (limit ${Math.round(limit / 1048576)} MB)`);
  if (file.bytes.length < 1) throw err(400, "empty", "The file is empty");
  const name = file.name.replace(/[^\w.\- ]+/g, "_").slice(0, 120) || "upload";
  const [f] = await db
    .insert(attemptFiles)
    .values({
      attemptId: at.id,
      questionId,
      filename: name,
      contentType: type,
      sizeBytes: file.bytes.length,
      sha256: createHash("sha256").update(file.bytes).digest("hex"),
      content: file.bytes,
    })
    .returning({ id: attemptFiles.id });
  const prev = (row.answer as any) ?? {};
  const files = [...(prev.files ?? []), { id: f.id, name, size: file.bytes.length, type }].slice(
    -5,
  );
  const answer =
    v.type === "take_home"
      ? { ...prev, files }
      : {
          ...prev,
          file_id: f.id,
          filename: name,
          size: file.bytes.length,
          type,
          files: [{ id: f.id, name, size: file.bytes.length, type }],
        };
  await db
    .update(attemptAnswers)
    .set({ answer, answeredAt: now, firstSeenAt: row.firstSeenAt ?? now })
    .where(eq(attemptAnswers.id, row.id));
  return { id: f.id, name, size: file.bytes.length };
}

export { typingMetrics };
