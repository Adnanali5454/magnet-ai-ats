/**
 * Bulk scoring runs (plan 7.7): estimate first, a person confirms, then one queue job per application with live progress, a budget cap
 * that stops the run cleanly, and re-scoring after a rubric change. The queue job calls processScoreItem; the web process only enqueues.
 */
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, type Db } from "../db/client";
import { getAiConfig, resolveProvider } from "../ai/config";
import { costUsd } from "../ai/costs";
import { spentThisMonth } from "../ai/budget";
import { AiError, BudgetExceeded } from "../ai/errors";
import { getPrompt } from "../ai/prompts";
import { jobCriteria, scoreRunItems, scoreRuns } from "../db/schema";
import { E, audit, isUniqueViolation, uuidOr404, type Actor } from "../ats/ctx";
import { log } from "../log";
import { getJobQueue } from "../queue/service";
import { activeRubricRow, scoreApplication } from "./score";
import { loadJobFor, rowToRubric } from "./rubric";

export type RunScope = "new" | "stale" | "all" | "selected";
export const RunInput = z.object({
  scope: z.enum(["new", "stale", "all", "selected"]).default("new"),
  applicationIds: z.array(z.string().uuid()).max(5000).optional(),
});

interface Candidates {
  ids: string[];
  cached: number;
  chars: number;
}

/** Which applications a run would touch and how many of them an unchanged score already covers. */
async function pick(
  db: Db,
  workspaceId: string,
  jobId: string,
  version: number,
  scope: RunScope,
  selected?: string[],
): Promise<Candidates> {
  const promptVersion = getPrompt("score_match").version;
  const conds = [
    sql`ap.workspace_id = ${workspaceId}`,
    sql`ap.job_id = ${jobId}`,
    sql`ap.status = 'active'`,
  ];
  if (scope === "selected") {
    if (!selected?.length) return { ids: [], cached: 0, chars: 0 };
    conds.push(
      sql`ap.id in (${sql.join(
        selected.map((i) => sql`${i}::uuid`),
        sql`, `,
      )})`,
    );
  }
  const rows = await db.execute<{
    id: string;
    sv: number | null;
    pv: string | null;
    chars: number;
  }>(sql`
    select ap.id, sc.rubric_version as sv, sc.prompt_version as pv,
      coalesce((select length(cf.parsed_text) from candidate_files cf where cf.candidate_id = ap.candidate_id and cf.is_current and cf.kind = 'resume' limit 1), 1500)::int as chars
    from applications ap
    left join application_scores sc on sc.application_id = ap.id and sc.kind = 'match' and sc.is_current
    where ${sql.join(conds, sql` and `)}`);
  const ids: string[] = [];
  let cached = 0;
  let chars = 0;
  for (const r of rows) {
    const current = r.sv === version && r.pv === promptVersion;
    const has = r.sv != null;
    if (scope === "new" && has) continue;
    if (scope === "stale" && (!has || current)) continue;
    ids.push(r.id);
    if (current) cached++;
    else chars += Math.min(r.chars, 40_000);
  }
  return { ids, cached, chars };
}

export async function estimateRun(actor: Actor, jobId: string, raw: z.input<typeof RunInput> = {}) {
  const job = await loadJobFor(actor, jobId, "screening.manage");
  const input = RunInput.parse(raw);
  const row = await activeRubricRow(actor.db, job.id);
  if (!row)
    throw E.conflict(
      "Approve a rubric for this job first. Scoring only uses a rubric a person approved.",
    );
  const rubric = rowToRubric(row);
  const p = await pick(
    actor.db,
    actor.workspaceId,
    job.id,
    rubric.version,
    input.scope,
    input.applicationIds,
  );
  const config = await getAiConfig(actor.db, actor.workspaceId);
  const status = resolveProvider(config);
  const model = config.models.score_match;
  const toScore = p.ids.length - p.cached;
  // tokens: prompt overhead + criteria + the resume (4 characters per token); answer: about 120 per criterion
  const avgChars = toScore ? p.chars / toScore : 0;
  const inTok = toScore * (700 + rubric.criteria.length * 60 + avgChars / 4);
  const outTok = toScore * (160 + rubric.criteria.length * 110);
  const estimate = costUsd(model, inTok, outTok);
  const spent = await spentThisMonth(actor.db, actor.workspaceId);
  const remaining = config.budgetUsdMonth > 0 ? Math.max(0, config.budgetUsdMonth - spent) : null;
  const over = !status.mock && remaining != null && estimate > remaining;
  return {
    job_id: job.id,
    rubric_version: rubric.version,
    scope: input.scope,
    applications: p.ids.length,
    to_score: toScore,
    already_current: p.cached,
    mock: status.mock,
    provider: status.label,
    model: status.mock ? "mock" : model,
    price_model: model,
    /** what the run would cost with the configured model; a mock run costs nothing */
    estimate_usd: Math.round(estimate * 10000) / 10000,
    charged_usd: status.mock ? 0 : Math.round(estimate * 10000) / 10000,
    est_input_tokens: Math.round(inTok),
    est_output_tokens: Math.round(outTok),
    budget_usd_month: config.budgetUsdMonth,
    spent_usd_month: Math.round(spent * 100) / 100,
    remaining_usd: remaining == null ? null : Math.round(remaining * 100) / 100,
    over_budget: over,
    message: over
      ? `This run is estimated at $${estimate.toFixed(2)} but only $${(remaining ?? 0).toFixed(2)} of this month's AI budget is left. Raise the budget in Settings > AI, or score fewer applications.`
      : null,
    ids: p.ids,
  };
}

let inlineRunning = 0;
const inlineWaiting: (() => void)[] = [];
const inlineOn = () =>
  (
    process.env.MAGNET_SCREENING_INLINE ??
    process.env.MAGNET_INTAKE_INLINE ??
    "off"
  ).toLowerCase() === "on";

async function inlineSlot<T>(fn: () => Promise<T>): Promise<T> {
  const max = Number(process.env.MAGNET_SCREENING_INLINE_CONCURRENCY ?? 8);
  if (inlineRunning >= max) await new Promise<void>((r) => inlineWaiting.push(r));
  inlineRunning++;
  try {
    return await fn();
  } finally {
    inlineRunning--;
    inlineWaiting.shift()?.();
  }
}

/** Queue one application of a run. MAGNET_SCREENING_INLINE=on (or the intake inline switch) runs it in this process for single-process demos. */
export async function enqueueScoreItem(runId: string, applicationId: string): Promise<void> {
  if (inlineOn()) {
    void inlineSlot(() => processScoreItem(getDb(), runId, applicationId)).catch((e) =>
      log.warn("inline scoring failed", {
        runId,
        error: e instanceof Error ? e.message : String(e),
      }),
    );
    return;
  }
  await getJobQueue().enqueue("screening.score_application", { runId, applicationId });
}

export async function startRun(
  actor: Actor,
  jobId: string,
  raw: z.input<typeof RunInput> & {
    confirm?: boolean;
    confirmEstimateUsd?: number;
    allowPartial?: boolean;
  } = {},
  trigger: "manual" | "api" | "rubric_change" = "manual",
) {
  const est = await estimateRun(actor, jobId, raw);
  if (!raw.confirm)
    throw E.invalid("Check the estimate and confirm to start. Nothing has been scored.", {
      estimate: strip(est),
    });
  if (est.over_budget && !raw.allowPartial)
    throw Object.assign(E.conflict(est.message ?? "Over budget"), {
      details: { code: "budget_exceeded", estimate: strip(est) },
    });
  if (
    !est.mock &&
    raw.confirmEstimateUsd != null &&
    est.estimate_usd > raw.confirmEstimateUsd * 1.25 + 0.01
  )
    throw E.conflict(
      `The estimate changed to $${est.estimate_usd.toFixed(2)} since you looked. Review it and confirm again.`,
    );
  if (!est.ids.length) throw E.conflict("There is nothing to score for this choice.");
  // One running run per job (unique index). Two people pressing start at once get a plain conflict, not a second run.
  const running = await actor.db
    .select({ id: scoreRuns.id })
    .from(scoreRuns)
    .where(and(eq(scoreRuns.jobId, jobId), eq(scoreRuns.status, "running")))
    .limit(1);
  const already = () =>
    Object.assign(
      E.conflict(
        "A scoring run is already in progress for this job. Wait for it to finish or stop it first.",
      ),
      {
        details: { code: "run_in_progress" },
      },
    );
  if (running.length) throw already();
  let run: typeof scoreRuns.$inferSelect;
  try {
    [run] = await actor.db
      .insert(scoreRuns)
      .values({
        workspaceId: actor.workspaceId,
        jobId,
        rubricVersion: est.rubric_version,
        scope: est.scope,
        status: "running",
        total: est.ids.length,
        estimateUsd: est.estimate_usd.toFixed(4),
        trigger,
        applicationIds: est.ids,
        createdBy: actor.userId,
        startedAt: new Date(),
      })
      .returning();
  } catch (e) {
    if (isUniqueViolation(e, "score_runs_one_running_uq")) throw already();
    throw e;
  }
  for (let i = 0; i < est.ids.length; i += 500)
    await actor.db
      .insert(scoreRunItems)
      .values(est.ids.slice(i, i + 500).map((applicationId) => ({ runId: run.id, applicationId })))
      .onConflictDoNothing();
  await audit(actor, "screening.run_started", "job", jobId, undefined, {
    run_id: run.id,
    scope: est.scope,
    applications: est.ids.length,
    estimate_usd: est.estimate_usd,
    model: est.model,
  });
  for (const id of est.ids) await enqueueScoreItem(run.id, id);
  return describeRun(run);
}
const strip = <T extends { ids: string[] }>(e: T) => {
  const rest: Omit<T, "ids"> & { ids?: string[] } = { ...e };
  delete rest.ids;
  return rest;
};
export { strip as estimateView };

type RunRow = typeof scoreRuns.$inferSelect;
export function describeRun(r: RunRow) {
  const finished = r.doneCount + r.failedCount + r.skippedCount;
  return {
    id: r.id,
    job_id: r.jobId,
    rubric_version: r.rubricVersion,
    scope: r.scope,
    status: r.status,
    trigger: r.trigger,
    total: r.total,
    done: r.doneCount,
    cached: r.cachedCount,
    failed: r.failedCount,
    skipped: r.skippedCount,
    percent: r.total ? Math.round((finished / r.total) * 100) : 100,
    estimate_usd: Number(r.estimateUsd),
    cost_usd: Number(r.costUsd),
    message: r.message,
    started_at: r.startedAt?.toISOString() ?? null,
    finished_at: r.finishedAt?.toISOString() ?? null,
  };
}

export async function getRun(actor: Actor, runId: string) {
  const [r] = await actor.db
    .select()
    .from(scoreRuns)
    .where(
      and(eq(scoreRuns.id, uuidOr404(runId, "run")), eq(scoreRuns.workspaceId, actor.workspaceId)),
    );
  if (!r) throw E.notFound("No such scoring run");
  await loadJobFor(actor, r.jobId, "screening.view");
  return describeRun(r);
}
export async function listRuns(actor: Actor, jobId: string, limit = 10) {
  const job = await loadJobFor(actor, jobId, "screening.view");
  const rows = await actor.db
    .select()
    .from(scoreRuns)
    .where(eq(scoreRuns.jobId, job.id))
    .orderBy(desc(scoreRuns.createdAt))
    .limit(limit);
  return rows.map(describeRun);
}
export async function cancelRun(actor: Actor, runId: string) {
  const run = await getRun(actor, runId);
  await loadJobFor(actor, run.job_id, "screening.manage");
  await actor.db
    .update(scoreRuns)
    .set({
      status: "cancelled",
      message: "Stopped by a person. Scores already made are kept.",
      finishedAt: new Date(),
    })
    .where(and(eq(scoreRuns.id, runId), eq(scoreRuns.status, "running")));
  await audit(actor, "screening.run_cancelled", "job", run.job_id, undefined, { run_id: runId });
  return getRun(actor, runId);
}

async function finish(db: Db, runId: string) {
  const [r] = await db
    .update(scoreRuns)
    .set({
      status: sql`case when ${scoreRuns.failedCount} > 0 and ${scoreRuns.doneCount} = 0 then 'failed' else 'done' end`,
      finishedAt: new Date(),
    })
    .where(
      and(
        eq(scoreRuns.id, runId),
        eq(scoreRuns.status, "running"),
        sql`${scoreRuns.doneCount} + ${scoreRuns.failedCount} + ${scoreRuns.skippedCount} >= ${scoreRuns.total}`,
      ),
    )
    .returning();
  if (r) {
    try {
      const { emit } = await import("../webhooks/outbound");
      await emit(db, r.workspaceId, "screening.run_completed", {
        run_id: r.id,
        job_id: r.jobId,
        total: r.total,
        done: r.doneCount,
        failed: r.failedCount,
      });
    } catch {
      /* best effort */
    }
  }
}

/** Queue handler body for one application of a run. Never throws for a normal failure: it is counted. */
export async function processScoreItem(
  db: Db,
  runId: string,
  applicationId: string,
): Promise<{ status: string }> {
  const [run] = await db.select().from(scoreRuns).where(eq(scoreRuns.id, runId));
  if (!run) return { status: "no_run" };
  // Claim the item. A queue job delivered twice (or a retry after a crash that already counted) finds it taken and does nothing,
  // so the counters, the cost and the score are written once per application per run.
  const [claim] = await db
    .insert(scoreRunItems)
    .values({ runId, applicationId, status: "running", attempts: 1, startedAt: new Date() })
    .onConflictDoUpdate({
      target: [scoreRunItems.runId, scoreRunItems.applicationId],
      set: {
        status: "running",
        attempts: sql`${scoreRunItems.attempts} + 1`,
        startedAt: new Date(),
      },
      setWhere: eq(scoreRunItems.status, "pending"),
    })
    .returning({ id: scoreRunItems.id });
  if (!claim) return { status: "duplicate" };
  const closeItem = (status: string, cost = 0, error?: string) =>
    db
      .update(scoreRunItems)
      .set({
        status,
        costUsd: cost.toFixed(6),
        error: error ? error.slice(0, 300) : null,
        finishedAt: new Date(),
      })
      .where(eq(scoreRunItems.id, claim.id));
  if (run.status !== "running") {
    await closeItem("skipped");
    await db
      .update(scoreRuns)
      .set({ skippedCount: sql`${scoreRuns.skippedCount} + 1` })
      .where(eq(scoreRuns.id, runId));
    return { status: "skipped" };
  }
  const [rubricRow] = await db
    .select()
    .from(jobCriteria)
    .where(and(eq(jobCriteria.jobId, run.jobId), eq(jobCriteria.version, run.rubricVersion)));
  if (!rubricRow) {
    await closeItem("failed", 0, "rubric version missing");
    await db
      .update(scoreRuns)
      .set({
        failedCount: sql`${scoreRuns.failedCount} + 1`,
        message: "The rubric version of this run no longer exists.",
      })
      .where(eq(scoreRuns.id, runId));
    await finish(db, runId);
    return { status: "failed" };
  }
  const rubric = rowToRubric(rubricRow);
  try {
    const res = await scoreApplication(
      {
        db,
        workspaceId: run.workspaceId,
        userId: run.createdBy ?? undefined,
        label: `screening run ${run.id.slice(0, 8)}`,
      },
      applicationId,
      { rubric, trigger: "run" },
    );
    await closeItem(res ? (res.cached ? "cached" : "done") : "failed", res?.costUsd ?? 0);
    await db
      .update(scoreRuns)
      .set({
        doneCount: sql`${scoreRuns.doneCount} + ${res ? 1 : 0}`,
        failedCount: sql`${scoreRuns.failedCount} + ${res ? 0 : 1}`,
        cachedCount: sql`${scoreRuns.cachedCount} + ${res?.cached ? 1 : 0}`,
        costUsd: sql`${scoreRuns.costUsd} + ${(res?.costUsd ?? 0).toFixed(6)}::numeric`,
      })
      .where(eq(scoreRuns.id, runId));
    await finish(db, runId);
    return { status: res ? "scored" : "missing" };
  } catch (e) {
    if (e instanceof BudgetExceeded) {
      await closeItem("skipped", 0, "budget");
      await db
        .update(scoreRuns)
        .set({
          status: "budget_stopped",
          message: `${e.message} Scores already made are kept. Start the run again after raising the budget.`,
          finishedAt: new Date(),
          skippedCount: sql`${scoreRuns.skippedCount} + 1`,
        })
        .where(and(eq(scoreRuns.id, runId), eq(scoreRuns.status, "running")));
      return { status: "budget" };
    }
    const msg = e instanceof AiError ? e.message : e instanceof Error ? e.message : String(e);
    log.warn("screening item failed", { runId, applicationId, error: msg.slice(0, 200) });
    await closeItem("failed", 0, msg);
    await db
      .update(scoreRuns)
      .set({
        failedCount: sql`${scoreRuns.failedCount} + 1`,
        message: sql`coalesce(${scoreRuns.message}, ${msg.slice(0, 200)})`,
      })
      .where(eq(scoreRuns.id, runId));
    await finish(db, runId);
    return { status: "failed" };
  }
}
