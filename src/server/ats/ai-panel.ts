/** Candidate 360 AI panel: match score with evidence (through the AI gateway, mock without keys), fit placeholder, suggested next action. */
import { and, asc, desc, eq } from "drizzle-orm";
import { applicationScores, applications, jobStages } from "../db/schema";
import { applicationScope, isInternal } from "./access";
import { E, audit, fire, need, uuidOr404, type Actor } from "./ctx";
import { blindedApplications, aliasOf } from "../screening/blind";
import { rowToRubric } from "../screening/rubric";
import {
  activeRubricRow,
  scoreApplication,
  type ScoreDetails,
  type StoredCriterion,
} from "../screening/score";
import type { Rubric } from "@/lib/screening";

async function loadApp(actor: Actor, id: string) {
  const [a] = await actor.db
    .select()
    .from(applications)
    .where(
      and(
        eq(applications.id, uuidOr404(id, "application")),
        eq(applications.workspaceId, actor.workspaceId),
        applicationScope(actor, "applications"),
      ),
    );
  if (!a) throw E.notFound("No such application");
  return a;
}

function suggest(
  score: number | null,
  stages: { id: string; name: string; kind: string }[],
  stageId: string | null,
  status: string,
) {
  if (status !== "active")
    return {
      action: "reopen",
      label: "Reopen if the situation changed",
      reason: `Application is ${status}`,
    };
  const i = stages.findIndex((s) => s.id === stageId);
  const next = stages[i + 1];
  if (score == null)
    return { action: "run_match", label: "Run the match score", reason: "No score yet" };
  if (score >= 70 && next)
    return {
      action: "advance",
      label: `Move to ${next.name}`,
      reason: `Strong match (${Math.round(score)}). A person decides.`,
      stage_id: next.id,
    };
  if (score >= 40)
    return {
      action: "review",
      label: "Read the evidence, then decide",
      reason: `Partial match (${Math.round(score)}).`,
    };
  return {
    action: "review",
    label: "Check the gaps before deciding",
    reason: `Low match (${Math.round(score)}). Magnet never rejects on its own.`,
  };
}

export async function aiPanel(actor: Actor, applicationId: string) {
  need(actor, "candidates.view");
  if (!isInternal(actor)) throw E.forbidden("Your role cannot see AI scores");
  const a = await loadApp(actor, applicationId);
  const [score] = await actor.db
    .select()
    .from(applicationScores)
    .where(
      and(
        eq(applicationScores.applicationId, a.id),
        eq(applicationScores.kind, "match"),
        eq(applicationScores.isCurrent, true),
      ),
    )
    .orderBy(desc(applicationScores.createdAt))
    .limit(1);
  const stages = await actor.db
    .select()
    .from(jobStages)
    .where(eq(jobStages.jobId, a.jobId))
    .orderBy(asc(jobStages.position));
  const sc = score?.score == null ? null : Number(score.score);
  const d = (score?.details ?? {}) as Partial<ScoreDetails>;
  const crit = ((score?.criteria ?? []) as StoredCriterion[]).map((c) => ({
    key: c.key,
    label: c.label ?? c.key,
    weight: c.weight ?? null,
    score: c.score ?? null,
    confidence: c.confidence ?? null,
    evidence: (c.evidence ?? []).map((e) =>
      typeof e === "string" ? { quote: e, source: "resume" } : e,
    ),
    gap: c.gap ?? null,
    weak: c.weak ?? false,
  }));
  const blinded = (await blindedApplications(actor.db, actor, [a.id])).has(a.id);
  return {
    application_id: a.id,
    blinded,
    alias: blinded ? aliasOf(a.id) : null,
    match: score
      ? {
          score: sc,
          range: d.range ?? null,
          confidence: d.confidence ?? null,
          coverage: d.coverage ?? null,
          summary: score.summary,
          summary_lines: (score.summary ?? "").split("\n").filter(Boolean),
          criteria: crit,
          knockouts: d.knockouts ?? { overall: "pass", outcomes: [] },
          risks: d.risks ?? [],
          questions: d.questions ?? [],
          red_flags: d.redFlags ?? [],
          to_verify: crit.filter((c) => c.score == null).map((c) => c.label),
          redaction: d.redaction ?? null,
          model: score.modelVersion,
          prompt_version: score.promptVersion,
          rubric_version: score.rubricVersion,
          cost_usd: score.costUsd == null ? null : Number(score.costUsd),
          at: score.createdAt.toISOString(),
        }
      : null,
    fit: {
      status: "early_signal",
      label: "Early signal",
      available: false,
      note: "Not enough hiring history to predict yet. Fit predictions start after about 30 hires per job family. The score above is evidence from the resume, not a prediction.",
    },
    next_action: suggest(sc, stages, a.stageId, a.status),
  };
}

/**
 * Score one application now (Candidate 360 button). Scoring only ever uses a rubric a person approved: with none, this refuses and says so
 * (the job's skills are shown as a draft rubric to approve, never used silently).
 */
export async function runMatch(actor: Actor, applicationId: string) {
  need(actor, "ai.use");
  if (!isInternal(actor)) throw E.forbidden("Your role cannot run AI scores");
  const a = await loadApp(actor, applicationId);
  const row = await activeRubricRow(actor.db, a.jobId);
  if (!row)
    throw E.conflict(
      "This job has no approved scoring rubric yet. Open the job's Screening tab, review the criteria and approve them first: scores only use a rubric a person approved.",
    );
  const rubric: Rubric = rowToRubric(row);
  const res = await scoreApplication(
    {
      db: actor.db,
      workspaceId: actor.workspaceId,
      userId: actor.userId ?? undefined,
      label: actor.label,
    },
    a.id,
    { rubric, trigger: "single" },
  );
  if (!res) throw E.notFound("No such application");
  await audit(actor, "application.scored", "application", a.id, undefined, {
    score: res.match,
    model: res.meta?.model ?? "cache",
    rubric_version: rubric.version,
  });
  await fire(actor, "application.scored", {
    application_id: a.id,
    candidate_id: a.candidateId,
    job_id: a.jobId,
    score: res.match,
    knockout: res.knockout,
    rubric_version: rubric.version,
  });
  return aiPanel(actor, a.id);
}
