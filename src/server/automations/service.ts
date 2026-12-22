/**
 * Workflow service: everything the REST API, MCP tools and the page do. Permission checks live here, every change is audit-logged and raises
 * a webhook event. A workflow goes live only when a person publishes it in the web app (`human`), because a published workflow acts on
 * candidates without anyone clicking.
 */
import { and, asc, desc, eq, ilike, inArray, lt, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client";
import {
  applications,
  automationRuns,
  automationRunSteps,
  automationSettings,
  automationVersions,
  automationWorkflows,
} from "../db/schema";
import { audit, E, fire, need, uuidOr404, type Actor } from "../ats/ctx";
import { executeRun, resolveApproval } from "./engine";
import {
  EMPTY_GRAPH,
  GraphSchema,
  SettingsSchema,
  diffGraphs,
  hasOutward,
  normaliseSettings,
  triggerOf,
  validateGraph,
  type Graph,
} from "./graph";
import { createRun, kickRun } from "./runs";
import { TEMPLATES, templateByKey } from "./templates";
import { subjectOf, triggerDef } from "./triggers";
import { validateCron } from "../queue/cron";

type Wf = typeof automationWorkflows.$inferSelect;

export const CreateInput = z.object({
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().max(600).default(""),
  folder: z.string().trim().max(60).nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(30)).max(12).default([]),
  template_key: z.string().max(60).optional(),
  graph: GraphSchema.optional(),
});
export const PatchInput = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  description: z.string().trim().max(600).optional(),
  folder: z.string().trim().max(60).nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(30)).max(12).optional(),
  graph: GraphSchema.optional(),
  settings: SettingsSchema.partial().optional(),
  /** the saved time the editor started from; a newer save by someone else is a conflict */
  base_saved_at: z.string().datetime().optional(),
});

const iso = (d: Date | null | undefined) => d?.toISOString() ?? null;
const startOfTodayIst = () => {
  const ymd = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
  return new Date(`${ymd}T00:00:00+05:30`);
};

async function load(actor: Actor, id: string): Promise<Wf> {
  const [w] = await actor.db
    .select()
    .from(automationWorkflows)
    .where(
      and(
        eq(automationWorkflows.id, uuidOr404(id, "workflow")),
        eq(automationWorkflows.workspaceId, actor.workspaceId),
      ),
    );
  if (!w) throw E.notFound("No such workflow");
  return w;
}

function view(w: Wf, extra: Record<string, unknown> = {}) {
  const trig = triggerOf((w.draftGraph as Graph) ?? EMPTY_GRAPH);
  return {
    id: w.id,
    name: w.name,
    description: w.description,
    status: w.killed ? "off" : w.status,
    folder: w.folder,
    tags: w.tags as string[],
    owner_id: w.ownerId,
    trigger: w.triggerType ?? trig?.type ?? null,
    trigger_label: triggerDef(w.triggerType ?? trig?.type ?? "")?.label ?? null,
    trigger_config: w.triggerConfig,
    published_version: w.publishedVersion,
    killed: w.killed,
    last_run_at: iso(w.lastRunAt),
    last_error: w.lastError,
    template_key: w.templateKey,
    updated_at: iso(w.updatedAt),
    created_at: iso(w.createdAt),
    ...extra,
  };
}

async function stats(db: Db, ids: string[]) {
  if (!ids.length) return new Map<string, { today: number; ok: number; bad: number }>();
  const rows = await db
    .select({
      id: automationRuns.workflowId,
      today: sql<number>`count(*) filter (where ${automationRuns.createdAt} >= ${startOfTodayIst()})::int`,
      ok: sql<number>`count(*) filter (where ${automationRuns.status} = 'succeeded' and ${automationRuns.createdAt} > now() - interval '7 days')::int`,
      bad: sql<number>`count(*) filter (where ${automationRuns.status} in ('failed') and ${automationRuns.createdAt} > now() - interval '7 days')::int`,
    })
    .from(automationRuns)
    .where(
      and(
        inArray(automationRuns.workflowId, ids),
        eq(automationRuns.mode, "live"),
        sql`${automationRuns.status} <> 'skipped'`,
      ),
    )
    .groupBy(automationRuns.workflowId);
  return new Map(rows.map((r) => [r.id, r]));
}

export async function listWorkflows(
  actor: Actor,
  f: { q?: string; status?: string; folder?: string; tag?: string } = {},
) {
  need(actor, "automations.view");
  const rows = await actor.db
    .select()
    .from(automationWorkflows)
    .where(
      and(
        eq(automationWorkflows.workspaceId, actor.workspaceId),
        f.status === "off"
          ? or(eq(automationWorkflows.status, "off"), eq(automationWorkflows.killed, true))
          : f.status
            ? eq(automationWorkflows.status, f.status)
            : undefined,
        f.folder ? eq(automationWorkflows.folder, f.folder) : undefined,
        f.q ? ilike(automationWorkflows.name, `%${f.q.replace(/[%_]/g, "")}%`) : undefined,
        f.tag ? sql`${automationWorkflows.tags} @> ${JSON.stringify([f.tag])}::jsonb` : undefined,
      ),
    )
    .orderBy(desc(automationWorkflows.updatedAt))
    .limit(500);
  const st = await stats(
    actor.db,
    rows.map((r) => r.id),
  );
  const [g] = await actor.db
    .select()
    .from(automationSettings)
    .where(eq(automationSettings.workspaceId, actor.workspaceId));
  return {
    kill_all: !!g?.killAll,
    workflows: rows.map((w) => {
      const s = st.get(w.id);
      const done = (s?.ok ?? 0) + (s?.bad ?? 0);
      return view(w, {
        runs_today: s?.today ?? 0,
        success_rate: done ? Math.round(((s?.ok ?? 0) / done) * 100) : null,
      });
    }),
  };
}

export async function getWorkflow(actor: Actor, id: string) {
  need(actor, "automations.view");
  const w = await load(actor, id);
  const graph = (w.draftGraph as Graph) ?? EMPTY_GRAPH;
  const versions = await actor.db
    .select({
      version: automationVersions.version,
      kind: automationVersions.kind,
      note: automationVersions.note,
      createdAt: automationVersions.createdAt,
    })
    .from(automationVersions)
    .where(eq(automationVersions.workflowId, w.id))
    .orderBy(desc(automationVersions.version))
    .limit(50);
  const [pub] = w.publishedVersionId
    ? await actor.db
        .select()
        .from(automationVersions)
        .where(eq(automationVersions.id, w.publishedVersionId))
    : [];
  const dirty = pub
    ? JSON.stringify(pub.graph) !== JSON.stringify(graph) ||
      JSON.stringify(normaliseSettings(pub.settings)) !==
        JSON.stringify(normaliseSettings(w.settings))
    : true;
  return view(w, {
    graph,
    settings: normaliseSettings(w.settings),
    draft_saved_at: iso(w.draftSavedAt),
    has_unpublished_changes: dirty,
    validation: validateGraph(graph),
    versions: versions.map((v) => ({
      version: v.version,
      kind: v.kind,
      note: v.note,
      created_at: iso(v.createdAt),
    })),
  });
}

export async function createWorkflow(
  actor: Actor,
  raw: z.input<typeof CreateInput>,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "automations.manage");
  const i = CreateInput.parse(raw);
  const tpl = i.template_key ? templateByKey(i.template_key) : undefined;
  if (i.template_key && !tpl) throw E.invalid("No such template");
  const graph = (i.graph as Graph | undefined) ?? tpl?.graph ?? EMPTY_GRAPH;
  const v = validateGraph(graph);
  if (!v.ok && i.graph) throw E.invalid("The workflow is not valid", v);
  if (opts.dryRun)
    return { dry_run: true, would_create: i.name, nodes: graph.nodes.length, problems: v };
  const [w] = await actor.db
    .insert(automationWorkflows)
    .values({
      workspaceId: actor.workspaceId,
      name: i.name,
      description: i.description || tpl?.description || "",
      folder: i.folder ?? null,
      tags: i.tags,
      ownerId: actor.userId,
      draftGraph: graph as never,
      draftSavedAt: new Date(),
      settings: { ...normaliseSettings({}), ...(tpl?.settings ?? {}) } as never,
      templateKey: tpl?.key ?? null,
      createdBy: actor.userId,
    })
    .returning();
  await audit(actor, "workflow.created", "workflow", w.id, undefined, {
    name: w.name,
    template: tpl?.key,
  });
  return getWorkflow(actor, w.id);
}

/** Autosave of the draft. Nothing live changes until the draft is published. */
export async function saveDraft(
  actor: Actor,
  id: string,
  raw: z.input<typeof PatchInput>,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "automations.manage");
  const i = PatchInput.parse(raw);
  const w = await load(actor, id);
  if (
    i.base_saved_at &&
    w.draftSavedAt &&
    w.draftSavedAt.getTime() > new Date(i.base_saved_at).getTime() + 1
  )
    throw E.conflict("Someone saved a newer version of this workflow. Reload to see it.");
  if (opts.dryRun)
    return { dry_run: true, validation: i.graph ? validateGraph(i.graph) : undefined };
  const set: Partial<typeof automationWorkflows.$inferInsert> = {};
  if (i.name !== undefined) set.name = i.name;
  if (i.description !== undefined) set.description = i.description;
  if (i.folder !== undefined) set.folder = i.folder;
  if (i.tags !== undefined) set.tags = i.tags as never;
  if (i.graph) {
    set.draftGraph = i.graph as never;
    set.draftSavedAt = new Date();
  }
  if (i.settings) {
    set.settings = { ...normaliseSettings(w.settings), ...i.settings } as never;
    set.draftSavedAt = new Date();
  }
  if (!Object.keys(set).length) return getWorkflow(actor, id);
  await actor.db.update(automationWorkflows).set(set).where(eq(automationWorkflows.id, w.id));
  if (i.name !== undefined || i.settings)
    await audit(
      actor,
      "workflow.updated",
      "workflow",
      w.id,
      { name: w.name },
      { name: i.name, settings: i.settings },
    );
  return {
    saved_at: iso(set.draftSavedAt ?? new Date()),
    validation: i.graph ? validateGraph(i.graph) : undefined,
  };
}

export async function validateWorkflow(actor: Actor, id: string) {
  need(actor, "automations.view");
  const w = await load(actor, id);
  return validateGraph((w.draftGraph as Graph) ?? EMPTY_GRAPH, { publish: true });
}

/** Freeze the draft as a new version and (by default) switch the workflow on. Needs a person in the web app. */
export async function publish(
  actor: Actor,
  id: string,
  opts: { note?: string; turnOn?: boolean; dryRun?: boolean; human: boolean },
) {
  need(actor, "automations.publish");
  const w = await load(actor, id);
  const graph = (w.draftGraph as Graph) ?? EMPTY_GRAPH;
  const v = validateGraph(graph, { publish: true });
  const trig = triggerOf(graph);
  if (trig?.type === "schedule") {
    try {
      validateCron(
        String((trig.config as { cron?: string }).cron ?? ""),
        String((trig.config as { tz?: string }).tz ?? "Asia/Kolkata"),
      );
    } catch (e) {
      v.errors.push({ message: e instanceof Error ? e.message : "Bad schedule" });
      v.ok = false;
    }
  }
  if (opts.dryRun) return { dry_run: true, ok: v.ok, problems: v, outward: hasOutward(graph) };
  if (!v.ok) throw E.invalid("Fix the problems before publishing", v);
  if (!opts.human)
    throw E.forbidden(
      "A person has to publish a workflow in the Magnet web app. An API key or an AI assistant can only prepare drafts.",
    );
  const [{ n }] = await actor.db
    .select({ n: sql<number>`coalesce(max(${automationVersions.version}), 0)::int` })
    .from(automationVersions)
    .where(eq(automationVersions.workflowId, w.id));
  const [ver] = await actor.db
    .insert(automationVersions)
    .values({
      workspaceId: actor.workspaceId,
      workflowId: w.id,
      version: n + 1,
      kind: "published",
      graph: graph as never,
      settings: normaliseSettings(w.settings) as never,
      note: opts.note ?? null,
      createdBy: actor.userId,
    })
    .returning();
  const on = opts.turnOn !== false;
  await actor.db
    .update(automationWorkflows)
    .set({
      publishedVersionId: ver.id,
      publishedVersion: ver.version,
      triggerType: trig?.type ?? null,
      triggerConfig: (trig?.config ?? {}) as never,
      status: on ? "on" : w.status === "draft" ? "off" : w.status,
      lastError: null,
    })
    .where(eq(automationWorkflows.id, w.id));
  await audit(
    actor,
    "workflow.published",
    "workflow",
    w.id,
    { version: w.publishedVersion },
    { version: ver.version, note: opts.note, on },
  );
  await fire(actor, "workflow.published", {
    workflow_id: w.id,
    name: w.name,
    version: ver.version,
  });
  return getWorkflow(actor, w.id);
}

export async function setEnabled(
  actor: Actor,
  id: string,
  enabled: boolean,
  opts: { dryRun?: boolean; human: boolean },
) {
  need(actor, "automations.publish");
  const w = await load(actor, id);
  if (enabled && !w.publishedVersionId) throw E.conflict("Publish the workflow first");
  if (opts.dryRun)
    return { dry_run: true, would: enabled ? "switch on" : "switch off", name: w.name };
  if (enabled && !opts.human)
    throw E.forbidden("A person has to switch a workflow on in the web app");
  await actor.db
    .update(automationWorkflows)
    .set({ status: enabled ? "on" : "off", killed: enabled ? false : w.killed })
    .where(eq(automationWorkflows.id, w.id));
  await audit(actor, enabled ? "workflow.enabled" : "workflow.disabled", "workflow", w.id);
  await fire(actor, enabled ? "workflow.enabled" : "workflow.disabled", {
    workflow_id: w.id,
    name: w.name,
  });
  return getWorkflow(actor, w.id);
}

/** The per workflow kill switch. Switching a workflow off here also stops its runs at their next step. */
export async function setKilled(
  actor: Actor,
  id: string,
  killed: boolean,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "automations.manage");
  const w = await load(actor, id);
  if (opts.dryRun)
    return { dry_run: true, would: killed ? "stop this workflow now" : "allow it to run again" };
  await actor.db
    .update(automationWorkflows)
    .set({ killed })
    .where(eq(automationWorkflows.id, w.id));
  if (killed)
    await actor.db
      .update(automationRuns)
      .set({
        status: "cancelled",
        error: "Stopped by the kill switch",
        finishedAt: new Date(),
        leaseUntil: null,
      })
      .where(
        and(
          eq(automationRuns.workflowId, w.id),
          inArray(automationRuns.status, ["queued", "waiting", "retrying", "awaiting_approval"]),
        ),
      );
  await audit(actor, killed ? "workflow.killed" : "workflow.revived", "workflow", w.id);
  return getWorkflow(actor, w.id);
}

export async function setKillAll(actor: Actor, killAll: boolean, opts: { dryRun?: boolean } = {}) {
  if (!actor.roles.includes("magnet_admin"))
    throw E.forbidden("Only a Magnet Admin can use the global kill switch");
  if (opts.dryRun)
    return { dry_run: true, would: killAll ? "stop every workflow" : "let workflows run again" };
  await actor.db
    .insert(automationSettings)
    .values({
      workspaceId: actor.workspaceId,
      killAll,
      killedBy: killAll ? actor.userId : null,
      killedAt: killAll ? new Date() : null,
    })
    .onConflictDoUpdate({
      target: automationSettings.workspaceId,
      set: {
        killAll,
        killedBy: killAll ? actor.userId : null,
        killedAt: killAll ? new Date() : null,
      },
    });
  if (killAll)
    await actor.db
      .update(automationRuns)
      .set({
        status: "cancelled",
        error: "Stopped by the global kill switch",
        finishedAt: new Date(),
        leaseUntil: null,
      })
      .where(
        and(
          eq(automationRuns.workspaceId, actor.workspaceId),
          inArray(automationRuns.status, ["queued", "waiting", "retrying", "awaiting_approval"]),
        ),
      );
  await audit(
    actor,
    killAll ? "automations.kill_all" : "automations.revive_all",
    "automations",
    actor.workspaceId,
  );
  return { kill_all: killAll };
}

export async function cloneWorkflow(actor: Actor, id: string) {
  need(actor, "automations.manage");
  const w = await load(actor, id);
  return createWorkflow(actor, {
    name: `${w.name} (copy)`,
    description: w.description,
    folder: w.folder,
    tags: w.tags as string[],
    graph: ((w.draftGraph as Graph) ?? EMPTY_GRAPH) as never,
  });
}

export async function deleteWorkflow(actor: Actor, id: string, opts: { dryRun?: boolean } = {}) {
  need(actor, "automations.manage");
  const w = await load(actor, id);
  if (w.status === "on") throw E.conflict("Switch the workflow off before deleting it");
  if (opts.dryRun) return { dry_run: true, would_delete: w.name };
  await actor.db.delete(automationWorkflows).where(eq(automationWorkflows.id, w.id));
  await audit(actor, "workflow.deleted", "workflow", w.id, { name: w.name });
  return { deleted: true };
}

export async function exportWorkflow(actor: Actor, id: string) {
  need(actor, "automations.view");
  const w = await load(actor, id);
  return {
    format: "magnet-workflow/1",
    name: w.name,
    description: w.description,
    tags: w.tags,
    settings: normaliseSettings(w.settings),
    graph: w.draftGraph,
  };
}

const ImportShape = z.object({
  format: z.literal("magnet-workflow/1"),
  name: z.string().min(2).max(120),
  description: z.string().max(600).default(""),
  tags: z.array(z.string().max(30)).max(12).default([]),
  settings: SettingsSchema.partial().default({}),
  graph: GraphSchema,
});
export async function importWorkflow(actor: Actor, raw: unknown, opts: { dryRun?: boolean } = {}) {
  need(actor, "automations.manage");
  const r = ImportShape.safeParse(raw);
  if (!r.success)
    throw E.invalid(
      "This is not a Magnet workflow file",
      r.error.issues.map((x) => x.message),
    );
  const wf = await createWorkflow(
    actor,
    { name: r.data.name, description: r.data.description, tags: r.data.tags, graph: r.data.graph },
    opts,
  );
  if (!opts.dryRun && "id" in wf)
    await saveDraft(actor, (wf as { id: string }).id, { settings: r.data.settings });
  return wf;
}

// ---- versions -------------------------------------------------------------------------------------------------------------------------------

export async function getVersion(actor: Actor, id: string, version: number) {
  need(actor, "automations.view");
  const w = await load(actor, id);
  const [v] = await actor.db
    .select()
    .from(automationVersions)
    .where(and(eq(automationVersions.workflowId, w.id), eq(automationVersions.version, version)));
  if (!v) throw E.notFound("No such version");
  return {
    version: v.version,
    kind: v.kind,
    note: v.note,
    created_at: iso(v.createdAt),
    graph: v.graph,
    settings: normaliseSettings(v.settings),
  };
}

/** Compare two versions, or a version with the current draft (`to` omitted). */
export async function diffVersions(actor: Actor, id: string, from: number, to?: number) {
  const a = await getVersion(actor, id, from);
  const b = to ? await getVersion(actor, id, to) : { graph: (await load(actor, id)).draftGraph };
  return diffGraphs(a.graph as Graph, b.graph as Graph);
}

export async function saveSnapshot(actor: Actor, id: string, note: string) {
  need(actor, "automations.manage");
  const w = await load(actor, id);
  const [{ n }] = await actor.db
    .select({ n: sql<number>`coalesce(max(${automationVersions.version}), 0)::int` })
    .from(automationVersions)
    .where(eq(automationVersions.workflowId, w.id));
  await actor.db.insert(automationVersions).values({
    workspaceId: actor.workspaceId,
    workflowId: w.id,
    version: n + 1,
    kind: "snapshot",
    graph: w.draftGraph as never,
    settings: normaliseSettings(w.settings) as never,
    note,
    createdBy: actor.userId,
  });
  return { version: n + 1 };
}

/** Roll back = copy an old version into the draft. The live version does not change until the draft is published again. */
export async function rollback(
  actor: Actor,
  id: string,
  version: number,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "automations.manage");
  const w = await load(actor, id);
  const v = await getVersion(actor, id, version);
  if (opts.dryRun)
    return {
      dry_run: true,
      diff: diffGraphs((w.draftGraph as Graph) ?? EMPTY_GRAPH, v.graph as Graph),
    };
  await actor.db
    .update(automationWorkflows)
    .set({ draftGraph: v.graph as never, settings: v.settings as never, draftSavedAt: new Date() })
    .where(eq(automationWorkflows.id, w.id));
  await audit(actor, "workflow.rolled_back", "workflow", w.id, undefined, { to_version: version });
  return getWorkflow(actor, id);
}

// ---- runs -----------------------------------------------------------------------------------------------------------------------------------

function runView(r: typeof automationRuns.$inferSelect, wfName?: string) {
  return {
    id: r.id,
    workflow_id: r.workflowId,
    workflow_name: wfName,
    version: r.version,
    mode: r.mode,
    status: r.status,
    trigger: r.triggerType,
    event: r.eventType,
    subject_type: r.subjectType,
    subject_id: r.subjectId,
    candidate_id: r.candidateId,
    depth: r.depth,
    steps: r.stepCount,
    attempt: r.attempt,
    resume_at: iso(r.resumeAt),
    started_at: iso(r.startedAt),
    finished_at: iso(r.finishedAt),
    created_at: iso(r.createdAt),
    error: r.error,
    skip_reason: r.skipReason,
    waiting_for_approval:
      r.status === "awaiting_approval"
        ? ((r.cursor as { pendingApproval?: { title: string; expiresAt: string } })
            .pendingApproval ?? null)
        : null,
  };
}

export async function listRuns(
  actor: Actor,
  f: { workflowId?: string; status?: string; mode?: string; limit?: number; before?: string } = {},
) {
  need(actor, "automations.view");
  const limit = Math.min(f.limit ?? 50, 200);
  const rows = await actor.db
    .select({ r: automationRuns, name: automationWorkflows.name })
    .from(automationRuns)
    .innerJoin(automationWorkflows, eq(automationWorkflows.id, automationRuns.workflowId))
    .where(
      and(
        eq(automationRuns.workspaceId, actor.workspaceId),
        f.workflowId
          ? eq(automationRuns.workflowId, uuidOr404(f.workflowId, "workflow"))
          : undefined,
        f.status ? eq(automationRuns.status, f.status) : undefined,
        f.mode ? eq(automationRuns.mode, f.mode) : undefined,
        f.before ? lt(automationRuns.createdAt, new Date(f.before)) : undefined,
      ),
    )
    .orderBy(desc(automationRuns.createdAt))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  return {
    runs: page.map((x) => runView(x.r, x.name)),
    next_cursor: rows.length > limit ? iso(page[page.length - 1].r.createdAt) : null,
  };
}

async function loadRun(actor: Actor, runId: string) {
  const [r] = await actor.db
    .select()
    .from(automationRuns)
    .where(
      and(
        eq(automationRuns.id, uuidOr404(runId, "run")),
        eq(automationRuns.workspaceId, actor.workspaceId),
      ),
    );
  if (!r) throw E.notFound("No such run");
  return r;
}

export async function getRun(actor: Actor, runId: string) {
  need(actor, "automations.view");
  const r = await loadRun(actor, runId);
  const steps = await actor.db
    .select()
    .from(automationRunSteps)
    .where(eq(automationRunSteps.runId, r.id))
    .orderBy(asc(automationRunSteps.seq));
  const [w] = await actor.db
    .select({ name: automationWorkflows.name })
    .from(automationWorkflows)
    .where(eq(automationWorkflows.id, r.workflowId));
  return {
    ...runView(r, w?.name),
    input: r.input,
    steps: steps.map((s) => ({
      seq: s.seq,
      node_id: s.nodeId,
      type: s.nodeType,
      label: s.label,
      status: s.status,
      attempt: s.attempt,
      input: s.input,
      output: s.output,
      error: s.error,
      started_at: iso(s.startedAt),
      finished_at: iso(s.finishedAt),
      duration_ms: s.durationMs,
    })),
  };
}

/** Start a live run by hand on one application or candidate, or a rehearsal (`dry`). */
export async function runNow(
  actor: Actor,
  id: string,
  input: {
    applicationId?: string;
    candidateId?: string;
    payload?: Record<string, unknown>;
    dry?: boolean;
    useDraft?: boolean;
  },
) {
  need(actor, "automations.manage");
  const w = await load(actor, id);
  const dry = !!input.dry;
  let graph: Graph;
  let ver: { id: string; version: number } | null = null;
  if (dry && (input.useDraft ?? true)) graph = (w.draftGraph as Graph) ?? EMPTY_GRAPH;
  else {
    if (!w.publishedVersionId) throw E.conflict("Publish the workflow before running it for real");
    if (w.status !== "on" || w.killed) throw E.conflict("The workflow is switched off");
    const [v] = await actor.db
      .select()
      .from(automationVersions)
      .where(eq(automationVersions.id, w.publishedVersionId));
    graph = v.graph as Graph;
    ver = { id: v.id, version: v.version };
  }
  const check = validateGraph(graph);
  if (!check.ok) throw E.invalid("The workflow has problems", check);
  const subject = subjectOf({
    application_id: input.applicationId,
    candidate_id: input.candidateId,
    ...(input.payload ?? {}),
  });
  const { applicationId } = subject;
  let { candidateId } = subject;
  if (applicationId && !candidateId) {
    const [a] = await actor.db
      .select({ c: applications.candidateId })
      .from(applications)
      .where(
        and(eq(applications.id, applicationId), eq(applications.workspaceId, actor.workspaceId)),
      );
    if (!a) throw E.notFound("No such application");
    candidateId = a.c;
  }
  const trig = triggerOf(graph);
  const payload = {
    ...(input.payload ?? {}),
    ...(applicationId ? { application_id: applicationId } : {}),
    ...(candidateId ? { candidate_id: candidateId } : {}),
  };
  const r = await createRun(actor.db, {
    workflow: w,
    version: ver,
    graph,
    triggerType: trig?.type ?? "event",
    eventType: dry ? "simulate" : "manual",
    idempotencyKey: `${dry ? "dry" : "manual"}:${crypto.randomUUID()}`,
    input: payload,
    subject: { applicationId: applicationId ?? null, candidateId: candidateId ?? null },
    mode: dry ? "dry_run" : "live",
    createdBy: actor.userId,
  });
  if (dry) {
    await executeRun(actor.db, r.id);
    return getRun(actor, r.id);
  }
  await audit(actor, "workflow.run_started", "workflow", w.id, undefined, {
    run_id: r.id,
    by: "hand",
  });
  await kickRun(r.id);
  return getRun(actor, r.id);
}

/** Retry from the step that failed, with a fresh retry budget. The earlier steps are not repeated (their effects are in the ledger anyway). */
export async function retryRun(actor: Actor, runId: string, opts: { dryRun?: boolean } = {}) {
  need(actor, "automations.manage");
  const r = await loadRun(actor, runId);
  if (!["failed", "cancelled"].includes(r.status))
    throw E.conflict(`This run is ${r.status}, not failed`);
  if (opts.dryRun) return { dry_run: true, would: "retry from the failed step" };
  const cur = r.cursor as { attempts: Record<string, number>; ready: string[] };
  const failed = cur.ready[0];
  if (failed) cur.attempts[failed] = 0;
  await actor.db
    .update(automationRuns)
    .set({
      status: "queued",
      error: null,
      finishedAt: null,
      resumeAt: null,
      leaseUntil: null,
      leasedBy: null,
      cursor: cur as never,
    })
    .where(eq(automationRuns.id, r.id));
  await audit(actor, "workflow.run_retried", "workflow_run", r.id);
  await kickRun(r.id);
  return getRun(actor, r.id);
}

/** Replay: a new run with the same input on the version that is live now. */
export async function replayRun(actor: Actor, runId: string) {
  need(actor, "automations.manage");
  const r = await loadRun(actor, runId);
  return runNow(actor, r.workflowId, {
    applicationId: r.subjectType === "application" ? (r.subjectId ?? undefined) : undefined,
    candidateId: r.candidateId ?? undefined,
    payload: (r.input as Record<string, unknown>) ?? {},
    dry: r.mode === "dry_run",
  });
}

export async function cancelRun(actor: Actor, runId: string, opts: { dryRun?: boolean } = {}) {
  need(actor, "automations.manage");
  const r = await loadRun(actor, runId);
  if (["succeeded", "failed", "cancelled", "skipped"].includes(r.status))
    throw E.conflict(`This run is already ${r.status}`);
  if (opts.dryRun) return { dry_run: true, would: "cancel the run" };
  await actor.db
    .update(automationRuns)
    .set({
      status: "cancelled",
      error: "Cancelled by a person",
      finishedAt: new Date(),
      leaseUntil: null,
    })
    .where(eq(automationRuns.id, r.id));
  await audit(actor, "workflow.run_cancelled", "workflow_run", r.id);
  return { cancelled: true };
}

export async function pendingApprovals(actor: Actor) {
  need(actor, "automations.view");
  const rows = await actor.db
    .select({ r: automationRuns, name: automationWorkflows.name })
    .from(automationRuns)
    .innerJoin(automationWorkflows, eq(automationWorkflows.id, automationRuns.workflowId))
    .where(
      and(
        eq(automationRuns.workspaceId, actor.workspaceId),
        eq(automationRuns.status, "awaiting_approval"),
      ),
    )
    .orderBy(asc(automationRuns.createdAt))
    .limit(100);
  return { approvals: rows.map((x) => runView(x.r, x.name)) };
}

/** A person approves or declines. Only the web app (a session) may call this with `human: true`. */
export async function decideApproval(
  actor: Actor,
  runId: string,
  d: { approve: boolean; note?: string },
  opts: { human: boolean; dryRun?: boolean },
) {
  need(actor, "automations.approve");
  const r = await loadRun(actor, runId);
  if (r.status !== "awaiting_approval")
    throw E.conflict("Nothing is waiting for approval on this run");
  const p = (r.cursor as { pendingApproval?: { approverIds: string[] } }).pendingApproval;
  if (
    p?.approverIds?.length &&
    !(actor.userId && p.approverIds.includes(actor.userId)) &&
    !actor.roles.includes("magnet_admin")
  )
    throw E.forbidden("You are not one of the people asked to decide this");
  if (opts.dryRun) return { dry_run: true, would: d.approve ? "approve and continue" : "decline" };
  if (!opts.human) throw E.forbidden("A person has to decide this in the Magnet web app");
  const out = await resolveApproval(actor.db, r.id, {
    approve: d.approve,
    userId: actor.userId,
    note: d.note,
  });
  await audit(
    actor,
    d.approve ? "workflow.run_approved" : "workflow.run_declined",
    "workflow_run",
    r.id,
    undefined,
    { note: d.note },
  );
  if (out.status === "queued") await kickRun(r.id);
  return getRun(actor, r.id);
}

// ---- gallery, dashboard ------------------------------------------------------------------------------------------------------------------------

export function listTemplates() {
  return {
    templates: TEMPLATES.map((t) => ({
      key: t.key,
      name: t.name,
      description: t.description,
      category: t.category,
      needs: t.needs,
      trigger: triggerOf(t.graph)?.type ?? null,
      steps: t.graph.nodes.length,
    })),
  };
}

export async function overviewNumbers(actor: Actor) {
  need(actor, "automations.view");
  const since = startOfTodayIst();
  const [r] = await actor.db
    .select({
      today: sql<number>`count(*) filter (where ${automationRuns.createdAt} >= ${since} and ${automationRuns.mode} = 'live')::int`,
      failed: sql<number>`count(*) filter (where ${automationRuns.status} = 'failed' and ${automationRuns.mode} = 'live' and ${automationRuns.createdAt} >= ${since})::int`,
      waiting: sql<number>`count(*) filter (where ${automationRuns.status} = 'awaiting_approval')::int`,
    })
    .from(automationRuns)
    .where(eq(automationRuns.workspaceId, actor.workspaceId));
  const [g] = await actor.db
    .select()
    .from(automationSettings)
    .where(eq(automationSettings.workspaceId, actor.workspaceId));
  const [on] = await actor.db
    .select({ n: sql<number>`count(*)::int` })
    .from(automationWorkflows)
    .where(
      and(
        eq(automationWorkflows.workspaceId, actor.workspaceId),
        eq(automationWorkflows.status, "on"),
        eq(automationWorkflows.killed, false),
      ),
    );
  return {
    runs_today: r?.today ?? 0,
    failed_today: r?.failed ?? 0,
    awaiting_approval: r?.waiting ?? 0,
    workflows_on: on?.n ?? 0,
    kill_all: !!g?.killAll,
  };
}

export async function usageOfConnector(actor: Actor, connector: string) {
  need(actor, "integrations.view");
  const rows = await actor.db
    .select({
      id: automationWorkflows.id,
      name: automationWorkflows.name,
      status: automationWorkflows.status,
      graph: sql<Graph>`${automationWorkflows.draftGraph}`,
    })
    .from(automationWorkflows)
    .where(eq(automationWorkflows.workspaceId, actor.workspaceId));
  const uses = (g: Graph) =>
    g.nodes.some((n) => {
      if (n.type !== "action") return false;
      const k = String(n.data.kind);
      const ch = String(n.data.channel ?? "");
      return (
        (k === "connector" && n.data.connector === connector) ||
        (k === "post_teams" && connector === "microsoft_365") ||
        (k === "mailchimp_add" && connector === "mailchimp") ||
        (k === "call_webhook" && connector === "custom_webhook") ||
        (k === "send_message" &&
          ((ch === "whatsapp" && ["gupshup", "msg91", "spur"].includes(connector)) ||
            (ch === "sms" && connector === "msg91") ||
            (ch === "email" && connector === "microsoft_365")))
      );
    });
  return {
    workflows: rows
      .filter((r) => uses(r.graph ?? EMPTY_GRAPH))
      .map((r) => ({ id: r.id, name: r.name, status: r.status })),
  };
}
