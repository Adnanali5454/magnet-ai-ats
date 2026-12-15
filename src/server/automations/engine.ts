/**
 * The run engine. A run is a durable cursor over a published graph. `executeRun` takes a lease on the run, walks ready nodes one at a time
 * and writes the cursor after each one, so a worker that dies mid run loses at most the node it was on; the one minute sweep finds the
 * expired lease and the next worker continues. Side effects are protected by the effect ledger (effects.ts), never by hoping a node runs once.
 * Every node writes a step row (input, output, error, timing). Waits and approvals park the run without holding a worker.
 */
import { and, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import {
  applications,
  automationRuns,
  automationRunSteps,
  automationSettings,
  automationVersions,
  automationWorkflows,
  candidates,
  jobStages,
  jobs,
  sources,
} from "../db/schema";
import { AtsError } from "../ats/ctx";
import { emit } from "../webhooks/outbound";
import { evalConditions, getPath, redact, resolveValue, type Ctx } from "./context";
import { EXECUTORS } from "./actions";
import {
  normaliseSettings,
  nodeData,
  outgoing,
  type GNode,
  type Graph,
  type WorkflowSettings,
} from "./graph";
import {
  automationScope,
  LEASE_MS,
  StepError,
  type Cursor,
  type StepCtx,
  type StepResult,
} from "./types";
import { systemActor } from "../offers/common";
import { waitUntil } from "./time";

type Run = typeof automationRuns.$inferSelect;
type Wf = typeof automationWorkflows.$inferSelect;

const RETRY_BASE_MS = Number(process.env.MAGNET_AUTOMATION_RETRY_BASE_MS ?? 30_000);
const backoff = (attempt: number) => Math.min(RETRY_BASE_MS * 2 ** (attempt - 1), 3_600_000);

const workerId = () => `w${process.pid}-${Math.random().toString(36).slice(2, 8)}`;

export async function loadContext(db: Db, run: Run, cursor: Cursor): Promise<Ctx> {
  const ctx: Ctx = {
    trigger: run.input ?? {},
    vars: cursor.vars,
    steps: cursor.outputs,
    run: { id: run.id, mode: run.mode },
    now: new Date().toISOString(),
  };
  let candidateId = run.candidateId;
  if (run.subjectType === "application" && run.subjectId) {
    const [a] = await db
      .select({
        id: applications.id,
        status: applications.status,
        score: applications.matchScore,
        appliedAt: applications.appliedAt,
        jobId: applications.jobId,
        candidateId: applications.candidateId,
        stage: jobStages.name,
        stageKind: jobStages.kind,
        jobTitle: jobs.title,
        jobStatus: jobs.status,
      })
      .from(applications)
      .leftJoin(jobStages, eq(jobStages.id, applications.stageId))
      .leftJoin(jobs, eq(jobs.id, applications.jobId))
      .where(
        and(eq(applications.id, run.subjectId), eq(applications.workspaceId, run.workspaceId)),
      );
    if (a) {
      candidateId = a.candidateId;
      ctx.application = {
        id: a.id,
        status: a.status,
        stage: a.stage,
        stage_kind: a.stageKind,
        score: a.score === null ? null : Number(a.score),
        applied_at: a.appliedAt.toISOString(),
        job_id: a.jobId,
      };
      ctx.job = { id: a.jobId, title: a.jobTitle, status: a.jobStatus };
    }
  }
  if (candidateId) {
    const [c] = await db
      .select({
        id: candidates.id,
        name: candidates.fullName,
        headline: candidates.headline,
        city: candidates.city,
        status: candidates.status,
        skills: candidates.skills,
        months: candidates.totalExperienceMonths,
        source: sources.name,
        sourceKey: sources.key,
      })
      .from(candidates)
      .leftJoin(sources, eq(sources.id, candidates.sourceId))
      .where(and(eq(candidates.id, candidateId), eq(candidates.workspaceId, run.workspaceId)));
    if (c)
      ctx.candidate = {
        id: c.id,
        name: c.name,
        first_name: c.name.split(" ")[0] || c.name,
        headline: c.headline,
        city: c.city,
        status: c.status,
        skills: c.skills,
        experience_months: c.months,
        source: c.source,
        source_key: c.sourceKey,
      };
  }
  return ctx;
}

function advance(g: Graph, cur: Cursor, n: GNode, handle?: string) {
  cur.done[n.id] = true;
  for (const e of outgoing(g, n.id)) {
    if (handle !== undefined && (e.handle ?? "") !== handle) continue;
    if (!cur.done[e.target] && !cur.ready.includes(e.target)) cur.ready.push(e.target);
  }
}

async function setRun(
  db: Db,
  run: Run,
  patch: Partial<typeof automationRuns.$inferInsert>,
  cursor?: Cursor,
) {
  const rows = await db
    .update(automationRuns)
    .set({ ...patch, ...(cursor ? { cursor: cursor as never } : {}) })
    .where(and(eq(automationRuns.id, run.id), eq(automationRuns.leasedBy, run.leasedBy ?? "")))
    .returning({ id: automationRuns.id });
  return rows.length > 0;
}

async function runEvent(
  db: Db,
  run: Run,
  wf: Wf,
  type: "workflow.run_completed" | "workflow.run_failed",
  extra: object,
) {
  if (run.mode !== "live") return;
  try {
    await emit(db, run.workspaceId, type, {
      run_id: run.id,
      workflow_id: wf.id,
      workflow_name: wf.name,
      ...extra,
    });
  } catch {
    /* never block a run on a webhook */
  }
}

export interface ExecResult {
  status: string;
  steps: number;
}

/** Work a run until it finishes, waits, needs a person, or has to retry. Safe to call twice at once: only one caller gets the lease. */
export async function executeRun(
  db: Db,
  runId: string,
  opts: { now?: Date; worker?: string } = {},
): Promise<ExecResult> {
  const now = opts.now ?? new Date();
  const worker = opts.worker ?? workerId();
  const claimed = await db
    .update(automationRuns)
    .set({
      status: "running",
      leaseUntil: new Date(now.getTime() + LEASE_MS),
      leasedBy: worker,
      startedAt: sql`coalesce(${automationRuns.startedAt}, ${now.toISOString()}::timestamptz)`,
      resumeAt: null,
    })
    .where(
      and(
        eq(automationRuns.id, runId),
        or(
          and(
            inArray(automationRuns.status, ["queued", "retrying", "waiting"]),
            or(isNull(automationRuns.resumeAt), lte(automationRuns.resumeAt, now)),
          ),
          and(eq(automationRuns.status, "running"), lte(automationRuns.leaseUntil, now)),
        ),
      ),
    )
    .returning();
  if (!claimed.length) return { status: "not_claimed", steps: 0 };
  const run = claimed[0];
  // a step left "running" belongs to a worker that died: mark it so the log tells the truth
  await db
    .update(automationRunSteps)
    .set({
      status: "interrupted",
      finishedAt: now,
      error: "The worker stopped during this step; it was tried again.",
    })
    .where(and(eq(automationRunSteps.runId, run.id), eq(automationRunSteps.status, "running")));

  const [wf] = await db
    .select()
    .from(automationWorkflows)
    .where(eq(automationWorkflows.id, run.workflowId));
  let graph: Graph | null = null;
  let settings: WorkflowSettings = normaliseSettings({});
  if (run.versionId) {
    const [ver] = await db
      .select()
      .from(automationVersions)
      .where(eq(automationVersions.id, run.versionId));
    if (ver) {
      graph = ver.graph as Graph;
      settings = normaliseSettings(ver.settings);
    }
  } else if (wf) {
    graph = wf.draftGraph as Graph; // a test run of the draft
    settings = normaliseSettings(wf.settings);
  }
  if (!wf || !graph) {
    await setRun(db, run, {
      status: "failed",
      error: "The workflow no longer exists",
      finishedAt: now,
      leaseUntil: null,
    });
    return { status: "failed", steps: 0 };
  }
  const cursor = run.cursor as Cursor;
  const dry = run.mode === "dry_run";
  let steps = 0;
  const gid = (id: string) => graph!.nodes.find((n) => n.id === id);

  // a wait that has ended: finish its step and go on
  if (cursor.pendingWake) {
    const n = gid(cursor.pendingWake.nodeId);
    cursor.pendingWake = null;
    if (n) {
      await db
        .update(automationRunSteps)
        .set({ status: "ok", finishedAt: now })
        .where(
          and(
            eq(automationRunSteps.runId, run.id),
            eq(automationRunSteps.nodeId, n.id),
            eq(automationRunSteps.status, "waiting"),
          ),
        );
      advance(graph, cursor, n);
    }
  }
  cursor.deferred = null;

  const scope = {
    runId: run.id,
    workflowId: wf.id,
    depth: run.depth,
    chain: (run.chain as string[]) ?? [],
  };
  const actor = systemActor(
    db,
    run.workspaceId,
    `automation: ${wf.name} (run ${run.id.slice(0, 8)})`,
  );

  const fail = async (nodeId: string, message: string) => {
    cursor.ready.unshift(nodeId);
    await setRun(
      db,
      run,
      { status: "failed", error: message.slice(0, 500), finishedAt: new Date(), leaseUntil: null },
      cursor,
    );
    await db
      .update(automationWorkflows)
      .set({ lastRunAt: new Date(), lastError: message.slice(0, 300) })
      .where(eq(automationWorkflows.id, wf.id));
    await runEvent(db, run, wf, "workflow.run_failed", {
      error: message.slice(0, 300),
      node: nodeId,
    });
    return { status: "failed", steps };
  };

  while (cursor.ready.length) {
    // switches and cancellation are checked between steps
    const [fresh] = await db
      .select({ killed: automationWorkflows.killed })
      .from(automationWorkflows)
      .where(eq(automationWorkflows.id, wf.id));
    const [gs] = await db
      .select({ k: automationSettings.killAll })
      .from(automationSettings)
      .where(eq(automationSettings.workspaceId, run.workspaceId));
    if (!dry && (fresh?.killed || gs?.k)) {
      await setRun(
        db,
        run,
        {
          status: "cancelled",
          error: "Stopped by a kill switch",
          finishedAt: new Date(),
          leaseUntil: null,
        },
        cursor,
      );
      return { status: "cancelled", steps };
    }
    if (run.stepCount + steps >= settings.maxSteps)
      return fail(
        cursor.ready[0],
        `Step limit reached (${settings.maxSteps}). A run that long is almost certainly looping.`,
      );

    const nodeId = cursor.ready.shift()!;
    const node = gid(nodeId);
    if (!node || cursor.done[nodeId]) continue;
    const seq = cursor.seq++;
    const started = new Date();
    const ctx = await loadContext(db, run, cursor);
    const missing: string[] = [];
    const logInput =
      node.type === "action" || node.type === "ai" || node.type === "map"
        ? redact(resolveValue(node.data, ctx, missing))
        : redact(node.data);
    await db.insert(automationRunSteps).values({
      runId: run.id,
      seq,
      nodeId,
      nodeType: node.type === "action" ? `action:${String(node.data.kind)}` : node.type,
      label: node.label ?? null,
      status: "running",
      attempt: (cursor.attempts[nodeId] ?? 0) + 1,
      input: logInput as never,
      startedAt: started,
    });
    steps++;
    const sctx: StepCtx = {
      db,
      workspaceId: run.workspaceId,
      runId: run.id,
      workflowId: wf.id,
      node,
      graph,
      ctx,
      dryRun: dry,
      actor,
      settings,
      effectKey: `${run.id}:${nodeId}`,
      cursor,
      now: started,
    };
    let result: StepResult;
    try {
      result = await automationScope.run(scope, () => runNode(sctx));
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      const retryable = e instanceof StepError ? e.retryable : !(e instanceof AtsError);
      const data = nodeData<{ retries?: number; onError?: string }>(node);
      const attempt = (cursor.attempts[nodeId] = (cursor.attempts[nodeId] ?? 0) + 1);
      const max = node.type === "action" ? (data.retries ?? 2) : 1;
      const finished = new Date();
      if (retryable && attempt <= max && !dry) {
        await db
          .update(automationRunSteps)
          .set({
            status: "retrying",
            error: message.slice(0, 500),
            finishedAt: finished,
            durationMs: finished.getTime() - started.getTime(),
          })
          .where(and(eq(automationRunSteps.runId, run.id), eq(automationRunSteps.seq, seq)));
        cursor.ready.unshift(nodeId);
        const at = new Date(finished.getTime() + backoff(attempt));
        await setRun(
          db,
          run,
          {
            status: "retrying",
            resumeAt: at,
            leaseUntil: null,
            error: message.slice(0, 300),
            stepCount: run.stepCount + steps,
            attempt,
          },
          cursor,
        );
        return { status: "retrying", steps };
      }
      await db
        .update(automationRunSteps)
        .set({
          status: "failed",
          error: message.slice(0, 500),
          finishedAt: finished,
          durationMs: finished.getTime() - started.getTime(),
        })
        .where(and(eq(automationRunSteps.runId, run.id), eq(automationRunSteps.seq, seq)));
      if (data.onError === "continue") {
        cursor.outputs[nodeId] = { error: message.slice(0, 300) };
        advance(graph, cursor, node);
        await setRun(
          db,
          run,
          { stepCount: run.stepCount + steps, leaseUntil: new Date(Date.now() + LEASE_MS) },
          cursor,
        );
        continue;
      }
      return fail(nodeId, message);
    }
    const finished = new Date();
    const out = redact(result.output);
    const base = {
      output: out as never,
      finishedAt: finished,
      durationMs: finished.getTime() - started.getTime(),
      effectKey: result.effectKey ?? null,
    };
    if (result.vars) Object.assign(cursor.vars, result.vars);
    cursor.outputs[nodeId] = out;

    if (result.wait) {
      await db
        .update(automationRunSteps)
        .set({ ...base, status: "waiting" })
        .where(and(eq(automationRunSteps.runId, run.id), eq(automationRunSteps.seq, seq)));
      cursor.pendingWake = { nodeId };
      await setRun(
        db,
        run,
        {
          status: "waiting",
          resumeAt: result.wait.until,
          leaseUntil: null,
          stepCount: run.stepCount + steps,
        },
        cursor,
      );
      return { status: "waiting", steps };
    }
    if (result.defer) {
      await db
        .update(automationRunSteps)
        .set({ ...base, status: "waiting", error: result.defer.reason })
        .where(and(eq(automationRunSteps.runId, run.id), eq(automationRunSteps.seq, seq)));
      cursor.ready.unshift(nodeId);
      cursor.deferred = { nodeId, reason: result.defer.reason };
      await setRun(
        db,
        run,
        {
          status: "waiting",
          resumeAt: result.defer.until,
          leaseUntil: null,
          stepCount: run.stepCount + steps,
          error: null,
        },
        cursor,
      );
      return { status: "waiting", steps };
    }
    if (result.approval) {
      const ap = result.approval;
      await db
        .update(automationRunSteps)
        .set({ ...base, status: "approval" })
        .where(and(eq(automationRunSteps.runId, run.id), eq(automationRunSteps.seq, seq)));
      cursor.pendingApproval = {
        nodeId,
        implicit: ap.implicit,
        title: ap.title,
        expiresAt: new Date(finished.getTime() + (ap.expireHours ?? 72) * 3_600_000).toISOString(),
        approverIds: ap.approverIds ?? [],
        onExpire: ap.onExpire ?? "stop",
      };
      await setRun(
        db,
        run,
        {
          status: "awaiting_approval",
          leaseUntil: null,
          resumeAt: null,
          stepCount: run.stepCount + steps,
        },
        cursor,
      );
      await runApprovalEvent(db, run, wf, ap.title);
      return { status: "awaiting_approval", steps };
    }
    await db
      .update(automationRunSteps)
      .set({ ...base, status: result.would || dry ? "would_run" : "ok" })
      .where(and(eq(automationRunSteps.runId, run.id), eq(automationRunSteps.seq, seq)));
    if (result.end) {
      cursor.done[nodeId] = true;
    } else advance(graph, cursor, node, result.handle);
    const alive = await setRun(
      db,
      run,
      { stepCount: run.stepCount + steps, leaseUntil: new Date(Date.now() + LEASE_MS) },
      cursor,
    );
    if (!alive) return { status: "lost", steps };
  }
  await setRun(
    db,
    run,
    {
      status: "succeeded",
      finishedAt: new Date(),
      leaseUntil: null,
      error: null,
      stepCount: run.stepCount + steps,
    },
    cursor,
  );
  if (!dry) {
    await db
      .update(automationWorkflows)
      .set({ lastRunAt: new Date(), lastError: null })
      .where(eq(automationWorkflows.id, wf.id));
    await runEvent(db, run, wf, "workflow.run_completed", { steps: run.stepCount + steps });
  }
  return { status: "succeeded", steps };
}

async function runApprovalEvent(db: Db, run: Run, wf: Wf, title: string) {
  if (run.mode !== "live") return;
  try {
    await emit(db, run.workspaceId, "workflow.approval_requested", {
      run_id: run.id,
      workflow_id: wf.id,
      workflow_name: wf.name,
      title,
    });
  } catch {
    /* best effort */
  }
}

/** One node. Control nodes are decided here; actions, AI steps and maps go to the executors. */
async function runNode(s: StepCtx): Promise<StepResult> {
  const { node, ctx } = s;
  const d = nodeData<Record<string, unknown>>(node);
  switch (node.type) {
    case "trigger":
      return {
        output: { type: String((d as { type?: string }).type ?? ""), payload: ctx.trigger },
      };
    case "end":
      return { output: { ended: true }, end: true };
    case "condition": {
      const ok = evalConditions(d.conditions as never, (d.match as "all" | "any") ?? "all", ctx);
      return { output: { result: ok }, handle: ok ? "true" : "false" };
    }
    case "branch": {
      const v = getPath(ctx, String(d.path));
      const hit = (d.cases as { id: string; equals: unknown }[]).find(
        (c) => String(c.equals ?? "").toLowerCase() === String(v ?? "").toLowerCase(),
      );
      return {
        output: { value: v ?? null, case: hit?.id ?? "default" },
        handle: hit?.id ?? "default",
      };
    }
    case "wait": {
      const until = waitUntil(d as never, s.now);
      if (s.dryRun) return { output: { would_wait_until: until.toISOString() }, would: true };
      return { output: { until: until.toISOString() }, wait: { until } };
    }
    case "approval": {
      const a = d as {
        title: string;
        approverIds: string[];
        expireHours: number;
        onExpire: "rejected" | "stop";
      };
      if (s.dryRun)
        return {
          output: { simulated: "approved: a person would decide here" },
          handle: "approved",
          would: true,
        };
      return {
        output: { waiting_for: a.approverIds.length ? "named people" : "a recruiter or admin" },
        approval: {
          title: a.title,
          implicit: false,
          expireHours: a.expireHours,
          approverIds: a.approverIds,
          onExpire: a.onExpire,
        },
      };
    }
    default: {
      const ex = EXECUTORS[node.type as keyof typeof EXECUTORS];
      if (!ex) throw new StepError(`Unknown step type ${node.type}`);
      return ex(s, d);
    }
  }
}

// ---- decisions from people ------------------------------------------------------------------------------------------------------------------

/** A person decides an approval. Returns the new run status. The caller has already checked who may decide and that this is a web session. */
export async function resolveApproval(
  db: Db,
  runId: string,
  decision: { approve: boolean; userId: string | null; note?: string },
  now = new Date(),
): Promise<{ status: string }> {
  const [run] = await db.select().from(automationRuns).where(eq(automationRuns.id, runId));
  if (!run || run.status !== "awaiting_approval") return { status: run?.status ?? "missing" };
  const cursor = run.cursor as Cursor;
  const p = cursor.pendingApproval;
  if (!p) return { status: run.status };
  const [ver] = run.versionId
    ? await db.select().from(automationVersions).where(eq(automationVersions.id, run.versionId))
    : [];
  const [wf] = await db
    .select()
    .from(automationWorkflows)
    .where(eq(automationWorkflows.id, run.workflowId));
  const graph = ((ver?.graph ?? wf?.draftGraph) as Graph) ?? { nodes: [], edges: [] };
  const node = graph.nodes.find((n) => n.id === p.nodeId);
  cursor.pendingApproval = null;
  if (decision.approve) {
    cursor.approved = true;
    cursor.vars.approved_by = decision.userId;
    cursor.vars.approval_note = decision.note ?? null;
    if (p.implicit) cursor.ready.unshift(p.nodeId);
    else if (node) advance(graph, cursor, node, "approved");
  } else if (p.implicit) {
    cursor.ready = [];
  } else if (node) advance(graph, cursor, node, "rejected");
  await db
    .update(automationRunSteps)
    .set({
      status: decision.approve ? "ok" : "failed",
      finishedAt: now,
      error: decision.approve ? null : "Not approved",
    })
    .where(
      and(
        eq(automationRunSteps.runId, run.id),
        eq(automationRunSteps.nodeId, p.nodeId),
        eq(automationRunSteps.status, "approval"),
      ),
    );
  const next = !decision.approve && p.implicit ? "cancelled" : "queued";
  await db
    .update(automationRuns)
    .set({
      status: next,
      cursor: cursor as never,
      resumeAt: null,
      leaseUntil: null,
      leasedBy: null,
      error: next === "cancelled" ? "A person did not approve this" : null,
      finishedAt: next === "cancelled" ? now : null,
    })
    .where(eq(automationRuns.id, run.id));
  return { status: next };
}

/** Approvals nobody answered in time follow their `onExpire` rule. */
export async function expireApprovals(db: Db, now = new Date()): Promise<number> {
  const rows = await db
    .select()
    .from(automationRuns)
    .where(eq(automationRuns.status, "awaiting_approval"));
  let n = 0;
  for (const r of rows) {
    const p = (r.cursor as Cursor).pendingApproval;
    if (!p || new Date(p.expiresAt).getTime() > now.getTime()) continue;
    if (p.onExpire === "rejected" && !p.implicit)
      await resolveApproval(db, r.id, { approve: false, userId: null, note: "expired" }, now);
    else
      await db
        .update(automationRuns)
        .set({
          status: "cancelled",
          error: "Nobody approved in time",
          finishedAt: now,
          leaseUntil: null,
        })
        .where(eq(automationRuns.id, r.id));
    n++;
  }
  return n;
}

/** Runs that are due: queued, retrying or waiting whose time has come, and running runs whose worker vanished. */
export async function dueRunIds(db: Db, now = new Date(), limit = 50): Promise<string[]> {
  const rows = await db
    .select({ id: automationRuns.id })
    .from(automationRuns)
    .where(
      or(
        and(
          inArray(automationRuns.status, ["queued", "retrying", "waiting"]),
          or(isNull(automationRuns.resumeAt), lte(automationRuns.resumeAt, now)),
        ),
        and(eq(automationRuns.status, "running"), lte(automationRuns.leaseUntil, now)),
      ),
    )
    .orderBy(automationRuns.createdAt)
    .limit(limit);
  return rows.map((r) => r.id);
}

/** Work everything that is due until nothing is (tests, the sweep and the manual "run now" use it). */
export async function drain(
  db: Db,
  opts: { now?: Date; maxRounds?: number } = {},
): Promise<number> {
  let total = 0;
  for (let i = 0; i < (opts.maxRounds ?? 50); i++) {
    const ids = await dueRunIds(db, opts.now);
    if (!ids.length) break;
    for (const id of ids) {
      const r = await executeRun(db, id, { now: opts.now });
      if (r.status !== "not_claimed") total++;
    }
  }
  return total;
}
