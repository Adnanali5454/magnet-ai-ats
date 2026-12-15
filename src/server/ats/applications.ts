/** Applications (candidate x job): add, move with stage rules, reject, withdraw, reopen, scorecards, board, SLA nudges. */
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import {
  applicationAssignments,
  applicationEvents,
  applications,
  candidates,
  jobScorecards,
  jobStages,
  jobs,
  rejectionReasons,
  rejections,
  tasks,
  users,
} from "../db/schema";
import type { Db } from "../db/client";
import { MESSAGE_TEMPLATES } from "@/lib/ats";
import { maybeAutoScore } from "../screening/auto";
import { aliasOf, blindedApplications, maskCard } from "../screening/blind";
import { captureDecision } from "../screening/learning";
import { applicationScope, isInternal } from "./access";
import { blindState, outstandingScorecards } from "../interviews/scorecards";
import { cancelOpenInterviewsFor } from "../interviews/service";
import { loadVisibleCandidate } from "./candidates";
import { E, audit, fire, has, need, uuidOr404, type Actor } from "./ctx";

const STALE = "This application was changed by someone else: refresh and try again";
import { loadJob } from "./jobs";
import { encodeCursor } from "../rest/limits";

type AppRow = typeof applications.$inferSelect;
type StageRow = typeof jobStages.$inferSelect;

export function slaState(
  due: Date | null,
  now = new Date(),
): "none" | "ok" | "due_soon" | "overdue" {
  if (!due) return "none";
  const left = due.getTime() - now.getTime();
  return left < 0 ? "overdue" : left < 8 * 3600_000 ? "due_soon" : "ok";
}
const dueFrom = (stage: StageRow | undefined, from = new Date()) =>
  stage?.slaHours ? new Date(from.getTime() + stage.slaHours * 3600_000) : null;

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
  const stages = await actor.db
    .select()
    .from(jobStages)
    .where(eq(jobStages.jobId, a.jobId))
    .orderBy(asc(jobStages.position));
  const [job] = await actor.db.select().from(jobs).where(eq(jobs.id, a.jobId));
  return { a, stages, job };
}

async function event(
  actor: Actor,
  a: Pick<AppRow, "id" | "candidateId" | "jobId">,
  type: string,
  data: Record<string, unknown> = {},
  from?: string | null,
  to?: string | null,
  db: Db = actor.db,
) {
  await db.insert(applicationEvents).values({
    workspaceId: actor.workspaceId,
    candidateId: a.candidateId,
    applicationId: a.id,
    jobId: a.jobId,
    type,
    fromStageId: from ?? null,
    toStageId: to ?? null,
    actorId: actor.userId,
    actorLabel: actor.label,
    data,
  });
  await db
    .update(candidates)
    .set({ lastActivityAt: new Date() })
    .where(eq(candidates.id, a.candidateId));
}

export async function addApplication(
  actor: Actor,
  input: {
    candidateId: string;
    jobId: string;
    answers?: unknown[];
    sourceId?: string | null;
    /** careers site: the tracked link and the readable channel / campaign that go into the webhook payload */
    trackedLinkId?: string | null;
    sourceKey?: string | null;
    campaign?: string | null;
  },
) {
  if (!has(actor, "magnet_admin", "recruiter", "coordinator", "hiring_manager", "agency"))
    throw E.forbidden();
  if (!has(actor, "magnet_admin", "recruiter", "coordinator", "agency"))
    need(actor, "pipeline.move");
  const c = await loadVisibleCandidate(actor, input.candidateId);
  const job = await loadJob(actor, input.jobId);
  if (["closed", "archived"].includes(job.status) || job.isTemplate)
    throw E.conflict("This job is not taking candidates");
  if (has(actor, "agency") && !has(actor, "magnet_admin", "recruiter") && job.status !== "open")
    throw E.conflict("This job is not open");
  const [existing] = await actor.db
    .select()
    .from(applications)
    .where(and(eq(applications.candidateId, c.id), eq(applications.jobId, job.id)));
  if (existing)
    throw Object.assign(
      E.conflict(
        existing.status === "active"
          ? "This candidate is already in this job"
          : `This candidate was ${existing.status} for this job: reopen the application instead`,
      ),
      { details: { application_id: existing.id, status: existing.status } },
    );
  const [first] = await actor.db
    .select()
    .from(jobStages)
    .where(eq(jobStages.jobId, job.id))
    .orderBy(asc(jobStages.position))
    .limit(1);
  if (!first) throw E.conflict("The job has no stages");
  const now = new Date();
  const [a] = await actor.db.transaction(async (tx) => {
    const r = await tx
      .insert(applications)
      .values({
        workspaceId: actor.workspaceId,
        candidateId: c.id,
        jobId: job.id,
        stageId: first.id,
        sourceId: input.sourceId ?? c.sourceId,
        trackedLinkId: input.trackedLinkId ?? null,
        ownerId: job.recruiterId,
        submittedBy: has(actor, "agency") ? actor.userId : null,
        answers: input.answers ?? [],
        appliedAt: now,
        stageEnteredAt: now,
        slaDueAt: dueFrom(first, now),
      })
      .returning();
    await event(
      actor,
      r[0],
      "application_created",
      { job_title: job.title },
      null,
      first.id,
      tx as unknown as Db,
    );
    return r;
  });
  await audit(actor, "application.created", "application", a.id, undefined, {
    candidate_id: c.id,
    job_id: job.id,
  });
  await fire(actor, "application.created", {
    application_id: a.id,
    candidate_id: c.id,
    job_id: job.id,
    stage: first.name,
    source: input.sourceKey ?? null,
    campaign: input.campaign ?? null,
    tracked_link_id: input.trackedLinkId ?? null,
  });
  await maybeAutoScore(actor.db, job.id, a.id);
  return {
    id: a.id,
    candidate_id: c.id,
    job_id: job.id,
    stage_id: first.id,
    stage_name: first.name,
    status: a.status,
  };
}

const hasScorecard = async (db: Db, applicationId: string, stageId: string, since: Date) => {
  const [r] = await db.execute<{ n: number }>(
    sql`select count(*)::int n from application_events where application_id = ${applicationId} and type = 'scorecard_submitted' and (data->>'stage_id') = ${stageId} and created_at >= ${since.toISOString()}::timestamptz`,
  );
  return (r?.n ?? 0) > 0;
};

/** A plain sentence when every seat of the job is already filled, else null. */
async function headcountFull(db: Db, jobId: string, headcount: number): Promise<string | null> {
  const [r] = await db.execute<{ n: number }>(
    sql`select count(*)::int n from applications where job_id = ${jobId} and status = 'hired'`,
  );
  const n = r?.n ?? 0;
  return n >= headcount
    ? `All ${headcount} ${headcount === 1 ? "position is" : "positions are"} already filled for this job. Raise the headcount or undo an earlier hire first.`
    : null;
}

export interface MoveResult {
  id: string;
  ok: boolean;
  dry_run?: boolean;
  error?: string;
  blockers?: string[];
  from?: string | null;
  to?: string;
  status?: string;
}

/** Move one application. Stage rules: a stage that requires a scorecard needs at least one submitted before moving forward (Magnet Admin may override with a reason). */
export async function moveApplication(
  actor: Actor,
  id: string,
  toStageId: string,
  opts: { dryRun?: boolean; override?: string } = {},
): Promise<MoveResult> {
  need(actor, "pipeline.move");
  const { a, stages, job } = await loadApp(actor, id);
  const to = stages.find((s) => s.id === toStageId);
  if (!to) throw E.invalid("That stage is not part of this job");
  if (a.status !== "active") throw E.conflict(`This application is ${a.status}: reopen it first`);
  if (["closed", "archived"].includes(job.status)) throw E.conflict("This job is closed");
  const from = stages.find((s) => s.id === a.stageId);
  if (from?.id === to.id)
    return {
      id: a.id,
      ok: true,
      dry_run: opts.dryRun,
      from: from.name,
      to: to.name,
      status: a.status,
    };
  const blockers: string[] = [];
  if (
    from &&
    to.position > from.position &&
    from.requiresScorecard &&
    !(await hasScorecard(actor.db, a.id, from.id, a.stageEnteredAt))
  )
    blockers.push(`A scorecard is needed for ${from.name} before moving on`);
  if (from && to.position > from.position && from.requiresScorecard) {
    // Phase 3: people who sat on a finished interview at this stage must have submitted theirs
    const owed = await outstandingScorecards(actor.db, a.id, from.id);
    if (owed.length) blockers.push(`Waiting for scorecards from ${owed.join(", ")}`);
  }
  if (from && to.position > from.position) {
    // Phase 3 part B: tests attached to this stage as "finish before moving on" (assessments/stage-rule.ts)
    const { outstandingTests } = await import("../assessments/stage-rule");
    const owedTests = await outstandingTests(actor.db, actor.workspaceId, a.id, a.jobId, from.id);
    for (const n of owedTests) blockers.push(`The test "${n}" is not finished for ${from.name}`);
  }
  if (blockers.length && opts.override && has(actor, "magnet_admin")) {
    await audit(actor, "application.stage_rule_override", "application", a.id, undefined, {
      blockers,
      reason: opts.override,
    });
  } else if (blockers.length) {
    if (opts.dryRun)
      return { id: a.id, ok: false, dry_run: true, blockers, from: from?.name, to: to.name };
    throw Object.assign(E.conflict(blockers[0]), { details: { blockers } });
  }
  const hired = to.kind === "hired";
  if (hired && opts.dryRun) {
    const full = await headcountFull(actor.db, job.id, job.headcount);
    if (full)
      return {
        id: a.id,
        ok: false,
        dry_run: true,
        blockers: [full],
        from: from?.name,
        to: to.name,
      };
  }
  if (opts.dryRun) return { id: a.id, ok: true, dry_run: true, from: from?.name, to: to.name };
  const now = new Date();
  await actor.db.transaction(async (tx) => {
    if (hired) {
      // serialise hires of one job: lock the job row, then count (two people cannot take the last seat together)
      await tx.execute(sql`select 1 from jobs where id = ${job.id} for update`);
      const full = await headcountFull(tx as unknown as Db, job.id, job.headcount);
      if (full) throw E.conflict(full);
    }
    const done = await tx
      .update(applications)
      .set({
        stageId: to.id,
        stageEnteredAt: now,
        slaDueAt: dueFrom(to, now),
        status: hired ? "hired" : "active",
        lastActivityAt: now,
      })
      .where(
        and(
          eq(applications.id, a.id),
          eq(applications.status, "active"),
          a.stageId ? eq(applications.stageId, a.stageId) : sql`${applications.stageId} is null`,
        ),
      )
      .returning({ id: applications.id });
    if (!done.length) throw E.conflict(STALE);
    await event(
      actor,
      a,
      "stage_changed",
      { from: from?.name ?? null, to: to.name, override: opts.override ?? undefined },
      from?.id,
      to.id,
      tx as unknown as Db,
    );
  });
  await audit(
    actor,
    "application.stage_changed",
    "application",
    a.id,
    { stage: from?.name },
    { stage: to.name },
  );
  await fire(actor, "application.stage_changed", {
    application_id: a.id,
    candidate_id: a.candidateId,
    job_id: a.jobId,
    from: from?.name ?? null,
    to: to.name,
  });
  {
    const { onStageEntered } = await import("../assessments/stage-rule");
    await onStageEntered(actor, a.id, a.jobId, to.id);
  }
  try {
    // message sequences: stop the ones that end on a stage change, start the ones triggered by this stage
    const { onStageChanged } = await import("../comms/sequences");
    await onStageChanged(actor.db, actor.workspaceId, {
      applicationId: a.id,
      candidateId: a.candidateId,
      jobId: a.jobId,
      stageId: to.id,
      stageName: to.name,
      stageKind: to.kind,
    });
  } catch {
    /* a sequence problem never blocks a stage move */
  }
  if (from && to.position > from.position)
    await captureDecision(actor.db, {
      workspaceId: actor.workspaceId,
      applicationId: a.id,
      jobId: a.jobId,
      decision: "advanced",
      userId: actor.userId,
    });
  if (hired) await cancelOpenInterviewsFor(actor, a.id, "hired");
  if (hired)
    await fire(actor, "candidate.hired", {
      application_id: a.id,
      candidate_id: a.candidateId,
      job_id: a.jobId,
    });
  return { id: a.id, ok: true, from: from?.name, to: to.name, status: hired ? "hired" : "active" };
}

export async function bulkMove(
  actor: Actor,
  ids: string[],
  toStageId: string,
  opts: { dryRun?: boolean } = {},
) {
  const list = z.array(z.string()).min(1).max(500).parse(ids);
  const results: MoveResult[] = [];
  for (const id of list) {
    try {
      results.push(await moveApplication(actor, id, toStageId, opts));
    } catch (e) {
      results.push({ id, ok: false, error: (e as Error).message, dry_run: opts.dryRun });
    }
  }
  return {
    results,
    moved: results.filter((r) => r.ok).length,
    failed: results.filter((r) => !r.ok).length,
  };
}

export async function listReasons(actor: Actor, kind?: "reject" | "withdraw") {
  return actor.db
    .select({
      id: rejectionReasons.id,
      key: rejectionReasons.key,
      label: rejectionReasons.label,
      kind: rejectionReasons.kind,
    })
    .from(rejectionReasons)
    .where(
      and(
        eq(rejectionReasons.workspaceId, actor.workspaceId),
        eq(rejectionReasons.active, true),
        kind ? eq(rejectionReasons.kind, kind) : undefined,
      ),
    )
    .orderBy(asc(rejectionReasons.position));
}

export interface CloseInput {
  reasonId: string;
  note?: string;
  template?: string;
}

async function closeApplication(
  actor: Actor,
  id: string,
  kind: "reject" | "withdraw",
  input: CloseInput,
  dryRun?: boolean,
) {
  need(actor, "pipeline.move");
  const { a, stages, job } = await loadApp(actor, id);
  if (a.status !== "active") throw E.conflict(`This application is already ${a.status}`);
  const [reason] = await actor.db
    .select()
    .from(rejectionReasons)
    .where(
      and(
        eq(rejectionReasons.id, uuidOr404(input.reasonId, "reason")),
        eq(rejectionReasons.workspaceId, actor.workspaceId),
        eq(rejectionReasons.kind, kind),
      ),
    );
  if (!reason) throw E.invalid(`Choose a ${kind === "reject" ? "rejection" : "withdraw"} reason`);
  const tpl = MESSAGE_TEMPLATES.find((t) => t.key === (input.template ?? "none"));
  if (!tpl) throw E.invalid("Unknown message template");
  const from = stages.find((s) => s.id === a.stageId);
  if (dryRun)
    return {
      id: a.id,
      ok: true,
      dry_run: true,
      would: `${kind} at ${from?.name ?? "?"} because: ${reason.label}`,
      message: tpl.key,
    };
  const [cand] = await actor.db
    .select({ name: candidates.fullName })
    .from(candidates)
    .where(eq(candidates.id, a.candidateId));
  const message =
    tpl.key === "none"
      ? null
      : {
          template: tpl.key,
          subject: tpl.subject.replace("{{job}}", job.title),
          body: tpl.body
            .replace(/\{\{job\}\}/g, job.title)
            .replace(/\{\{first_name\}\}/g, (cand?.name ?? "").split(" ")[0]),
          sent: false,
        };
  const status = kind === "reject" ? "rejected" : "withdrawn";
  await actor.db.transaction(async (tx) => {
    const done = await tx
      .update(applications)
      .set({ status, lastActivityAt: new Date(), slaDueAt: null })
      .where(and(eq(applications.id, a.id), eq(applications.status, "active")))
      .returning({ id: applications.id });
    if (!done.length) throw E.conflict(STALE);
    await tx.insert(rejections).values({
      workspaceId: actor.workspaceId,
      applicationId: a.id,
      reasonId: reason.id,
      kind,
      fromStageId: a.stageId,
      note: input.note,
      message,
      actorId: actor.userId,
    });
    await event(
      actor,
      a,
      status,
      {
        reason: reason.label,
        reason_key: reason.key,
        stage: from?.name,
        note: input.note,
        message_template: message?.template,
      },
      a.stageId,
      null,
      tx as unknown as Db,
    );
  });
  await audit(
    actor,
    `application.${status}`,
    "application",
    a.id,
    { status: a.status },
    { status, reason: reason.key },
  );
  await fire(actor, `application.${kind === "reject" ? "rejected" : "withdrawn"}`, {
    application_id: a.id,
    candidate_id: a.candidateId,
    job_id: a.jobId,
    reason: reason.key,
  });
  await cancelOpenInterviewsFor(actor, a.id, status);
  if (kind === "reject")
    await captureDecision(actor.db, {
      workspaceId: actor.workspaceId,
      applicationId: a.id,
      jobId: a.jobId,
      decision: "rejected",
      userId: actor.userId,
    });
  return { id: a.id, ok: true, status, message_stub: message };
}
export const rejectApplication = (actor: Actor, id: string, input: CloseInput, dryRun?: boolean) =>
  closeApplication(actor, id, "reject", input, dryRun);
export const withdrawApplication = (
  actor: Actor,
  id: string,
  input: CloseInput,
  dryRun?: boolean,
) => closeApplication(actor, id, "withdraw", input, dryRun);

export async function bulkReject(actor: Actor, ids: string[], input: CloseInput, dryRun?: boolean) {
  const list = z.array(z.string()).min(1).max(500).parse(ids);
  const results: Record<string, unknown>[] = [];
  for (const id of list) {
    try {
      results.push(await rejectApplication(actor, id, input, dryRun));
    } catch (e) {
      results.push({ id, ok: false, error: (e as Error).message });
    }
  }
  return {
    results,
    rejected: results.filter((r) => r.ok).length,
    failed: results.filter((r) => !r.ok).length,
    dry_run: !!dryRun,
  };
}

export async function reopenApplication(
  actor: Actor,
  id: string,
  opts: { stageId?: string; dryRun?: boolean; reason?: string } = {},
) {
  need(actor, "pipeline.move");
  const { a, stages, job } = await loadApp(actor, id);
  if (a.status === "hired") {
    // undo a hire: Magnet Admin only, with a written reason, audited
    if (!has(actor, "magnet_admin", "recruiter"))
      throw E.forbidden("Only a recruiter or Magnet Admin can undo a hire");
    if (!opts.reason?.trim()) throw E.invalid("Say why the hire is being undone");
  } else if (!["rejected", "withdrawn"].includes(a.status))
    throw E.conflict("Only a rejected, withdrawn or hired application can be reopened");
  if (["closed", "archived"].includes(job.status)) throw E.conflict("Reopen the job first");
  const [last] = await actor.db
    .select()
    .from(rejections)
    .where(eq(rejections.applicationId, a.id))
    .orderBy(desc(rejections.createdAt))
    .limit(1);
  const lastOpen = [...stages].reverse().find((s) => s.kind !== "hired") ?? stages[0];
  const wanted = opts.stageId ?? (a.status === "hired" ? lastOpen.id : last?.fromStageId);
  if (opts.stageId && !stages.some((s) => s.id === opts.stageId))
    throw E.invalid("That stage is not part of this job");
  const target = stages.find((s) => s.id === wanted) ?? stages[0];
  if (a.status === "hired" && target.kind === "hired")
    throw E.invalid("Choose a stage before Hired");
  if (opts.dryRun) return { id: a.id, ok: true, dry_run: true, would: `reopen at ${target.name}` };
  const now = new Date();
  await actor.db.transaction(async (tx) => {
    const done = await tx
      .update(applications)
      .set({
        status: "active",
        stageId: target.id,
        stageEnteredAt: now,
        slaDueAt: dueFrom(target, now),
        lastActivityAt: now,
      })
      .where(and(eq(applications.id, a.id), eq(applications.status, a.status)))
      .returning({ id: applications.id });
    if (!done.length) throw E.conflict(STALE);
    if (last && !last.reopenedAt)
      await tx
        .update(rejections)
        .set({ reopenedAt: now, reopenedBy: actor.userId })
        .where(eq(rejections.id, last.id));
    await event(
      actor,
      a,
      "reopened",
      { stage: target.name, from_status: a.status, reason: opts.reason },
      null,
      target.id,
      tx as unknown as Db,
    );
  });
  await audit(
    actor,
    "application.reopened",
    "application",
    a.id,
    { status: a.status },
    { status: "active", stage: target.name, reason: opts.reason },
  );
  await fire(actor, "application.reopened", {
    application_id: a.id,
    candidate_id: a.candidateId,
    job_id: a.jobId,
  });
  return { id: a.id, ok: true, status: "active", stage_name: target.name };
}

export const ScorecardInput = z.object({
  stageId: z.string().uuid().optional(),
  ratings: z
    .array(
      z.object({
        key: z.string().max(40),
        score: z.number().int().min(1).max(5),
        comment: z.string().max(1000).optional(),
      }),
    )
    .min(1)
    .max(20),
  recommendation: z.enum(["strong_yes", "yes", "no", "strong_no"]),
  comment: z.string().max(4000).optional(),
});

/** Interviewers (assigned only), recruiters, hiring managers and admins can submit a scorecard for the current stage. */
export async function submitScorecard(
  actor: Actor,
  id: string,
  raw: z.input<typeof ScorecardInput>,
) {
  if (!has(actor, "magnet_admin", "recruiter", "hiring_manager", "interviewer"))
    throw E.forbidden();
  const input = ScorecardInput.parse(raw);
  const { a, stages } = await loadApp(actor, id);
  if (a.status !== "active") throw E.conflict(`This application is ${a.status}`);
  const stage = stages.find((s) => s.id === (input.stageId ?? a.stageId));
  if (!stage) throw E.invalid("No such stage");
  if (stage.id !== a.stageId) throw E.conflict("A scorecard is for the stage the person is in now");
  const [card] = await actor.db
    .select()
    .from(jobScorecards)
    .where(eq(jobScorecards.stageId, stage.id));
  if (!card) throw E.invalid(`${stage.name} has no scorecard: add one to the job first`);
  const keys = new Set((card.criteria as { key: string }[]).map((c) => c.key));
  const bad = input.ratings.filter((r) => !keys.has(r.key));
  if (bad.length) throw E.invalid(`Not on this scorecard: ${bad.map((b) => b.key).join(", ")}`);
  const missing = [...keys].filter((k) => !input.ratings.some((r) => r.key === k));
  if (missing.length) throw E.invalid(`Rate every criterion: missing ${missing.join(", ")}`);
  await event(actor, a, "scorecard_submitted", {
    stage_id: stage.id,
    stage: stage.name,
    ratings: input.ratings,
    recommendation: input.recommendation,
    comment: input.comment,
  });
  await audit(actor, "scorecard.submitted", "application", a.id, undefined, {
    stage: stage.name,
    recommendation: input.recommendation,
  });
  await fire(actor, "scorecard.submitted", {
    application_id: a.id,
    candidate_id: a.candidateId,
    job_id: a.jobId,
    stage: stage.name,
  });
  return { ok: true, stage: stage.name };
}

export async function assignApplication(actor: Actor, id: string, userId: string, on = true) {
  need(actor, "pipeline.move");
  const { a } = await loadApp(actor, id);
  if (on)
    await actor.db
      .insert(applicationAssignments)
      .values({ workspaceId: actor.workspaceId, applicationId: a.id, userId, role: "interviewer" })
      .onConflictDoNothing();
  else
    await actor.db
      .delete(applicationAssignments)
      .where(
        and(
          eq(applicationAssignments.applicationId, a.id),
          eq(applicationAssignments.userId, userId),
        ),
      );
  await event(actor, a, on ? "assigned" : "unassigned", { user_id: userId });
  await audit(
    actor,
    on ? "application.assigned" : "application.unassigned",
    "application",
    a.id,
    undefined,
    { user_id: userId },
  );
  return { ok: true };
}

export interface AppFilters {
  jobId?: string;
  stageId?: string;
  candidateId?: string;
  status?: string; // active | rejected | withdrawn | hired | all
  q?: string;
  minScore?: number;
  source?: string;
  tag?: string;
  limit?: number;
  afterId?: string | null;
}

/** One query for board, table and REST list: application + candidate card fields, role rules applied. */
export async function queryApplications(actor: Actor, f: AppFilters) {
  need(actor, "jobs.view");
  const internal = isInternal(actor);
  const conds = [sql`ap.workspace_id = ${actor.workspaceId}`];
  const scope = applicationScope(actor, "ap");
  if (scope) conds.push(scope);
  if (f.jobId) conds.push(sql`ap.job_id = ${uuidOr404(f.jobId, "job")}`);
  if (f.stageId) conds.push(sql`ap.stage_id = ${f.stageId}`);
  if (f.candidateId) conds.push(sql`ap.candidate_id = ${f.candidateId}`);
  if (f.status && f.status !== "all") conds.push(sql`ap.status = ${f.status}`);
  if (f.afterId) conds.push(sql`ap.id < ${f.afterId}`);
  if (f.q?.trim())
    conds.push(
      sql`((not j.blind_mode or exists (select 1 from blind_reveals br where br.application_id = ap.id and br.user_id = ${actor.userId ?? "00000000-0000-0000-0000-000000000000"}::uuid)) and (c.full_name ilike ${"%" + f.q.trim().replace(/[%_\\]/g, "") + "%"} or to_tsvector('simple', c.search_text) @@ websearch_to_tsquery('simple', ${f.q.trim()})))`,
    );
  if (f.minScore != null && internal) conds.push(sql`ap.match_score >= ${f.minScore}`);
  if (f.source && internal) conds.push(sql`s.key = ${f.source}`);
  if (f.tag && internal)
    conds.push(
      sql`exists (select 1 from candidate_tags ct join tags t on t.id = ct.tag_id where ct.candidate_id = c.id and t.name = ${f.tag.toLowerCase()})`,
    );
  const rows = await actor.db.execute<Record<string, unknown>>(sql`
    select ap.id, ap.candidate_id, ap.job_id, ap.stage_id, ap.status, ap.match_score, ap.knocked_out, ap.applied_at, ap.stage_entered_at, ap.sla_due_at, ap.owner_id,
      c.full_name, c.headline, c.current_company, c.current_title, c.city, c.total_experience_months, c.notice_period_days, c.skills,
      s.name as source_name, s.key as source_key, j.title as job_title,
      (select coalesce(array_agg(t.name order by t.name), '{}') from candidate_tags ct join tags t on t.id = ct.tag_id where ct.candidate_id = c.id) as tag_names
    from applications ap
    join candidates c on c.id = ap.candidate_id
    join jobs j on j.id = ap.job_id
    left join sources s on s.id = ap.source_id
    where ${sql.join(conds, sql` and `)}
    order by ap.id desc
    limit ${Math.min(f.limit ?? 5000, 5000) + 1}`);
  const limit = Math.min(f.limit ?? 5000, 5000);
  const all = [...rows];
  const page = all.slice(0, limit);
  const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
  const blind = await blindedApplications(
    actor.db,
    actor,
    page.map((r) => r.id as string),
  );
  return {
    data: page.map((r) =>
      blindCard(blind, r.id as string, {
        id: r.id as string,
        candidate_id: r.candidate_id as string,
        job_id: r.job_id as string,
        job_title: r.job_title as string,
        stage_id: r.stage_id as string | null,
        status: r.status as string,
        full_name: r.full_name as string,
        headline: r.headline as string | null,
        current_company: r.current_company as string | null,
        current_title: r.current_title as string | null,
        city: r.city as string | null,
        total_experience_months: r.total_experience_months as number | null,
        skills: (r.skills as string[]).slice(0, 6),
        applied_at: iso(r.applied_at),
        stage_entered_at: iso(r.stage_entered_at),
        sla_due_at: iso(r.sla_due_at),
        sla_state:
          r.status === "active"
            ? slaState(r.sla_due_at ? new Date(r.sla_due_at as string) : null)
            : "none",
        ...(internal
          ? {
              match_score: r.match_score == null ? null : Number(r.match_score),
              knocked_out: r.knocked_out as boolean,
              source: r.source_name as string | null,
              tags: r.tag_names as string[],
              notice_period_days: r.notice_period_days as number | null,
              owner_id: r.owner_id as string | null,
            }
          : {}),
      }),
    ),
    next_cursor: all.length > limit ? encodeCursor(page[page.length - 1].id as string) : null,
  };
}
/** Blind mode: identity fields of a blinded application become an alias. Applied to the one card shape the board, table and REST list share. */
function blindCard<T extends { full_name: string; headline: string | null; city: string | null }>(
  blind: Set<string>,
  id: string,
  card: T,
): T & { blinded?: boolean } {
  return blind.has(id) ? (maskCard(card, aliasOf(id)) as never) : card;
}
export type AppCard = Awaited<ReturnType<typeof queryApplications>>["data"][number];

/** Everything the board and the table need for one job in one call (capped at 5,000 cards). */
export async function pipelineForJob(actor: Actor, jobId: string, opts: { status?: string } = {}) {
  const job = await loadJob(actor, jobId);
  const stages = await actor.db
    .select()
    .from(jobStages)
    .where(eq(jobStages.jobId, job.id))
    .orderBy(asc(jobStages.position));
  const scorecards = await actor.db
    .select({ stageId: jobScorecards.stageId, criteria: jobScorecards.criteria })
    .from(jobScorecards)
    .where(eq(jobScorecards.jobId, job.id));
  const { data, next_cursor } = await queryApplications(actor, {
    jobId: job.id,
    status: opts.status ?? "active",
    limit: 5000,
  });
  const counts = new Map<string, number>();
  for (const c of data) if (c.stage_id) counts.set(c.stage_id, (counts.get(c.stage_id) ?? 0) + 1);
  return {
    job: { id: job.id, code: job.code, title: job.title, status: job.status },
    stages: stages.map((s) => ({
      id: s.id,
      name: s.name,
      position: s.position,
      kind: s.kind,
      sla_hours: s.slaHours,
      requires_scorecard: s.requiresScorecard,
      count: counts.get(s.id) ?? 0,
      scorecard: (scorecards.find((c) => c.stageId === s.id)?.criteria as unknown[]) ?? null,
    })),
    cards: data,
    truncated: next_cursor !== null,
  };
}

export async function applicationTimeline(actor: Actor, candidateId: string) {
  await loadVisibleCandidate(actor, candidateId);
  const internal = isInternal(actor);
  const scope = applicationScope(actor, "ap");
  const rows = await actor.db.execute<Record<string, unknown>>(sql`
    select e.id, e.type, e.created_at, e.data, e.actor_label, u.name as actor_name, j.title as job_title, e.application_id
    from application_events e
    left join users u on u.id = e.actor_id
    left join jobs j on j.id = e.job_id
    left join applications ap on ap.id = e.application_id
    where e.candidate_id = ${candidateId} and e.workspace_id = ${actor.workspaceId}
      and (e.application_id is null or ${scope ?? sql`true`})
    order by e.created_at desc, e.id desc limit 300`);
  // Blind until submit: scorecard events never expose ratings, comments or recommendations of an interview
  // (rows written before this rule are stripped here), and a panelist who has not yet submitted does not see them at all.
  const cardIvIds = [
    ...new Set(
      [...rows]
        .filter((r) => r.type === "scorecard_submitted")
        .map((r) => (r.data as { interview_id?: string } | null)?.interview_id)
        .filter((x): x is string => !!x),
    ),
  ];
  const blind = await blindState(actor.db, actor, cardIvIds);
  const clean = (r: Record<string, unknown>) => {
    if (r.type !== "scorecard_submitted") return r.data;
    const d = (r.data ?? {}) as Record<string, unknown>;
    if (!d.interview_id) return d;
    return {
      interview_id: d.interview_id,
      stage_id: d.stage_id,
      stage: d.stage,
      recommender: d.recommender ?? r.actor_name ?? r.actor_label ?? null,
    };
  };
  return [...rows]
    .filter((r) => {
      if (
        !internal &&
        !["stage_changed", "application_created", "scorecard_submitted"].includes(r.type as string)
      )
        return false;
      if (r.type !== "scorecard_submitted") return true;
      const ivId = (r.data as { interview_id?: string } | null)?.interview_id;
      return !(ivId && blind.has(ivId) && !blind.get(ivId));
    })
    .map((r) => ({
      id: r.id as string,
      type: r.type as string,
      at: new Date(r.created_at as string).toISOString(),
      actor: (r.actor_name as string | null) ?? (r.actor_label as string | null),
      job_title: r.job_title as string | null,
      application_id: r.application_id as string | null,
      data: internal
        ? clean(r)
        : {
            stage:
              (r.data as { to?: string; stage?: string }).to ??
              (r.data as { stage?: string }).stage,
          },
    }));
}

/** SLA nudges as data: one open task per application and stage that has passed its SLA. Called by the scheduled job. */
export async function createSlaNudges(db: Db, workspaceId: string, now = new Date()) {
  const rows = await db.execute<{
    id: string;
    stage_id: string;
    candidate_id: string;
    job_id: string;
    owner: string | null;
    full_name: string;
    stage_name: string;
    job_title: string;
  }>(sql`
    select ap.id, ap.stage_id, ap.candidate_id, ap.job_id, coalesce(ap.owner_id, j.recruiter_id) owner, c.full_name, s.name stage_name, j.title job_title
    from applications ap join jobs j on j.id = ap.job_id join candidates c on c.id = ap.candidate_id join job_stages s on s.id = ap.stage_id
    where ap.workspace_id = ${workspaceId} and ap.status = 'active' and ap.sla_due_at is not null and ap.sla_due_at < ${now.toISOString()}::timestamptz and j.status = 'open'
    limit 2000`);
  let created = 0;
  // stored text is read by other people: a blind job's candidates show as the alias for everyone
  const blindApps = await blindedApplications(
    db,
    { userId: null },
    [...rows].map((r) => r.id),
  );
  for (const r of rows) {
    const res = await db
      .insert(tasks)
      .values({
        workspaceId,
        kind: "sla_nudge",
        title: `${blindApps.has(r.id) ? aliasOf(r.id) : r.full_name} has waited too long in ${r.stage_name} (${r.job_title})`,
        applicationId: r.id,
        candidateId: r.candidate_id,
        jobId: r.job_id,
        assigneeId: r.owner,
        dueAt: now,
        dedupeKey: `sla:${r.id}:${r.stage_id}`,
      })
      .onConflictDoNothing()
      .returning({ id: tasks.id });
    created += res.length;
  }
  return created;
}

export async function usersByIds(db: Db, ids: string[]) {
  if (!ids.length) return new Map<string, string>();
  const rows = await db
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(inArray(users.id, ids));
  return new Map(rows.map((r) => [r.id, r.name]));
}
