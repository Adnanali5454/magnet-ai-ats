import { index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { idColumn, timestamps } from "./common";

/**
 * Run history of background jobs, written by the queue wrapper (src/server/queue/runner.ts). One row per attempt.
 * `payload_summary` is a redacted, truncated view of the payload (secret looking keys are replaced, long values cut).
 * status: running | completed | failed (will be retried) | dead (retries used up, moved to the dead letter queue) | skipped (lock held elsewhere).
 */
export const jobRuns = pgTable(
  "job_runs",
  {
    id: idColumn(),
    jobName: text("job_name").notNull(),
    queueJobId: text("queue_job_id"),
    trigger: text("trigger").notNull().default("enqueue"), // cron | enqueue | manual
    status: text("status").notNull().default("running"),
    attempt: integer("attempt").notNull().default(1),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    durationMs: integer("duration_ms"),
    error: text("error"),
    payloadSummary: jsonb("payload_summary"),
    ...timestamps(),
  },
  (t) => [
    index("job_runs_name_started_idx").on(t.jobName, t.startedAt),
    index("job_runs_status_idx").on(t.status, t.startedAt),
  ],
);

/** Per job lock so a cron job never runs twice at once, even with several workers. A lock past `locked_until` can be taken over. */
export const jobLocks = pgTable(
  "job_locks",
  {
    id: idColumn(),
    name: text("name").notNull(),
    lockedBy: text("locked_by").notNull(),
    lockedUntil: timestamp("locked_until", { withTimezone: true }).notNull(),
    ...timestamps(),
  },
  (t) => [uniqueIndex("job_locks_name_uq").on(t.name)],
);

/** AI response cache by input hash (plan 5.2). `output_encrypted` is an encrypted envelope: outputs can contain candidate details. */
export const aiCache = pgTable(
  "ai_cache",
  {
    id: idColumn(),
    inputHash: text("input_hash").notNull(),
    task: text("task").notNull(),
    promptVersion: text("prompt_version").notNull(),
    model: text("model").notNull(),
    outputEncrypted: text("output_encrypted").notNull(),
    hits: integer("hits").notNull().default(0),
    lastHitAt: timestamp("last_hit_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("ai_cache_hash_uq").on(t.inputHash),
    index("ai_cache_created_idx").on(t.createdAt),
  ],
);

export type JobRunRow = typeof jobRuns.$inferSelect;
