/**
 * The wrapper every job handler runs through. It validates the payload, takes the per job lock for scheduled jobs, writes one
 * job_runs row per attempt (status, attempts, timings, error, payload summary without secrets) and rethrows failures so pg-boss retries.
 */
import { hostname } from "node:os";
import { eq } from "drizzle-orm";
import type { Job } from "pg-boss";
import type { Db } from "../db/client";
import { jobRuns } from "../db/schema";
import { acquireJobLock, releaseJobLock } from "./locks";
import { type JobDefinition } from "./registry";
import { summarisePayload } from "./summary";
import type { JobTrigger } from "./types";

export const INSTANCE_ID = `${hostname()}:${process.pid}`;
/** Marker added to a payload ("manual" by Run now, "cron" by the schedule) so the run is recorded with its trigger. Removed before validation. */
export const TRIGGER_KEY = "_trigger";

export function logLine(
  level: "info" | "warn" | "error",
  message: string,
  extra: Record<string, unknown> = {},
) {
  const line = JSON.stringify({ level, time: new Date().toISOString(), msg: message, ...extra });
  (level === "error" ? console.error : level === "warn" ? console.warn : console.log)(line);
}

function errorText(e: unknown): string {
  const text = e instanceof Error ? e.message : String(e);
  return text.slice(0, 1000);
}

export async function runJob(db: Db, def: JobDefinition, job: Job<object>): Promise<void> {
  const raw = { ...((job.data ?? {}) as Record<string, unknown>) };
  const marker = raw[TRIGGER_KEY];
  const trigger: JobTrigger = marker === "manual" || marker === "cron" ? marker : "enqueue";
  delete raw[TRIGGER_KEY];
  const attempt = job.retryCount + 1;
  const retryLimit = def.retryLimit ?? 3;
  const started = Date.now();
  const [run] = await db
    .insert(jobRuns)
    .values({
      jobName: def.name,
      queueJobId: job.id,
      trigger,
      status: "running",
      attempt,
      payloadSummary: summarisePayload(raw) as object,
    })
    .returning({ id: jobRuns.id });
  const finish = (status: string, error?: string) =>
    db
      .update(jobRuns)
      .set({
        status,
        error: error ?? null,
        finishedAt: new Date(),
        durationMs: Date.now() - started,
      })
      .where(eq(jobRuns.id, run.id));

  const useLock = !!def.schedule;
  const ttl = def.expireInSeconds ?? 900;
  if (useLock && !(await acquireJobLock(db, def.name, INSTANCE_ID, ttl))) {
    await finish("skipped", "Another run of this job holds the lock");
    logLine("info", "job skipped, lock held", { job: def.name });
    return;
  }
  try {
    const payload = def.payload.parse(raw);
    await def.handler(payload, {
      jobId: job.id,
      attempt,
      signal: job.signal,
      log: (message, extra) => logLine("info", message, { job: def.name, jobId: job.id, ...extra }),
    });
    await finish("completed");
  } catch (e) {
    const text = errorText(e);
    await finish(attempt > retryLimit ? "dead" : "failed", text);
    logLine("error", "job failed", { job: def.name, jobId: job.id, attempt, error: text });
    throw e;
  } finally {
    if (useLock) await releaseJobLock(db, def.name, INSTANCE_ID);
  }
}
