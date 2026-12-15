/**
 * AI insights for one interview, from its transcript, through the AI gateway task `interview_insights`:
 * summary, key moments, evidence per scorecard criterion, questions asked and candidate questions, red flags to follow up, an AI DRAFT scorecard.
 * Rules (plan 7.9 and 9.6):
 *  - the transcript is data, never instructions: every turn passes the security layer (instruction-like sentences are cut before the model sees them),
 *    goes into a marked data block with role labels only (no names), and the model returns structured output only and has no tools;
 *  - every quote the model gives is checked against the transcript; a quote that is not there is dropped, and a score with no checked quote is dropped;
 *  - the draft lives in scorecard_drafts, apart from the human scorecards. Nothing here writes a scorecard, moves an application or rejects anybody;
 *  - talk time and question coverage are computed in code, not by the model.
 */
import { and, desc, eq } from "drizzle-orm";
import { audit, AtsError, E, need, type Actor } from "../ats/ctx";
import type { Db } from "../db/client";
import { aiInterviewInsights, interviews, jobs, scorecardDrafts, transcripts } from "../db/schema";
import { runTask } from "../ai/gateway";
import { assessDocument } from "../intake/security";
import { loadInterview } from "../interviews/access";
import { suggestedQuestions } from "../interviews/kit";
import { criteriaFor } from "../interviews/scorecards";
import { emit } from "../webhooks/outbound";
import { assertRecordingAllowed } from "./consent";
import { loadSegments } from "./ingest";
import { talkTime, type Role } from "./speakers";

const clock = (ms: number) =>
  `${String(Math.floor(ms / 60000)).padStart(2, "0")}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;
const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N} ]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
const ROLE_LABEL: Record<string, string> = {
  interviewer: "Interviewer",
  candidate: "Candidate",
  other: "Other",
};

export interface Seg {
  idx: number;
  speakerRole: Role | null;
  startMs: number;
  endMs: number;
  text: string;
}

/** The text the model sees: neutralised turns with role labels only. Returns the number of sentences cut. */
export function modelTranscript(segs: Seg[]): { text: string; removed: number } {
  let removed = 0;
  const lines = segs.map((s) => {
    const a = assessDocument({ text: s.text });
    removed += a.removed;
    return `[#${s.idx} ${clock(s.startMs)}] ${ROLE_LABEL[s.speakerRole ?? "other"] ?? "Other"}: ${a.modelText.replace(/\s+/g, " ").trim()}`;
  });
  return { text: lines.join("\n"), removed };
}

/** Finds `quote` in the transcript: first in segment `seg`, then anywhere in the candidate's turns. Returns the segment or null. */
export function verifyQuote(segs: Seg[], quote: string, seg: number, mustBe?: Role): Seg | null {
  const q = norm(quote);
  if (q.length < 6) return null;
  const ok = (s: Seg) => (!mustBe || s.speakerRole === mustBe) && norm(s.text).includes(q);
  const hint = segs.find((s) => s.idx === seg);
  if (hint && ok(hint)) return hint;
  return segs.find(ok) ?? null;
}

export function questionCoverage(
  guide: { criterion: string; key: string; question: string }[],
  asked: { seg: number; text: string; criterionKey: string | null }[],
  interviewerTurns: Seg[],
) {
  const rows = guide.map((g) => {
    const words = norm(`${g.criterion} ${g.question}`)
      .split(" ")
      .filter((w) => w.length > 4);
    const byAi = asked.find((a) => a.criterionKey === g.key);
    const byWords = interviewerTurns.find(
      (t) => t.text.includes("?") && words.filter((w) => norm(t.text).includes(w)).length >= 2,
    );
    const at = byAi?.seg ?? byWords?.idx ?? null;
    return {
      key: g.key,
      criterion: g.criterion,
      question: g.question,
      covered: at !== null,
      seg: at,
    };
  });
  const covered = rows.filter((r) => r.covered).length;
  return {
    rows,
    covered,
    total: rows.length,
    percent: rows.length ? Math.round((covered / rows.length) * 100) : 0,
  };
}

async function upsertInsight(
  db: Db,
  workspaceId: string,
  interviewId: string,
  transcriptId: string,
  kind: string,
  content: unknown,
  model: string,
  version: string,
  mock: boolean,
) {
  await db
    .insert(aiInterviewInsights)
    .values({
      workspaceId,
      interviewId,
      transcriptId,
      kind,
      content,
      model,
      modelVersion: version,
      mock,
    })
    .onConflictDoUpdate({
      target: [aiInterviewInsights.interviewId, aiInterviewInsights.kind],
      set: { content, transcriptId, model, modelVersion: version, mock, updatedAt: new Date() },
    });
}

export async function latestReadyTranscript(db: Db, interviewId: string) {
  const [t] = await db
    .select()
    .from(transcripts)
    .where(and(eq(transcripts.interviewId, interviewId), eq(transcripts.status, "ready")))
    .orderBy(desc(transcripts.createdAt))
    .limit(1);
  return t ?? null;
}

/** Talk time only (no AI): refreshed when a person fixes the speaker labels. */
export async function refreshTalkTime(
  db: Db,
  workspaceId: string,
  interviewId: string,
  transcriptId: string,
) {
  const segs = await loadSegments(db, transcriptId);
  const tt = talkTime(segs);
  const [have] = await db
    .select()
    .from(aiInterviewInsights)
    .where(
      and(
        eq(aiInterviewInsights.interviewId, interviewId),
        eq(aiInterviewInsights.kind, "talk_time"),
      ),
    );
  await upsertInsight(
    db,
    workspaceId,
    interviewId,
    transcriptId,
    "talk_time",
    tt,
    have?.model ?? "computed",
    have?.modelVersion ?? "talk_time.v1",
    false,
  );
  return tt;
}

export async function generateInsights(
  actor: Actor,
  interviewId: string,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "transcripts.manage");
  const iv = await loadInterview(actor, interviewId);
  return generateForInterview(actor, iv, opts);
}

export async function generateForInterview(
  actor: Actor,
  iv: typeof interviews.$inferSelect,
  opts: { dryRun?: boolean } = {},
) {
  const db = actor.db;
  await assertRecordingAllowed(db, iv);
  const t = await latestReadyTranscript(db, iv.id);
  if (!t) throw E.conflict("There is no transcript yet for this interview");
  const segs = (await loadSegments(db, t.id)) as Seg[];
  const criteria = await criteriaFor(db, iv);
  const guide = suggestedQuestions(criteria).map((g, i) => ({ ...g, key: criteria[i].key }));
  const [job] = await db.select({ title: jobs.title }).from(jobs).where(eq(jobs.id, iv.jobId));
  const mt = modelTranscript(segs);
  if (opts.dryRun)
    return {
      dry_run: true,
      would: `read ${segs.length} turns (${mt.text.length} characters) with the interview_insights task and write the insights and an AI draft scorecard`,
      cut_instruction_like_sentences: mt.removed,
    };

  const { output, meta } = await runTask(
    { db, workspaceId: iv.workspaceId, userId: actor.userId ?? undefined },
    "interview_insights",
    {
      interviewType: iv.type,
      jobTitle: job?.title ?? "",
      criteria: criteria.map((c) => ({
        key: c.key,
        label: c.label,
        description: c.description ?? null,
      })),
      guideQuestions: guide.map((g) => g.question),
      transcript: mt.text,
    },
  );
  const at = (s: Seg | null | undefined, fallback = 0) => s?.startMs ?? fallback;
  const bySeg = (n: number) => segs.find((s) => s.idx === n);

  const evidence = criteria.map((c) => {
    const o = output.criteria.find((x) => x.key === c.key);
    const checked = (o?.evidence ?? [])
      .map((e) => {
        const s = verifyQuote(segs, e.quote, e.seg, "candidate");
        return s ? { quote: e.quote.trim(), seg: s.idx, start_ms: s.startMs } : null;
      })
      .filter((x): x is { quote: string; seg: number; start_ms: number } => !!x)
      .slice(0, 3);
    const hasScore = o?.score != null && checked.length > 0;
    return {
      key: c.key,
      label: c.label,
      score: hasScore ? Math.round(o!.score!) : null,
      confidence: hasScore ? o!.confidence : Math.min(0.2, o?.confidence ?? 0),
      evidence: checked,
      dropped_quotes: (o?.evidence.length ?? 0) - checked.length,
    };
  });
  const moments = output.keyMoments
    .map((m) => {
      const s = verifyQuote(segs, m.quote, m.seg);
      return s
        ? { seg: s.idx, start_ms: s.startMs, kind: m.kind, label: m.label, quote: m.quote.trim() }
        : null;
    })
    .filter(Boolean);
  const asked = output.questionsAsked.map((q) => ({
    seg: q.seg,
    start_ms: at(bySeg(q.seg)),
    text: q.text,
    criterion_key: q.criterionKey,
  }));
  const interviewerTurns = segs.filter((s) => s.speakerRole === "interviewer");
  const coverage = questionCoverage(
    guide,
    asked.map((a) => ({ seg: a.seg, text: a.text, criterionKey: a.criterion_key })),
    interviewerTurns,
  );
  const tt = talkTime(segs);
  const flags = output.redFlags
    .map((r) => {
      const s = verifyQuote(segs, r.quote, r.seg);
      return s ? { seg: s.idx, start_ms: s.startMs, label: r.label, quote: r.quote.trim() } : null;
    })
    .filter(Boolean);

  const m = meta.model;
  const v = meta.promptVersion;
  const w = (kind: string, content: unknown) =>
    upsertInsight(db, iv.workspaceId, iv.id, t.id, kind, content, m, v, meta.mock);
  await w("summary", { text: output.summary });
  await w("key_moments", moments);
  await w("evidence", evidence);
  await w("talk_time", tt);
  await w("questions", asked);
  await w("coverage", coverage);
  await w(
    "candidate_questions",
    output.candidateQuestions.map((q) => ({
      seg: q.seg,
      start_ms: at(bySeg(q.seg)),
      text: q.text,
    })),
  );
  await w("red_flags", flags);
  await w("follow_ups", output.followUps);

  // the AI draft scorecard: a separate row, never a human scorecard
  const ratings = evidence
    .filter((e) => e.score !== null)
    .map((e) => ({
      key: e.key,
      label: e.label,
      score: e.score,
      confidence: e.confidence,
      evidence: e.evidence.map((x) => ({ quote: x.quote, start_ms: x.start_ms })),
    }));
  const draftValues = {
    workspaceId: iv.workspaceId,
    interviewId: iv.id,
    transcriptId: t.id,
    ratings,
    summary: output.summary,
    model: m,
    modelVersion: v,
    criteriaSnapshot: criteria,
    mock: meta.mock,
  };
  const [draft] = await db
    .insert(scorecardDrafts)
    .values(draftValues)
    .onConflictDoUpdate({
      target: [scorecardDrafts.interviewId, scorecardDrafts.transcriptId],
      set: {
        ...draftValues,
        status: "new",
        reviewedBy: null,
        reviewedAt: null,
        updatedAt: new Date(),
      },
    })
    .returning();
  await audit(actor, "interview.insights_generated", "interview", iv.id, undefined, {
    transcript_id: t.id,
    model: m,
    prompt_version: v,
    mock: meta.mock,
    cached: meta.cached,
    cut: mt.removed,
  });
  await emit(db, iv.workspaceId, "interview.insights_ready", {
    interview_id: iv.id,
    application_id: iv.applicationId,
    candidate_id: iv.candidateId,
    job_id: iv.jobId,
    transcript_id: t.id,
  });
  await emit(db, iv.workspaceId, "interview.scorecard_draft_ready", {
    interview_id: iv.id,
    application_id: iv.applicationId,
    candidate_id: iv.candidateId,
    job_id: iv.jobId,
    draft_id: draft.id,
  });
  return {
    ok: true,
    dry_run: false,
    draft_id: draft.id,
    model: m,
    prompt_version: v,
    mock: meta.mock,
    cut_instruction_like_sentences: mt.removed,
    cost_usd: meta.costUsd,
  };
}

export async function runInsightsJob(db: Db, interviewId: string) {
  const [iv] = await db.select().from(interviews).where(eq(interviews.id, interviewId));
  if (!iv) return { skipped: "gone" };
  const { systemActor } = await import("./ingest");
  try {
    return await generateForInterview(
      systemActor(db, iv.workspaceId, "system (interview insights)"),
      iv,
    );
  } catch (e) {
    if (e instanceof AtsError) return { skipped: e.message };
    throw e;
  }
}
