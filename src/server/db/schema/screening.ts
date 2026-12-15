/**
 * Phase 2 part A: AI screening and shortlisting. Score runs (bulk scoring), blind-mode reveals, decision signals for the learning
 * suggestions, weight suggestions, fairness reports and the optional self-declaration table. The self-declaration table is NEVER read by
 * scoring code (a test greps for it); it only feeds the fairness monitor.
 */
import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { idColumn, timestamps } from "./common";
import { users, workspaces } from "./core";
import { applications, candidates } from "./candidates";
import { jobs } from "./ats";

const ws = () =>
  uuid("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" });
const userRef = (name: string) => uuid(name).references(() => users.id, { onDelete: "set null" });

/** One bulk scoring run for a job: estimate first, then a person confirms, then one queue job per application. */
export const scoreRuns = pgTable(
  "score_runs",
  {
    id: idColumn(),
    workspaceId: ws(),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    rubricVersion: integer("rubric_version").notNull(),
    scope: text("scope").notNull(), // new | all | stale | selected
    // estimated | running | done | cancelled | budget_stopped | failed
    status: text("status").notNull().default("running"),
    total: integer("total").notNull().default(0),
    doneCount: integer("done_count").notNull().default(0),
    cachedCount: integer("cached_count").notNull().default(0),
    failedCount: integer("failed_count").notNull().default(0),
    skippedCount: integer("skipped_count").notNull().default(0),
    estimateUsd: numeric("estimate_usd", { precision: 10, scale: 4 }).notNull().default("0"),
    costUsd: numeric("cost_usd", { precision: 10, scale: 6 }).notNull().default("0"),
    trigger: text("trigger").notNull().default("manual"), // manual | auto_new | rubric_change | api
    message: text("message"),
    applicationIds: jsonb("application_ids")
      .notNull()
      .default(sql`'[]'::jsonb`),
    createdBy: userRef("created_by"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    index("score_runs_job_idx").on(t.jobId, t.createdAt),
    // one active run per job: a double click or a second tab cannot start a second one
    uniqueIndex("score_runs_one_running_uq")
      .on(t.jobId)
      .where(sql`${t.status} = 'running'`),
  ],
);

/**
 * One row per application of a run. The run's counters and cost are derived from these rows, so a redelivered queue message cannot count
 * twice. status: pending | running | done | cached | failed | skipped.
 */
export const scoreRunItems = pgTable(
  "score_run_items",
  {
    id: idColumn(),
    runId: uuid("run_id")
      .notNull()
      .references(() => scoreRuns.id, { onDelete: "cascade" }),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    status: text("status").notNull().default("pending"),
    costUsd: numeric("cost_usd", { precision: 10, scale: 6 }).notNull().default("0"),
    attempts: integer("attempts").notNull().default(0),
    error: text("error"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("score_run_items_uq").on(t.runId, t.applicationId),
    index("score_run_items_status_idx").on(t.runId, t.status),
  ],
);

/** A person un-blinded one application (name, photo, college and address become visible to them). Audited too. */
export const blindReveals = pgTable(
  "blind_reveals",
  {
    id: idColumn(),
    workspaceId: ws(),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    reason: text("reason").notNull(),
    ...timestamps(),
  },
  (t) => [uniqueIndex("blind_reveals_uq").on(t.applicationId, t.userId)],
);

/** A human decision captured with the score at that moment: the only input of the weight suggestions. Never changes a stage. */
export const screeningDecisions = pgTable(
  "screening_decisions",
  {
    id: idColumn(),
    workspaceId: ws(),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    decision: text("decision").notNull(), // advanced | rejected
    matchScore: numeric("match_score", { precision: 5, scale: 2 }),
    rubricVersion: integer("rubric_version"),
    scores: jsonb("scores")
      .notNull()
      .default(sql`'{}'::jsonb`), // {criterionKey: score|null}
    decidedBy: userRef("decided_by"),
    ...timestamps(),
  },
  (t) => [
    index("screening_decisions_job_idx").on(t.jobId, t.createdAt),
    uniqueIndex("screening_decisions_app_uq").on(t.applicationId, t.decision),
  ],
);

/** A suggested weight change. Only a suggestion: a person accepts (creates a new approved rubric version) or dismisses. */
export const weightSuggestions = pgTable(
  "weight_suggestions",
  {
    id: idColumn(),
    workspaceId: ws(),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    criterionKey: text("criterion_key").notNull(),
    direction: text("direction").notNull(), // raise | lower
    fromWeight: numeric("from_weight", { precision: 5, scale: 2 }).notNull(),
    toWeight: numeric("to_weight", { precision: 5, scale: 2 }).notNull(),
    message: text("message").notNull(),
    evidence: jsonb("evidence")
      .notNull()
      .default(sql`'{}'::jsonb`),
    rubricVersion: integer("rubric_version").notNull(),
    status: text("status").notNull().default("pending"), // pending | accepted | dismissed
    decidedBy: userRef("decided_by"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("weight_suggestions_uq").on(t.jobId, t.rubricVersion, t.criterionKey, t.direction),
  ],
);

/**
 * Optional, consented self-declaration (for example gender or a community category). Nothing is collected yet. Rows exist only for the
 * fairness monitor; scoring, ranking, blind mode and the AI gateway never read this table.
 */
export const demographicDeclarations = pgTable(
  "demographic_declarations",
  {
    id: idColumn(),
    workspaceId: ws(),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    field: text("field").notNull(), // gender | age_band | category | disability | other
    value: text("value").notNull(),
    consentGiven: boolean("consent_given").notNull().default(true),
    consentTextVersion: text("consent_text_version"),
    withdrawnAt: timestamp("withdrawn_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [uniqueIndex("demographic_declarations_uq").on(t.candidateId, t.field)],
);

export const fairnessReports = pgTable(
  "fairness_reports",
  {
    id: idColumn(),
    workspaceId: ws(),
    jobId: uuid("job_id").references(() => jobs.id, { onDelete: "cascade" }),
    jobFamily: text("job_family"),
    periodStart: timestamp("period_start", { withTimezone: true }).notNull(),
    periodEnd: timestamp("period_end", { withTimezone: true }).notNull(),
    kind: text("kind").notNull().default("monthly"), // monthly | on_demand | promotion_check
    alert: boolean("alert").notNull().default(false),
    data: jsonb("data")
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdBy: userRef("created_by"),
    ...timestamps(),
  },
  (t) => [index("fairness_reports_ws_idx").on(t.workspaceId, t.createdAt)],
);
