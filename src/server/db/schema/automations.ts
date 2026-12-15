/**
 * Phase 6 part B: Workflow Automation (plan 7.12). A workflow is a graph (trigger, conditions, actions, waits, approvals). Publishing freezes
 * a version; a run always executes the version it started with. A run is a durable cursor over that graph: every step is written to
 * automation_run_steps, and every side effect goes through the automation_effects ledger so a crashed worker can resume without doing
 * anything twice. Docs: docs/AUTOMATIONS.md.
 */
import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { idColumn, timestamps } from "./common";
import { users, workspaces } from "./core";

const ws = () =>
  uuid("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" });
const userRef = (name: string) => uuid(name).references(() => users.id, { onDelete: "set null" });
const tstz = (name: string) => timestamp(name, { withTimezone: true });
const json = (name: string, dflt = "{}") =>
  jsonb(name)
    .notNull()
    .default(sql.raw(`'${dflt}'::jsonb`));

/** status: draft | on | off | error. `trigger_*` and `graph` of the published version are copied here so the dispatcher needs one query. */
export const automationWorkflows = pgTable(
  "automation_workflows",
  {
    id: idColumn(),
    workspaceId: ws(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    status: text("status").notNull().default("draft"),
    folder: text("folder"),
    tags: json("tags", "[]"),
    ownerId: userRef("owner_id"),
    /** the draft being edited (autosaved) */
    draftGraph: json("draft_graph"),
    draftSavedAt: tstz("draft_saved_at"),
    /** safety: maxRunsPerHour, dailySendCap, quietHours {start,end,tz}, bulkApprovalThreshold, maxSteps */
    settings: json("settings"),
    publishedVersionId: uuid("published_version_id"),
    publishedVersion: integer("published_version"),
    triggerType: text("trigger_type"),
    triggerConfig: json("trigger_config"),
    /** per workflow kill switch: while set, nothing starts and running runs stop at their next step */
    killed: boolean("killed").notNull().default(false),
    lastRunAt: tstz("last_run_at"),
    lastError: text("last_error"),
    templateKey: text("template_key"),
    createdBy: userRef("created_by"),
    ...timestamps(),
  },
  (t) => [
    index("automation_workflows_ws_idx").on(t.workspaceId, t.status),
    index("automation_workflows_trigger_idx").on(t.workspaceId, t.triggerType),
  ],
);

/** kind: published | snapshot (a named save point). Rolling back copies a version into the draft; it never edits a version. */
export const automationVersions = pgTable(
  "automation_versions",
  {
    id: idColumn(),
    workspaceId: ws(),
    workflowId: uuid("workflow_id")
      .notNull()
      .references(() => automationWorkflows.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    kind: text("kind").notNull().default("published"),
    graph: jsonb("graph").notNull(),
    settings: json("settings"),
    note: text("note"),
    createdBy: userRef("created_by"),
    ...timestamps(),
  },
  (t) => [uniqueIndex("automation_versions_uq").on(t.workflowId, t.version)],
);

/**
 * status: queued | running | waiting (timer) | awaiting_approval | retrying | succeeded | failed | cancelled | skipped.
 * `cursor` is the whole execution state: { ready: [nodeId], outputs: {nodeId: out}, done: {nodeId: true}, vars }.
 */
export const automationRuns = pgTable(
  "automation_runs",
  {
    id: idColumn(),
    workspaceId: ws(),
    workflowId: uuid("workflow_id")
      .notNull()
      .references(() => automationWorkflows.id, { onDelete: "cascade" }),
    versionId: uuid("version_id"),
    version: integer("version"),
    mode: text("mode").notNull().default("live"), // live | dry_run
    status: text("status").notNull().default("queued"),
    triggerType: text("trigger_type").notNull(),
    eventType: text("event_type"),
    /** unique per workflow: the same event or the same cron minute never starts two runs */
    idempotencyKey: text("idempotency_key").notNull(),
    subjectType: text("subject_type"), // application | candidate | none
    subjectId: uuid("subject_id"),
    candidateId: uuid("candidate_id"),
    input: json("input"),
    cursor: json("cursor"),
    /** automation caused automation: how deep, and which workflows are in the chain (loop guard) */
    depth: integer("depth").notNull().default(0),
    chain: json("chain", "[]"),
    parentRunId: uuid("parent_run_id"),
    attempt: integer("attempt").notNull().default(0),
    stepCount: integer("step_count").notNull().default(0),
    resumeAt: tstz("resume_at"),
    leaseUntil: tstz("lease_until"),
    leasedBy: text("leased_by"),
    startedAt: tstz("started_at"),
    finishedAt: tstz("finished_at"),
    error: text("error"),
    skipReason: text("skip_reason"),
    createdBy: userRef("created_by"),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("automation_runs_idem_uq").on(t.workflowId, t.idempotencyKey),
    index("automation_runs_wf_idx").on(t.workflowId, t.createdAt),
    index("automation_runs_status_idx").on(t.status, t.resumeAt),
    index("automation_runs_subject_idx").on(t.workspaceId, t.subjectId),
  ],
);

/** status: running | ok | failed | retrying | skipped | waiting | approval | would_run (dry run). Input and output are redacted of contact data. */
export const automationRunSteps = pgTable(
  "automation_run_steps",
  {
    id: idColumn(),
    runId: uuid("run_id")
      .notNull()
      .references(() => automationRuns.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    nodeId: text("node_id").notNull(),
    nodeType: text("node_type").notNull(),
    label: text("label"),
    status: text("status").notNull().default("running"),
    attempt: integer("attempt").notNull().default(1),
    input: jsonb("input"),
    output: jsonb("output"),
    error: text("error"),
    effectKey: text("effect_key"),
    startedAt: tstz("started_at")
      .notNull()
      .default(sql`now()`),
    finishedAt: tstz("finished_at"),
    durationMs: integer("duration_ms"),
    ...timestamps(),
  },
  (t) => [uniqueIndex("automation_run_steps_uq").on(t.runId, t.seq)],
);

/**
 * The side effect ledger. `key` is unique: <runId>:<nodeId>:<n>. A step claims its key BEFORE doing anything outside the database and
 * marks it done afterwards. A resumed run finds the key: done means reuse the stored result, started means the outcome is unknown, so the
 * action asks the provider (idempotency key) instead of acting again. kind: send_message | webhook | teams | connector | ai | db.
 */
export const automationEffects = pgTable(
  "automation_effects",
  {
    id: idColumn(),
    workspaceId: ws(),
    key: text("key").notNull(),
    workflowId: uuid("workflow_id"),
    runId: uuid("run_id"),
    nodeId: text("node_id"),
    kind: text("kind").notNull(),
    status: text("status").notNull().default("started"), // started | done | failed
    result: jsonb("result"),
    candidateId: uuid("candidate_id"),
    channel: text("channel"),
    /** set when the candidate answers after a message; the no-reply trigger reads it */
    repliedAt: tstz("replied_at"),
    noReplyFiredAt: tstz("no_reply_fired_at"),
    attempts: integer("attempts").notNull().default(0),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("automation_effects_key_uq").on(t.key),
    index("automation_effects_send_idx").on(t.workspaceId, t.kind, t.createdAt),
    index("automation_effects_cand_idx").on(t.candidateId, t.kind),
  ],
);

/** One row per workspace: the global kill switch. */
export const automationSettings = pgTable(
  "automation_settings",
  {
    id: idColumn(),
    workspaceId: ws(),
    killAll: boolean("kill_all").notNull().default(false),
    killedBy: userRef("killed_by"),
    killedAt: tstz("killed_at"),
    lastCronTickAt: tstz("last_cron_tick_at"),
    ...timestamps(),
  },
  (t) => [uniqueIndex("automation_settings_ws_uq").on(t.workspaceId)],
);

/** Composio triggers Magnet subscribed to (two way). One row per subscription; events arrive at the connector's inbound webhook. */
export const composioTriggers = pgTable(
  "composio_triggers",
  {
    id: idColumn(),
    workspaceId: ws(),
    slug: text("slug").notNull(),
    instanceId: text("instance_id"),
    config: json("config"),
    enabled: boolean("enabled").notNull().default(true),
    lastEventAt: tstz("last_event_at"),
    createdBy: userRef("created_by"),
    ...timestamps(),
  },
  (t) => [uniqueIndex("composio_triggers_uq").on(t.workspaceId, t.slug)],
);

/** Mailchimp audience links: a talent pool or tag mapped to an audience, synced only for people with marketing consent. */
export const mailchimpLinks = pgTable(
  "mailchimp_links",
  {
    id: idColumn(),
    workspaceId: ws(),
    poolId: uuid("pool_id"),
    audienceId: text("audience_id").notNull(),
    audienceName: text("audience_name"),
    lastSyncAt: tstz("last_sync_at"),
    lastResult: json("last_result"),
    ...timestamps(),
  },
  (t) => [uniqueIndex("mailchimp_links_uq").on(t.workspaceId, t.audienceId, t.poolId)],
);
