/**
 * Approving a rubric version: the one step that makes it active. Only a person does this. A version drafted by AI can only be approved from
 * the web app session. After approval: weights-only changes recompute every score instantly from stored evidence (no model call); a change
 * to criteria or knock-outs marks scores out of date and, when the job's "score new applicants" switch is on, starts a re-score within the
 * budget. The fairness promotion check is attached to the result (report only unless fairness.enforce is on).
 */
import { and, eq } from "drizzle-orm";
import { jobCriteria } from "../db/schema";
import { E, audit, fire, type Actor } from "../ats/ctx";
import { listVersions, loadJobFor, rowToRubric, activeOf } from "./rubric";
import { promotionCheck } from "./fairness";
import { reweighJob } from "./score";
import { estimateRun, startRun } from "./runs";
import type { Rubric } from "@/lib/screening";

export function diffRubric(a: Rubric | null, b: Rubric) {
  if (!a)
    return {
      first: true,
      weightsOnly: false,
      criteriaChanged: true,
      knockoutsChanged: true,
      unchanged: false,
    };
  const sig = (r: Rubric) =>
    JSON.stringify(
      r.criteria.map((c) => [c.key, c.label, c.description ?? "", (c.keywords ?? []).join("|")]),
    );
  const criteriaChanged = sig(a) !== sig(b);
  const knockoutsChanged =
    JSON.stringify(a.knockouts) !== JSON.stringify(b.knockouts) ||
    JSON.stringify(a.redFlags) !== JSON.stringify(b.redFlags) ||
    a.evidenceRules !== b.evidenceRules;
  const weightsChanged =
    JSON.stringify(a.criteria.map((c) => c.weight)) !==
    JSON.stringify(b.criteria.map((c) => c.weight));
  return {
    first: false,
    criteriaChanged,
    knockoutsChanged,
    weightsOnly: !criteriaChanged && !knockoutsChanged && weightsChanged,
    unchanged: !criteriaChanged && !knockoutsChanged && !weightsChanged,
  };
}

export async function approveRubric(
  actor: Actor,
  jobId: string,
  version: number,
  opts: { viaSession?: boolean; dryRun?: boolean } = {},
) {
  const job = await loadJobFor(actor, jobId, "screening.manage");
  const rows = await listVersions(actor.db, job.id);
  const row = rows.find((r) => r.version === version);
  if (!row) throw E.notFound("No such rubric version");
  if (row.approvedAt) throw E.conflict("This version is already approved");
  if (!opts.viaSession && !opts.dryRun)
    throw E.forbidden(
      "A rubric must be reviewed and approved in the Magnet web app by a person, not through an API key or an agent.",
    );
  const prevRow = activeOf(rows);
  const prev = prevRow ? rowToRubric(prevRow) : null;
  const next = rowToRubric(row);
  const diff = diffRubric(prev, next);
  const fairness = await promotionCheck(actor.db, actor.workspaceId, job.id, prev, next);
  if (fairness.blocked) throw Object.assign(E.conflict(fairness.reason), { details: { fairness } });
  if (opts.dryRun)
    return {
      dry_run: true,
      would:
        "Approve this version and make it the one used for scoring (a person must do this in the web app)",
      diff,
      fairness,
    };
  await actor.db
    .update(jobCriteria)
    .set({
      approvedBy: actor.userId,
      approvedAt: new Date(),
      aiOrigin: false,
      fairnessCheck: fairness,
    })
    .where(and(eq(jobCriteria.id, row.id)));
  await audit(actor, "rubric.approved", "job", job.id, undefined, {
    version,
    ai_drafted: row.aiOrigin,
    diff,
    fairness_widens_gap: fairness.widens_gap,
  });
  await fire(actor, "rubric.approved", { job_id: job.id, version, ai_drafted: row.aiOrigin });
  let rescored: Record<string, unknown> = { reweighed: 0 };
  const ctx = {
    db: actor.db,
    workspaceId: actor.workspaceId,
    userId: actor.userId ?? undefined,
    label: actor.label,
  };
  if (prev && (diff.weightsOnly || diff.unchanged)) {
    rescored = { reweighed: await reweighJob(ctx, job.id, next, prev.version) };
  } else if (prev) {
    rescored = {
      stale: true,
      message: "Criteria changed, so earlier scores are out of date. Re-score to refresh them.",
    };
    if (job.autoScoreNew) {
      try {
        const est = await estimateRun(actor, job.id, { scope: "stale" });
        if (est.ids.length && !est.over_budget) {
          const run = await startRun(
            actor,
            job.id,
            { scope: "stale", confirm: true },
            "rubric_change",
          );
          rescored = { ...rescored, run };
        } else if (est.over_budget) rescored = { ...rescored, message: est.message };
      } catch {
        /* the person can start the re-score by hand */
      }
    }
  }
  return { version, approved: true, diff, fairness, rescored };
}
