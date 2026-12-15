/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Grading (plan 7.15, 9.5, 9.6).
 *   objective   : choice questions (with optional negative marking), typing speed and accuracy, short answers with an accepted list. Instant.
 *   code        : hidden and sample test cases on the sandbox; score = share of cases passed.
 *   AI          : open answers, whiteboards, links, take-homes and code review against the question's rubric, with evidence quotes that must
 *                 exist in the answer. Candidate text goes only inside data blocks; instruction-like text is cut first. The result is a
 *                 SUGGESTION (counts as "needs review") until a person confirms or overrides it. Nobody is ever failed or moved by AI.
 *   human       : override with a note, audited.
 * Results feed the Match score as one more criterion and, only if the owner switched it on for that test, move people FORWARD on score.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import {
  applications,
  assessmentAttempts,
  assessmentInvites,
  assessmentResults,
  assessments,
  attemptAnswers,
  codeRuns,
  questionVersions,
} from "../db/schema";
import { runTask } from "../ai/gateway";
import { neutralise } from "../intake/security";
import { audit, E, fire, need, uuidOr404, type Actor } from "../ats/ctx";
import { applicationScope } from "../ats/access";
import { moveApplication } from "../ats/applications";
import { log } from "../log";
import { getJobQueue } from "../queue/service";
import { emit } from "../webhooks/outbound";
import {
  AI_GRADED_TYPES,
  MANUAL_TYPES,
  percentOf,
  round2,
  scoreChoice,
  scoreSituational,
  scoreTyping,
  typingMetrics,
  type QuestionType,
} from "@/lib/assessments";
import type { PlanSection } from "./builder";
import { executeTests, testSet } from "./code-exec";
import { runnerForAttempt } from "./runner";
import { computeFlags, severityOf } from "./integrity";
import { sourceHash } from "./judge0";

/** A human types about 40 to 100 WPM; world records are near 220. Faster than this is flagged for a person. */
export const MAX_PLAUSIBLE_WPM = 200;
/** Characters that may arrive in one save; autosaves are small, a whole passage in one PUT is not typing. */
export const MAX_TYPING_CHUNK = 120;

const inlineOn = () => (process.env.MAGNET_ASSESS_INLINE ?? "off").toLowerCase() === "on";

interface Joined {
  a: typeof attemptAnswers.$inferSelect;
  v: typeof questionVersions.$inferSelect;
}
async function loadJoined(db: Db, attemptId: string): Promise<Joined[]> {
  const answers = await db
    .select()
    .from(attemptAnswers)
    .where(eq(attemptAnswers.attemptId, attemptId));
  const vers = await db
    .select()
    .from(questionVersions)
    .where(
      inArray(
        questionVersions.questionId,
        answers.map((x) => x.questionId),
      ),
    );
  const m = new Map(vers.map((v) => [`${v.questionId}:${v.version}`, v]));
  return answers.flatMap((a) =>
    m.has(`${a.questionId}:${a.questionVersion}`)
      ? [{ a, v: m.get(`${a.questionId}:${a.questionVersion}`)! }]
      : [],
  );
}

/** Grades what needs no AI and no sandbox. Unanswered questions score 0. Safe to run again. */
export async function gradeObjective(db: Db, attemptId: string) {
  const [at] = await db
    .select()
    .from(assessmentAttempts)
    .where(eq(assessmentAttempts.id, attemptId));
  const [as] = await db.select().from(assessments).where(eq(assessments.id, at.assessmentId));
  const neg = Number(as.negativeMarking);
  for (const { a, v } of await loadJoined(db, attemptId)) {
    const type = v.type as QuestionType;
    const pts = Number(a.maxPoints);
    const ans = (a.answer ?? {}) as any;
    const key = v.answerKey as any;
    let score: number | null = null;
    let by = "auto";
    if (type === "mcq_single" || type === "mcq_multiple")
      score = scoreChoice(type, key.correct ?? [], ans.selected ?? [], pts, neg);
    else if (type === "situational")
      score = scoreSituational(key.scores ?? {}, ans.selected ?? [], pts);
    else if (type === "typing") {
      if (!ans.typed) score = 0;
      else {
        const started = ans.started_at ? new Date(ans.started_at).getTime() : null;
        const secs = (v.content as any).seconds ?? 60;
        // elapsed comes from server timestamps of the first and the last save, not from the candidate's browser
        const last = ans.last_at
          ? new Date(ans.last_at).getTime()
          : (a.updatedAt ?? new Date()).getTime();
        const elapsed = Math.min(
          secs * 1000,
          started ? Math.max(1000, last - started) : secs * 1000,
        );
        const m = typingMetrics((v.content as any).passage, ans.typed, elapsed);
        const implausible =
          m.grossWpm > MAX_PLAUSIBLE_WPM ||
          (ans.max_chunk ?? 0) > MAX_TYPING_CHUNK ||
          ((ans.saves ?? 2) < 2 && m.typedChars > MAX_TYPING_CHUNK);
        score = implausible ? 0 : scoreTyping(m, key, pts);
        if (implausible) by = "typing_review";
        await db
          .update(attemptAnswers)
          .set({
            aiGrade: {
              typing: {
                ...m,
                ...(implausible
                  ? {
                      needs_review:
                        "The typing speed or the way the text arrived looks implausible. A person should check it.",
                    }
                  : {}),
              },
            } as any,
          })
          .where(eq(attemptAnswers.id, a.id));
      }
    } else if (type === "short_answer" && (key.accepted?.length ?? 0) > 0) {
      const norm = (s: string) => s.toLowerCase().normalize("NFKC").replace(/\s+/g, " ").trim();
      score = ans.text && key.accepted.some((x: string) => norm(x) === norm(ans.text)) ? pts : 0;
    } else if (!a.answeredAt)
      score = 0; // nothing to grade
    else continue;
    await db
      .update(attemptAnswers)
      .set({ autoScore: String(score), gradedBy: by })
      .where(eq(attemptAnswers.id, a.id));
  }
}

/** Runs coding answers against all cases on the sandbox. With the sandbox down the score stays empty and the answer is listed for a person. */
export async function gradeCode(db: Db, attemptId: string) {
  for (const { a, v } of await loadJoined(db, attemptId)) {
    if (v.type !== "coding" || !a.answeredAt) continue;
    const ans = a.answer as any;
    if (!ans?.source?.trim()) {
      await db
        .update(attemptAnswers)
        .set({ autoScore: "0", gradedBy: "code" })
        .where(eq(attemptAnswers.id, a.id));
      continue;
    }
    const set = testSet(v.content, v.answerKey);
    const out = await executeTests(
      ans.language,
      ans.source,
      set,
      true,
      await runnerForAttempt(db, attemptId),
    );
    await db.insert(codeRuns).values({
      attemptId,
      questionId: a.questionId,
      language: ans.language,
      sourceHash: sourceHash(ans.language, ans.source),
      mode: "full",
      passed: out.passed,
      total: out.total,
      visible: out.visible as any,
      status: out.status,
      durationMs: out.duration_ms,
    });
    if (out.status === "runner_down") continue; // left for a person
    const rubric = (((v.answerKey as any).rubric ?? []) as { points: number }[]).filter(
      (r) => r.points > 0,
    );
    const share = out.total ? out.passed / out.total : 0;
    // with a review rubric the tests carry 70% and the AI review 30% (added by gradeAi)
    const weight = rubric.length ? 0.7 : 1;
    await db
      .update(attemptAnswers)
      .set({
        autoScore: String(round2(Number(a.maxPoints) * share * weight)),
        // with a rubric the 70% is provisional until the AI review is confirmed by a person
        gradedBy: rubric.length ? "code_pending" : "code",
        aiGrade: { code: { passed: out.passed, total: out.total, status: out.status } } as any,
      })
      .where(eq(attemptAnswers.id, a.id));
  }
}

function whiteboardText(scene: any): string {
  const els: any[] = Array.isArray(scene?.elements) ? scene.elements : [];
  const labels = els
    .filter((e) => e && !e.isDeleted && e.type === "text" && typeof e.text === "string")
    .map((e) => e.text);
  const kinds: Record<string, number> = {};
  for (const e of els) if (e && !e.isDeleted) kinds[e.type] = (kinds[e.type] ?? 0) + 1;
  return `Elements on the board: ${
    Object.entries(kinds)
      .map(([k, n]) => `${n} ${k}`)
      .join(", ") || "none"
  }.\nText on the board:\n${labels.join("\n") || "(none)"}`;
}

function answerAsText(type: QuestionType, ans: any): string {
  switch (type) {
    case "whiteboard":
      return whiteboardText(ans.scene);
    case "figma_link":
      return `Link: ${ans.url ?? "(none)"}\nNote: ${ans.note ?? ""}`;
    case "take_home":
      return `${ans.text ?? ""}\nLink: ${ans.url ?? "(none)"}\nFiles: ${(ans.files ?? []).map((f: any) => f.name).join(", ") || "(none)"}`;
    case "coding":
      return ans.source ?? "";
    default:
      return ans.text ?? "";
  }
}

const squash = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/** AI suggestions for open answers. A failure (no budget, model error) leaves the answer for a person; it never blocks the result. */
export async function gradeAi(db: Db, attemptId: string) {
  const [at] = await db
    .select()
    .from(assessmentAttempts)
    .where(eq(assessmentAttempts.id, attemptId));
  for (const { a, v } of await loadJoined(db, attemptId)) {
    const type = v.type as QuestionType;
    const key = v.answerKey as any;
    const rubric = (
      (key.rubric ?? []) as { key: string; label: string; points: number; description: string }[]
    ).filter((r) => r.points > 0);
    const wanted = AI_GRADED_TYPES.includes(type)
      ? !(type === "short_answer" && (key.accepted?.length ?? 0) > 0)
      : type === "coding" && rubric.length > 0;
    if (!wanted || !a.answeredAt || !rubric.length) continue;
    const raw = answerAsText(type, a.answer);
    if (raw.trim().length < 2) continue;
    const cleaned = neutralise(raw);
    const facts =
      type === "coding"
        ? `Hidden and sample tests: ${(a.aiGrade as any)?.code?.passed ?? "unknown"} of ${(a.aiGrade as any)?.code?.total ?? "unknown"} passed.`
        : type === "figma_link"
          ? "The link was not opened by the grader. Judge only the note and ask a person to open the link."
          : "";
    try {
      const { output, meta } = await runTask({ db, workspaceId: at.workspaceId }, "grade_answer", {
        kind:
          type === "whiteboard" || type === "figma_link"
            ? "design"
            : type === "coding"
              ? "code"
              : "text",
        questionPrompt: ((v.content as any).prompt ?? v.title).slice(0, 2000),
        rubric,
        answerText: cleaned.text,
        facts,
      });
      const byKey = new Map(output.criteria.map((c) => [c.key, c]));
      const total = rubric.reduce((n, r) => n + r.points, 0) || 1;
      let earned = 0;
      const criteria = rubric.map((r) => {
        const c = byKey.get(r.key);
        const evidence = (c?.evidence ?? [])
          .map((q) => q.trim())
          .filter((q) => q.length >= 3 && squash(raw).includes(squash(q)));
        const score = c && evidence.length ? Math.max(0, Math.min(1, c.score)) : 0;
        earned += r.points * score;
        return {
          key: r.key,
          label: r.label,
          max: r.points,
          score: round2(score),
          points: round2(r.points * score),
          evidence,
          note:
            evidence.length || !c
              ? (c?.note ?? "")
              : "No quote from the answer supports this point.",
        };
      });
      const share = earned / total;
      const max = Number(a.maxPoints);
      const aiPoints = round2(max * share * (type === "coding" ? 0.3 : 1));
      const prior = type === "coding" ? Number(a.autoScore ?? 0) : 0;
      await db
        .update(attemptAnswers)
        .set({
          autoScore: String(round2(prior + aiPoints)),
          gradedBy: type === "coding" ? "code+ai" : "ai",
          aiGrade: {
            ...(a.aiGrade as any),
            criteria,
            summary: output.summary,
            confidence: output.confidence,
            injection_text_removed: cleaned.removed,
            model_version: meta.model,
            prompt_version: meta.promptVersion,
            mock: meta.mock,
            at: new Date().toISOString(),
          } as any,
        })
        .where(eq(attemptAnswers.id, a.id));
    } catch (e) {
      log.warn("assessment ai grade skipped", {
        error: e instanceof Error ? e.message : String(e),
      });
      await db
        .update(attemptAnswers)
        .set({
          aiGrade: {
            ...(a.aiGrade as any),
            error: "The AI could not grade this answer. A person should read it.",
          } as any,
        })
        .where(eq(attemptAnswers.id, a.id));
    }
  }
}

export const effectiveScore = (a: { humanScore: unknown; autoScore: unknown }): number | null =>
  a.humanScore != null ? Number(a.humanScore) : a.autoScore != null ? Number(a.autoScore) : null;

/** Totals, flags and the result row. Safe to run again after any grade changes. */
export async function computeResult(db: Db, attemptId: string) {
  const [at] = await db
    .select()
    .from(assessmentAttempts)
    .where(eq(assessmentAttempts.id, attemptId));
  const [as] = await db.select().from(assessments).where(eq(assessments.id, at.assessmentId));
  const joined = await loadJoined(db, attemptId);
  const plan = at.plan as PlanSection[];
  const bySection = plan.map((s) => ({
    section_id: s.sectionId,
    title: s.title,
    score: 0,
    max: 0,
  }));
  let needsReview = 0;
  let total = 0;
  let max = 0;
  for (const { a, v } of joined) {
    const type = v.type as QuestionType;
    const pts = Number(a.maxPoints);
    const eff = effectiveScore(a);
    const gradedByMachine =
      a.humanScore == null && a.gradedBy && a.gradedBy !== "auto" && a.gradedBy !== "code";
    const answered = !!a.answeredAt;
    const manual =
      answered &&
      a.humanScore == null &&
      (MANUAL_TYPES.includes(type) || eff == null || gradedByMachine);
    if (manual) needsReview++;
    const got = eff ?? 0;
    total += got;
    max += pts;
    const si = plan.findIndex((s) => s.items.some((i) => i.questionId === a.questionId));
    if (si >= 0) {
      bySection[si].score = round2(bySection[si].score + got);
      bySection[si].max = round2(bySection[si].max + pts);
    }
  }
  const percent = percentOf(total, max);
  const flags = at.status === "in_progress" ? [] : await computeFlags(db, attemptId);
  const passed = as.passPercent == null ? null : percent >= Number(as.passPercent);
  const vals = {
    workspaceId: at.workspaceId,
    attemptId,
    assessmentId: at.assessmentId,
    applicationId: at.applicationId,
    score: String(round2(total)),
    maxScore: String(round2(max)),
    percent: String(percent),
    passed,
    sectionScores: bySection as any,
    needsReview,
    flags: flags as any,
    flagSeverity: severityOf(flags),
    gradedAt: new Date(),
  };
  const [res] = await db
    .insert(assessmentResults)
    .values(vals)
    .onConflictDoUpdate({ target: assessmentResults.attemptId, set: vals })
    .returning();
  return res;
}

/** Close the attempt (once), grade what is instant, and queue the rest. */
export async function finalizeAttempt(
  db: Db,
  attemptId: string,
  reason: "candidate" | "time_up" | "section_time" | "recruiter",
  now = new Date(),
) {
  const [at] = await db
    .update(assessmentAttempts)
    .set({ status: "submitted", submittedAt: now, submitReason: reason })
    .where(and(eq(assessmentAttempts.id, attemptId), eq(assessmentAttempts.status, "in_progress")))
    .returning();
  if (!at) return null;
  await db
    .update(assessmentInvites)
    .set({ status: "completed" })
    .where(eq(assessmentInvites.id, at.inviteId));
  await gradeObjective(db, attemptId);
  const res = await computeResult(db, attemptId);
  void emit(db, at.workspaceId, "assessment.completed", {
    assessment_id: at.assessmentId,
    application_id: at.applicationId,
    attempt_id: attemptId,
    percent: Number(res.percent),
    passed: res.passed,
    needs_review: res.needsReview,
    flag_severity: res.flagSeverity,
    submit_reason: reason,
  }).catch(() => undefined);
  if (res.flagSeverity === "warn")
    void emit(db, at.workspaceId, "assessment.flagged", {
      assessment_id: at.assessmentId,
      application_id: at.applicationId,
      attempt_id: attemptId,
      flags: (res.flags as any[]).map((f) => f.key),
    }).catch(() => undefined);
  await scheduleGrading(db, attemptId);
  return res;
}

/** Code runs and AI suggestions happen in the worker (or inline when MAGNET_ASSESS_INLINE=on). */
export async function scheduleGrading(db: Db, attemptId: string) {
  try {
    if (inlineOn()) await processGrading(db, attemptId);
    else
      await getJobQueue().enqueue(
        "assessments.grade_attempt",
        { attemptId },
        { singletonKey: attemptId },
      );
  } catch (e) {
    log.warn("assessment grading not queued", {
      error: e instanceof Error ? e.message : String(e),
    });
  }
}

export async function processGrading(db: Db, attemptId: string) {
  await gradeCode(db, attemptId);
  await gradeAi(db, attemptId);
  const res = await computeResult(db, attemptId);
  await afterResult(db, attemptId);
  return { percent: Number(res.percent), needs_review: res.needsReview };
}

/** After a result changes: tell subscribers and, if the owner switched it on for this test, move the person FORWARD (never reject). */
export async function afterResult(db: Db, attemptId: string) {
  const [res] = await db
    .select()
    .from(assessmentResults)
    .where(eq(assessmentResults.attemptId, attemptId));
  if (!res) return;
  const [as] = await db.select().from(assessments).where(eq(assessments.id, res.assessmentId));
  void emit(db, res.workspaceId, "assessment.graded", {
    assessment_id: res.assessmentId,
    application_id: res.applicationId,
    attempt_id: attemptId,
    percent: Number(res.percent),
    needs_review: res.needsReview,
  }).catch(() => undefined);
  const aa = as.autoAdvance as {
    enabled?: boolean;
    min_percent?: number;
    to_stage_id?: string;
    enabled_by?: string;
  };
  if (!aa?.enabled || !aa.to_stage_id || aa.min_percent == null) return;
  if (res.needsReview > 0 || res.flagSeverity === "warn" || Number(res.percent) < aa.min_percent)
    return;
  const [app] = await db.select().from(applications).where(eq(applications.id, res.applicationId));
  if (!app || app.status !== "active" || app.knockedOut) return;
  const stages = await db.execute<{ id: string; position: number }>(
    sql`select id, position from job_stages where job_id = ${app.jobId}`,
  );
  const pos = new Map([...stages].map((s) => [s.id, s.position]));
  const cur = app.stageId ? pos.get(app.stageId) : undefined;
  const to = pos.get(aa.to_stage_id);
  if (to == null || (cur != null && cur >= to)) return; // only ever forward
  const actor: Actor = {
    db,
    workspaceId: res.workspaceId,
    userId: null,
    email: aa.enabled_by ?? "owner",
    name: "Assessment rule",
    roles: ["magnet_admin"],
    label: `assessments: move on score (switched on by ${aa.enabled_by ?? "owner"})`,
  };
  try {
    const r = await moveApplication(actor, app.id, aa.to_stage_id);
    if (r.ok) {
      await audit(
        actor,
        "assessment.auto_advanced",
        "application",
        app.id,
        { stage: cur },
        {
          stage: to,
          percent: Number(res.percent),
          min_percent: aa.min_percent,
          assessment_id: as.id,
        },
      );
      await fire(actor, "assessment.auto_advanced", {
        assessment_id: as.id,
        application_id: app.id,
        percent: Number(res.percent),
      });
    }
  } catch (e) {
    log.warn("assessment auto move skipped", { error: e instanceof Error ? e.message : String(e) });
  }
}

// ---------- human review ----------
async function loadAnswerFor(actor: Actor, answerId: string) {
  need(actor, "assessments.grade");
  const [a] = await actor.db
    .select()
    .from(attemptAnswers)
    .where(eq(attemptAnswers.id, uuidOr404(answerId, "answer")));
  if (!a) throw E.notFound("No such answer");
  const [at] = await actor.db
    .select()
    .from(assessmentAttempts)
    .where(
      and(
        eq(assessmentAttempts.id, a.attemptId),
        eq(assessmentAttempts.workspaceId, actor.workspaceId),
      ),
    );
  if (!at) throw E.notFound("No such answer");
  const scope = applicationScope(actor, "ap");
  if (scope) {
    const ok = await actor.db.execute(
      sql`select 1 from applications ap where ap.id = ${at.applicationId} and ${scope}`,
    );
    if (![...ok].length) throw E.notFound("No such answer");
  }
  return { a, at };
}

export const OverrideInput = {
  score: (n: unknown) => typeof n === "number" && Number.isFinite(n),
};

/** A person sets (or confirms) the score of one answer. Audited with before and after and the reason. */
export async function overrideGrade(
  actor: Actor,
  answerId: string,
  input: { score: number; note?: string },
  opts: { dryRun?: boolean; viaSession?: boolean } = {},
) {
  const { a, at } = await loadAnswerFor(actor, answerId);
  if (at.status === "in_progress") throw E.conflict("The candidate has not submitted yet");
  const max = Number(a.maxPoints);
  if (!OverrideInput.score(input.score) || input.score < 0 || input.score > max)
    throw E.invalid(`The score must be between 0 and ${max}`);
  const before = { score: effectiveScore(a), by: a.humanBy ? "person" : a.gradedBy };
  if (opts.dryRun) return { dry_run: true, would_set: round2(input.score), was: before.score };
  if (!opts.viaSession) {
    // confirming a grade can move a person forward, so it needs a person in the web app; an agent or API key leaves a suggestion
    await actor.db
      .update(attemptAnswers)
      .set({
        aiGrade: {
          ...(a.aiGrade as any),
          suggested: {
            score: round2(input.score),
            note: (input.note ?? "").slice(0, 1000) || null,
            by: actor.email,
            at: new Date().toISOString(),
          },
        } as any,
      })
      .where(eq(attemptAnswers.id, a.id));
    await audit(actor, "assessment.grade_suggested", "attempt_answer", a.id, before, {
      score: round2(input.score),
      attempt_id: at.id,
    });
    return {
      answer_id: a.id,
      suggestion_recorded: true,
      note: "Recorded as a suggestion. A person confirms the score in the Magnet web app.",
    };
  }
  await actor.db
    .update(attemptAnswers)
    .set({
      humanScore: String(round2(input.score)),
      humanNote: (input.note ?? "").slice(0, 1000) || null,
      humanBy: actor.userId,
      humanAt: new Date(),
    })
    .where(eq(attemptAnswers.id, a.id));
  await audit(actor, "assessment.grade_overridden", "attempt_answer", a.id, before, {
    score: round2(input.score),
    note: input.note ?? null,
    attempt_id: at.id,
  });
  const res = await computeResult(actor.db, at.id);
  await afterResult(actor.db, at.id);
  return {
    answer_id: a.id,
    score: round2(input.score),
    result: { percent: Number(res.percent), needs_review: res.needsReview },
  };
}

/** Run the grading pipeline again for one attempt (for example after the sandbox came back). */
export async function regrade(actor: Actor, attemptId: string, opts: { dryRun?: boolean } = {}) {
  need(actor, "assessments.grade");
  const [at] = await actor.db
    .select()
    .from(assessmentAttempts)
    .where(
      and(
        eq(assessmentAttempts.id, uuidOr404(attemptId, "attempt")),
        eq(assessmentAttempts.workspaceId, actor.workspaceId),
      ),
    );
  if (!at || at.status === "in_progress") throw E.notFound("No submitted attempt");
  if (opts.dryRun) return { dry_run: true, would: "run code tests and AI suggestions again" };
  await gradeObjective(actor.db, at.id);
  await scheduleGrading(actor.db, at.id);
  await audit(actor, "assessment.regraded", "attempt", at.id);
  return { queued: true };
}
