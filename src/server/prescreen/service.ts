/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * The AI pre-screen (plan 7.7, 9.2): a short conversation on WhatsApp (text or voice notes) or a voice call, 5 to 8 questions about the job.
 * Rules that cannot be switched off:
 *   - consent first: no question is asked before the candidate said yes (WhatsApp: reply YES; voice: the consent and recording notice page);
 *   - STOP is honoured on the spot through the communication hub's opt-out list, and every question goes out through the hub's queue, which checks it;
 *   - answers are untrusted data: scanned, encrypted, and only ever put inside the scoring data block;
 *   - the existing screening machinery scores the answers against the job's approved rubric (criteria, evidence, model version, time);
 *   - a person reviews every result. Nothing here moves a stage, rejects or contacts anyone about a result. Knock-outs only flag.
 */
import { createHash, randomBytes } from "node:crypto";
import { and, asc, desc, eq, inArray, lt } from "drizzle-orm";
import { z } from "zod";
import { parseIn } from "../offers/parse";
import { E, audit, fire, need, uuidOr404, type Actor } from "../ats/ctx";
import { applicationScope } from "../ats/access";
import { BudgetExceeded } from "../ai/errors";
import type { Db } from "../db/client";
import {
  applicationScores,
  applications,
  consents,
  injectionFlags,
  jobs,
  prescreenAnswers,
  prescreenSessions,
  candidates,
} from "../db/schema";
import { assessDocument } from "../intake/security";
import { maskIdentityRows } from "../screening/blind";
import { activeRubricRow, scoreApplication, type ScoreDetails } from "../screening/score";
import { rowToRubric } from "../screening/rubric";
import { getSetting } from "../services/settings";
import { decryptText, encryptText } from "../security/crypto";
import { enqueueMessage } from "../comms/queue";
import { GATE_TEXT, checkCanSend } from "../comms/consent";
import { addressForSend, contactAddress, loadContact } from "../comms/common";
import { kickDispatch } from "../comms/inbox";
import { appUrl } from "../env";
import { campusSystemActor, iso } from "../campus/common";
import {
  PrescreenQuestion,
  assertSafeQuestions,
  defaultQuestions,
  type StoredQuestion,
} from "./questions";
import { PRESCREEN_CONSENT_VERSION, consentText } from "./consent";

export const FLAG_WHATSAPP = "prescreen.whatsapp";
export const FLAG_VOICE = "prescreen.voice";
/** WhatsApp pre-screen is on unless switched off; the voice pre-screen is off until an owner switches it on (it needs LiveKit). */
export async function channelEnabled(db: Db, ws: string, channel: "whatsapp" | "voice") {
  const v =
    (await getSetting(db, ws, channel === "whatsapp" ? FLAG_WHATSAPP : FLAG_VOICE)) ??
    (channel === "whatsapp"
      ? process.env.MAGNET_PRESCREEN_WHATSAPP
      : process.env.MAGNET_PRESCREEN_VOICE) ??
    (channel === "whatsapp" ? "on" : "off");
  return v.toLowerCase() === "on";
}

type Session = typeof prescreenSessions.$inferSelect;
export const aadAnswer = (sid: string, idx: number) => `prescreen_answer:${sid}:${idx}`;
export const aadSummary = (sid: string) => `prescreen_summary:${sid}`;
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
export const prescreenLink = (token: string) => `${appUrl()}/prescreen/${token}`;
const system = (db: Db, ws: string, label: string) => campusSystemActor(db, ws, label);

export const StartInput = z.object({
  application_id: z.string().uuid(),
  channel: z.enum(["whatsapp", "voice"]).default("whatsapp"),
  questions: z.array(PrescreenQuestion).min(5).max(8).optional(),
  expires_in_hours: z.number().int().min(1).max(336).default(72),
  /** voice: how the link reaches the candidate */
  send_via: z.enum(["email", "whatsapp"]).default("email"),
});
export type StartInput = z.input<typeof StartInput>;

async function loadApp(actor: Actor, applicationId: string) {
  const scope = applicationScope(actor, "applications");
  const [a] = await actor.db
    .select()
    .from(applications)
    .where(
      and(
        eq(applications.id, uuidOr404(applicationId, "application")),
        eq(applications.workspaceId, actor.workspaceId),
        scope,
      ),
    );
  if (!a) throw E.notFound("No such application");
  const [job] = await actor.db.select().from(jobs).where(eq(jobs.id, a.jobId));
  return { a, job };
}

export async function startPrescreen(
  actor: Actor,
  raw: StartInput,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "prescreen.manage");
  const i = parseIn(StartInput, raw);
  if (!(await channelEnabled(actor.db, actor.workspaceId, i.channel)))
    throw E.conflict(
      i.channel === "voice"
        ? "The voice pre-screen is switched off. A Magnet Admin turns it on in Integrations > LiveKit Agents."
        : "The WhatsApp pre-screen is switched off.",
    );
  const { a, job } = await loadApp(actor, i.application_id);
  if (a.status !== "active") throw E.conflict(`This application is ${a.status}`);
  const [open] = await actor.db
    .select({ id: prescreenSessions.id })
    .from(prescreenSessions)
    .where(
      and(
        eq(prescreenSessions.applicationId, a.id),
        eq(prescreenSessions.channel, i.channel),
        inArray(prescreenSessions.status, ["invited", "in_progress"]),
      ),
    );
  if (open) throw E.conflict("A pre-screen is already open for this application");
  const contact = await loadContact(actor.db, actor.workspaceId, a.candidateId);
  if (!contact) throw E.notFound("No such candidate");
  const rubricRow = await activeRubricRow(actor.db, job.id);
  const rubric = rubricRow ? rowToRubric(rubricRow) : null;
  const qs =
    i.questions ??
    defaultQuestions({
      title: job.title,
      locations: ((job.locations as { city?: string }[]) ?? []).map((l) => l.city ?? ""),
      skillsMust: (job.skillsMust as string[]) ?? [],
      rubric: [...(rubric?.criteria ?? [])]
        .sort((x, y) => y.weight - x.weight)
        .slice(0, 3)
        .map((c) => c.label),
      noticeMatters: !!rubric?.knockouts.some((k) => k.type === "notice_period"),
    });
  assertSafeQuestions(qs);
  const questions: StoredQuestion[] = qs.map((q, n) => ({
    id: `q${n + 1}`,
    text: q.text,
    kind: q.kind ?? "text",
  }));
  const first = contact.fullName.split(/\s+/)[0] || "there";
  const channelForSend = i.channel === "voice" ? i.send_via : "whatsapp";
  const gate = await checkCanSend(actor.db, actor.workspaceId, {
    candidateId: contact.id,
    candidateStatus: contact.status,
    channel: channelForSend,
    address: contactAddress(contact, channelForSend)
      ? addressForSend(channelForSend, contactAddress(contact, channelForSend)!)
      : null,
    purpose: "transactional",
    lastInboundAt: null,
  });
  const text = consentText(first, job.title, questions.length, i.channel);
  if (opts.dryRun)
    return {
      dry_run: true,
      can_send: gate.ok,
      blocked_because: gate.ok ? null : GATE_TEXT[gate.reason],
      questions,
      invitation: text,
    };
  if (!gate.ok)
    throw E.conflict(GATE_TEXT[gate.reason] ?? "This person cannot be messaged on that channel");
  const token = i.channel === "voice" ? randomBytes(32).toString("base64url") : null;
  const [s] = await actor.db
    .insert(prescreenSessions)
    .values({
      workspaceId: actor.workspaceId,
      applicationId: a.id,
      candidateId: a.candidateId,
      jobId: job.id,
      channel: i.channel,
      status: "invited",
      questions: questions as any,
      tokenHash: token ? sha(token) : null,
      expiresAt: new Date(Date.now() + i.expires_in_hours * 3_600_000),
      createdBy: actor.userId,
    })
    .returning();
  const body =
    i.channel === "voice"
      ? `${text} Open this link when you are ready: ${prescreenLink(token!)}`
      : text;
  const sent = await enqueueMessage(actor.db, actor.workspaceId, {
    candidateId: a.candidateId,
    channel: channelForSend,
    purpose: "transactional",
    subject: channelForSend === "email" ? `A short chat about the ${job.title} role` : null,
    body,
    applicationId: a.id,
    idempotencyKey: `prescreen:invite:${s.id}`,
    createdBy: actor.userId,
    contact,
  });
  if (sent.status === "blocked") {
    await actor.db
      .update(prescreenSessions)
      .set({ status: "stopped", stopReason: `blocked:${sent.reason}`, stoppedAt: new Date() })
      .where(eq(prescreenSessions.id, s.id));
    throw E.conflict(GATE_TEXT[sent.reason] ?? "The message could not be queued");
  }
  await kickDispatch();
  await audit(actor, "prescreen.invited", "prescreen", s.id, undefined, {
    application_id: a.id,
    channel: i.channel,
    questions: questions.length,
  });
  await fire(actor, "prescreen.invited", {
    prescreen_id: s.id,
    application_id: a.id,
    candidate_id: a.candidateId,
    job_id: job.id,
    channel: i.channel,
  });
  return {
    dry_run: false,
    id: s.id,
    status: "invited",
    channel: i.channel,
    questions: questions.length,
    consent_text: text,
  };
}

/* ---------------------------------------------------------------- conversation */

export async function recordConsent(db: Db, s: Session, via: string) {
  const now = new Date();
  await db.insert(consents).values({
    workspaceId: s.workspaceId,
    candidateId: s.candidateId,
    purpose: "prescreen",
    channel: via,
    given: true,
    givenAt: now,
    textVersion: PRESCREEN_CONSENT_VERSION,
    source: `prescreen:${s.id}`,
  });
  const [u] = await db
    .update(prescreenSessions)
    .set({
      status: "in_progress",
      consentAt: now,
      consentVersion: PRESCREEN_CONSENT_VERSION,
      startedAt: now,
    })
    .where(and(eq(prescreenSessions.id, s.id), eq(prescreenSessions.status, "invited")))
    .returning();
  if (u) {
    const sys = system(db, s.workspaceId, `prescreen (${via})`);
    await audit(sys, "prescreen.consented", "prescreen", s.id, undefined, { via });
    await fire(sys, "prescreen.consented", {
      prescreen_id: s.id,
      candidate_id: s.candidateId,
      via,
    });
  }
  return u ?? null;
}

const questionsOf = (s: Session) => s.questions as unknown as StoredQuestion[];

/** Sends question number `idx` (0 based) on WhatsApp through the hub's queue. A blocked send (an opt-out, for one) stops the session. */
export async function sendQuestion(db: Db, s: Session, idx: number) {
  const qs = questionsOf(s);
  const q = qs[idx];
  const r = await enqueueMessage(db, s.workspaceId, {
    candidateId: s.candidateId,
    channel: "whatsapp",
    purpose: "transactional",
    body: `(${idx + 1}/${qs.length}) ${q.text}`,
    applicationId: s.applicationId,
    idempotencyKey: `prescreen:q:${s.id}:${idx}`,
  });
  if (r.status === "blocked") {
    await stopSession(db, s, `blocked:${r.reason}`);
    return false;
  }
  await kickDispatch();
  return true;
}

export interface AnswerMeta {
  mode: "text" | "voice_note" | "voice";
  sttProvider?: string | null;
  durationSec?: number | null;
}

/** Stores one answer (once per question, whatever retries do) and moves on. Returns "done" after the last one. */
export async function recordAnswer(
  db: Db,
  s: Session,
  idx: number,
  text: string,
  meta: AnswerMeta,
): Promise<"next" | "done" | "duplicate"> {
  const qs = questionsOf(s);
  const q = qs[idx];
  if (!q) return "duplicate";
  const clean = [...text]
    .filter((c) => c !== "\u0000")
    .join("")
    .slice(0, 4000);
  const assessed = assessDocument({ text: clean });
  const flagged = assessed.findings.length > 0;
  const ins = await db
    .insert(prescreenAnswers)
    .values({
      workspaceId: s.workspaceId,
      sessionId: s.id,
      idx,
      question: q.text,
      answerEnc: encryptText(clean, aadAnswer(s.id, idx)),
      mode: meta.mode,
      sttProvider: meta.sttProvider ?? null,
      durationSec: meta.durationSec ?? null,
      flagged,
    })
    .onConflictDoNothing()
    .returning({ id: prescreenAnswers.id });
  if (!ins.length) return "duplicate";
  if (flagged)
    await db.insert(injectionFlags).values(
      assessed.findings.slice(0, 5).map((f) => ({
        workspaceId: s.workspaceId,
        candidateId: s.candidateId,
        kind: f.kind,
        channel: "prescreen",
        severity: f.severity,
        patternId: f.patternId ?? null,
        excerpt: f.excerpt.slice(0, 1000),
        score: f.score,
        detector: f.detector,
      })),
    );
  const next = idx + 1;
  await db
    .update(prescreenSessions)
    .set({ currentIdx: next })
    .where(and(eq(prescreenSessions.id, s.id), eq(prescreenSessions.currentIdx, idx)));
  return next >= qs.length ? "done" : "next";
}

export async function stopSession(
  db: Db,
  s: Session,
  reason: string,
  status: "stopped" | "declined" | "expired" = "stopped",
) {
  const [u] = await db
    .update(prescreenSessions)
    .set({ status, stoppedAt: new Date(), stopReason: reason })
    .where(
      and(
        eq(prescreenSessions.id, s.id),
        inArray(prescreenSessions.status, ["invited", "in_progress"]),
      ),
    )
    .returning();
  if (u) {
    const sys = system(db, s.workspaceId, "prescreen");
    await audit(sys, `prescreen.${status}`, "prescreen", s.id, undefined, { reason });
    await fire(sys, "prescreen.stopped", {
      prescreen_id: s.id,
      candidate_id: s.candidateId,
      status,
      reason,
    });
  }
  return !!u;
}

/** STOP (or any opt-out): every open pre-screen of that person ends at once. Nothing more is asked. */
export async function stopForCandidate(
  db: Db,
  workspaceId: string,
  candidateId: string,
  reason: string,
) {
  const open = await db
    .select()
    .from(prescreenSessions)
    .where(
      and(
        eq(prescreenSessions.workspaceId, workspaceId),
        eq(prescreenSessions.candidateId, candidateId),
        inArray(prescreenSessions.status, ["invited", "in_progress"]),
      ),
    );
  for (const s of open) await stopSession(db, s, reason);
  return open.length;
}

export async function expireSessions(db: Db, now = new Date()) {
  const old = await db
    .select()
    .from(prescreenSessions)
    .where(
      and(
        inArray(prescreenSessions.status, ["invited", "in_progress"]),
        lt(prescreenSessions.expiresAt, now),
      ),
    );
  for (const s of old) await stopSession(db, s, "expired", "expired");
  return old.length;
}

/* ------------------------------------------------------------ completion + score */

const answersOf = async (db: Db, sid: string) => {
  const rows = await db
    .select()
    .from(prescreenAnswers)
    .where(eq(prescreenAnswers.sessionId, sid))
    .orderBy(asc(prescreenAnswers.idx));
  return rows.map((r) => ({ ...r, text: decryptText(r.answerEnc, aadAnswer(sid, r.idx)) }));
};

/**
 * Puts the answers on the application (as screening answers, marked as coming from the pre-screen) and scores with the existing machinery against
 * the approved rubric. No approved rubric, or no AI budget left: the answers are saved and the review shows "not scored". Never throws for those.
 */
export async function completeSession(db: Db, sessionId: string) {
  const [s] = await db.select().from(prescreenSessions).where(eq(prescreenSessions.id, sessionId));
  if (!s || !["in_progress"].includes(s.status)) return null;
  const claimed = await db
    .update(prescreenSessions)
    .set({ status: "completed", completedAt: new Date() })
    .where(and(eq(prescreenSessions.id, s.id), eq(prescreenSessions.status, "in_progress")))
    .returning();
  if (!claimed.length) return null;
  const answers = await answersOf(db, s.id);
  const [app] = await db.select().from(applications).where(eq(applications.id, s.applicationId));
  const keep = ((app.answers as any[]) ?? []).filter((x) => x?.source !== "prescreen");
  await db
    .update(applications)
    .set({
      answers: [
        ...keep,
        ...answers.map((a) => ({ question: a.question, answer: a.text, source: "prescreen" })),
      ] as any,
    })
    .where(eq(applications.id, app.id));
  let scoreId: string | null = null;
  let match: number | null = null;
  const flags: { kind: string; label: string; reason: string }[] = [];
  let summary = "";
  let scored = false;
  const row = await activeRubricRow(db, s.jobId);
  if (row) {
    try {
      const r = await scoreApplication(
        { db, workspaceId: s.workspaceId, label: "prescreen" },
        app.id,
        { rubric: rowToRubric(row), force: true, trigger: "single" },
      );
      if (r) {
        scored = true;
        scoreId = r.scoreId;
        match = r.match;
        const [sc] = await db
          .select()
          .from(applicationScores)
          .where(eq(applicationScores.id, r.scoreId));
        const d = (sc?.details ?? {}) as ScoreDetails;
        for (const o of d.knockouts?.outcomes ?? [])
          if (o.result === "fail")
            flags.push({ kind: "knockout", label: o.label, reason: o.reason });
        for (const rf of d.redFlags ?? [])
          flags.push({ kind: "red_flag", label: rf.label, reason: rf.quote });
        summary = sc?.summary ?? "";
      }
    } catch (e) {
      if (!(e instanceof BudgetExceeded)) throw e;
    }
  }
  if (answers.some((a) => a.flagged))
    flags.push({
      kind: "injection",
      label: "An answer looked like an instruction",
      reason: "Treated as data. A person should read it.",
    });
  if (!summary)
    summary = scored
      ? ""
      : `${answers.length} answers saved. Not scored${row ? " (AI budget used up)" : " (no approved rubric for this job)"}.`;
  await db
    .update(prescreenSessions)
    .set({
      scoreId,
      match: match == null ? null : String(match),
      flags: flags as any,
      summaryEnc: summary ? encryptText(summary, aadSummary(s.id)) : null,
    })
    .where(eq(prescreenSessions.id, s.id));
  const sys = system(db, s.workspaceId, "prescreen");
  await audit(sys, "prescreen.completed", "prescreen", s.id, undefined, {
    answers: answers.length,
    scored,
    flags: flags.length,
  });
  await fire(sys, "prescreen.completed", {
    prescreen_id: s.id,
    application_id: s.applicationId,
    candidate_id: s.candidateId,
    job_id: s.jobId,
    scored,
    match,
  });
  return { id: s.id, scored, match, flags };
}

export async function thankYou(db: Db, s: Session) {
  await enqueueMessage(db, s.workspaceId, {
    candidateId: s.candidateId,
    channel: "whatsapp",
    purpose: "transactional",
    body: "Thank you. We have your answers. Our team will read them and get back to you.",
    applicationId: s.applicationId,
    idempotencyKey: `prescreen:thanks:${s.id}`,
  });
  await kickDispatch();
}

/* ------------------------------------------------------------------ the people side */

const MATCH_NOTE = "A score from software against the job's approved criteria. A person decides.";

const view = (s: Session) => ({
  id: s.id,
  application_id: s.applicationId,
  candidate_id: s.candidateId,
  job_id: s.jobId,
  channel: s.channel,
  status: s.status,
  progress: { answered: s.currentIdx, total: (s.questions as unknown[]).length },
  consent_at: iso(s.consentAt),
  expires_at: iso(s.expiresAt),
  completed_at: iso(s.completedAt),
  stop_reason: s.stopReason,
  match: s.match == null ? null : Number(s.match),
  flags: s.flags,
  review_status: s.reviewStatus,
  reviewed_at: iso(s.reviewedAt),
  review_note: s.reviewNote,
  created_at: iso(s.createdAt),
});

export async function listPrescreens(
  actor: Actor,
  f: { job_id?: string; status?: string; review_status?: string; limit?: number } = {},
) {
  need(actor, "prescreen.view");
  const scope = applicationScope(actor, "applications");
  const rows = await actor.db
    .select({ s: prescreenSessions, name: candidates.fullName })
    .from(prescreenSessions)
    .innerJoin(applications, eq(applications.id, prescreenSessions.applicationId))
    .innerJoin(candidates, eq(candidates.id, prescreenSessions.candidateId))
    .where(
      and(
        eq(prescreenSessions.workspaceId, actor.workspaceId),
        f.job_id ? eq(prescreenSessions.jobId, f.job_id) : undefined,
        f.status ? eq(prescreenSessions.status, f.status) : undefined,
        f.review_status ? eq(prescreenSessions.reviewStatus, f.review_status) : undefined,
        scope,
      ),
    )
    .orderBy(desc(prescreenSessions.createdAt))
    .limit(Math.min(f.limit ?? 100, 300));
  const masked = await maskIdentityRows(
    actor.db,
    actor,
    rows,
    (r) => ({ candidateId: r.s.candidateId, applicationId: r.s.applicationId }),
    (r, alias) => ({ ...r, name: alias }),
  );
  return { prescreens: masked.map((r) => ({ ...view(r.s), candidate: r.name })), note: MATCH_NOTE };
}

export async function getPrescreen(actor: Actor, id: string) {
  need(actor, "prescreen.view");
  const scope = applicationScope(actor, "applications");
  const [row] = await actor.db
    .select({ s: prescreenSessions, name: candidates.fullName })
    .from(prescreenSessions)
    .innerJoin(applications, eq(applications.id, prescreenSessions.applicationId))
    .innerJoin(candidates, eq(candidates.id, prescreenSessions.candidateId))
    .where(
      and(
        eq(prescreenSessions.id, uuidOr404(id, "pre-screen")),
        eq(prescreenSessions.workspaceId, actor.workspaceId),
        scope,
      ),
    );
  if (!row) throw E.notFound("No such pre-screen");
  const [m] = await maskIdentityRows(
    actor.db,
    actor,
    [row],
    (r) => ({ candidateId: r.s.candidateId, applicationId: r.s.applicationId }),
    (r, alias) => ({ ...r, name: alias }),
  );
  const s = row.s;
  const answers = await answersOf(actor.db, s.id);
  const [sc] = s.scoreId
    ? await actor.db.select().from(applicationScores).where(eq(applicationScores.id, s.scoreId))
    : [];
  return {
    ...view(s),
    candidate: m.name,
    questions: s.questions,
    answers: answers.map((a) => ({
      idx: a.idx,
      question: a.question,
      answer: a.text,
      mode: a.mode,
      flagged: a.flagged,
      stt_provider: a.sttProvider,
    })),
    summary: s.summaryEnc ? decryptText(s.summaryEnc, aadSummary(s.id)) : null,
    score: sc
      ? {
          match: Number(sc.score),
          criteria: sc.criteria,
          model_version: sc.modelVersion,
          rubric_version: sc.rubricVersion,
          scored_at: iso(sc.createdAt),
          knockouts: (sc.details as ScoreDetails)?.knockouts ?? null,
        }
      : null,
    note: MATCH_NOTE,
  };
}

export const ReviewInput = z.object({
  decision: z.enum(["accepted", "overridden"]),
  note: z.string().trim().max(500).optional(),
});
export async function reviewPrescreen(
  actor: Actor,
  id: string,
  raw: z.input<typeof ReviewInput>,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "prescreen.manage");
  const input = parseIn(ReviewInput, raw);
  const s = (await getPrescreen(actor, id)) as { status: string };
  if (s.status !== "completed") throw E.conflict("Only a finished pre-screen can be reviewed");
  if (input.decision === "overridden" && !input.note)
    throw E.invalid("Say why you disagree with the score");
  if (opts.dryRun) return { dry_run: true, would: `mark the pre-screen ${input.decision}` };
  const [u] = await actor.db
    .update(prescreenSessions)
    .set({
      reviewStatus: input.decision,
      reviewedBy: actor.userId,
      reviewedAt: new Date(),
      reviewNote: input.note ?? null,
    })
    .where(and(eq(prescreenSessions.id, id), eq(prescreenSessions.workspaceId, actor.workspaceId)))
    .returning();
  await audit(
    actor,
    "prescreen.reviewed",
    "prescreen",
    id,
    { review_status: "pending" },
    { review_status: input.decision },
  );
  await fire(actor, "prescreen.reviewed", {
    prescreen_id: id,
    application_id: u.applicationId,
    decision: input.decision,
  });
  return { dry_run: false, ...view(u) };
}

/** Switch a channel on or off (Magnet Admin). */
export async function setChannel(actor: Actor, channel: "whatsapp" | "voice", on: boolean) {
  if (!actor.roles.includes("magnet_admin"))
    throw E.forbidden("Only a Magnet Admin switches the pre-screen on or off");
  const { setSetting } = await import("../services/settings");
  await setSetting(
    actor.db,
    actor.workspaceId,
    channel === "whatsapp" ? FLAG_WHATSAPP : FLAG_VOICE,
    on ? "on" : "off",
    { userId: actor.userId ?? undefined },
  );
  await audit(actor, "prescreen.channel_switched", "workspace", actor.workspaceId, undefined, {
    channel,
    on,
  });
  return { channel, on };
}
