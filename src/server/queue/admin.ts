/** Read and manage the queue for Settings > Jobs: counts, schedules with last and next run, failed jobs, retry, cancel, run now. */
import { desc, eq, lt } from "drizzle-orm";
import type { PgBoss } from "pg-boss";
import type { Db } from "../db/client";
import { jobRuns } from "../db/schema";
import { activeBacklogQueues } from "./alerts";
import { DEFAULT_TZ, describeCron, nextRuns } from "./cron";
import { DEAD_SUFFIX, getJob, listJobs } from "./registry";
import { TRIGGER_KEY } from "./runner";
import { summarisePayload } from "./summary";
import type {
  FailedJobInfo,
  JobRunSummary,
  QueueCounts,
  QueueOverview,
  ScheduledJobInfo,
} from "./types";

export function toRunSummary(r: typeof jobRuns.$inferSelect): JobRunSummary {
  return {
    id: r.id,
    jobName: r.jobName,
    status: r.status as JobRunSummary["status"],
    trigger: r.trigger as JobRunSummary["trigger"],
    attempt: r.attempt,
    startedAt: r.startedAt.toISOString(),
    finishedAt: r.finishedAt?.toISOString() ?? null,
    durationMs: r.durationMs,
    error: r.error,
    payloadSummary: r.payloadSummary,
  };
}

export async function queueCounts(boss: PgBoss, name: string): Promise<QueueCounts> {
  const [main] = await boss.getQueueStats(name, { force: true });
  const [dead] = await boss.getQueueStats(`${name}${DEAD_SUFFIX}`, { force: true });
  return {
    name,
    waiting: main?.queuedCount ?? 0,
    active: main?.activeCount ?? 0,
    failed: main?.failedCount ?? 0,
    dead: dead?.queuedCount ?? 0,
  };
}

export async function runHistory(
  db: Db,
  jobName: string | undefined,
  limit = 30,
): Promise<JobRunSummary[]> {
  const q = db.select().from(jobRuns);
  const rows = await (jobName ? q.where(eq(jobRuns.jobName, jobName)) : q)
    .orderBy(desc(jobRuns.startedAt))
    .limit(Math.min(limit, 200));
  return rows.map(toRunSummary);
}

export async function overview(db: Db, boss: PgBoss): Promise<QueueOverview> {
  const defs = listJobs();
  const queues: QueueCounts[] = [];
  for (const d of defs) queues.push(await queueCounts(boss, d.name));
  const schedules: ScheduledJobInfo[] = [];
  for (const d of defs.filter((x) => x.schedule)) {
    const tz = d.schedule!.tz ?? DEFAULT_TZ;
    const [last] = await runHistory(db, d.name, 1);
    schedules.push({
      name: d.name,
      label: d.label,
      description: d.description,
      cron: d.schedule!.cron,
      human: describeCron(d.schedule!.cron, tz),
      tz,
      nextRun: nextRuns(d.schedule!.cron, tz, 1)[0]?.toISOString() ?? null,
      lastRun: last ?? null,
    });
  }
  const instances = (await boss.getInstances()).filter((i) => i.name === "worker" && i.live);
  const lastSeen = instances.map((i) => i.heartbeatOn.getTime()).sort((a, b) => b - a)[0];
  const backlog = activeBacklogQueues();
  return {
    workers: {
      running: instances.length,
      lastSeen: lastSeen ? new Date(lastSeen).toISOString() : null,
    },
    queues,
    schedules,
    alert: { active: backlog.length > 0, queues: backlog },
  };
}

/** Jobs that used all their retries (they sit in the dead letter queue). */
export async function failedJobs(
  boss: PgBoss,
  queue?: string,
  limit = 50,
): Promise<FailedJobInfo[]> {
  const out: FailedJobInfo[] = [];
  for (const d of listJobs()) {
    if (queue && d.name !== queue) continue;
    const jobs = await boss.findJobs(`${d.name}${DEAD_SUFFIX}`, { limit });
    for (const j of jobs) {
      const output = j.output as { message?: string } | null;
      out.push({
        queue: d.name,
        id: j.id,
        state: "dead",
        failedAt: j.completedOn?.toISOString() ?? j.createdOn.toISOString(),
        retryCount: j.retryCount,
        error: output?.message ? String(output.message).slice(0, 500) : null,
        payloadSummary: summarisePayload(j.data),
      });
    }
  }
  return out.sort((a, b) => String(b.failedAt).localeCompare(String(a.failedAt))).slice(0, limit);
}

/** Put a dead job back on its queue (a fresh job with the same payload) and remove it from the dead letter queue. */
export async function retryDeadJob(
  boss: PgBoss,
  queue: string,
  id: string,
): Promise<string | null> {
  if (!getJob(queue)) throw new Error(`Unknown job: ${queue}`);
  const dead = `${queue}${DEAD_SUFFIX}`;
  const [job] = await boss.findJobs(dead, { id });
  if (!job) throw new Error("That job is no longer in the dead letter list");
  const data = { ...(job.data as object), [TRIGGER_KEY]: "manual" };
  const newId = await boss.send(queue, data);
  await boss.deleteJob(dead, id);
  return newId;
}

export async function cancelJob(boss: PgBoss, queue: string, id: string): Promise<void> {
  if (!getJob(queue)) throw new Error(`Unknown job: ${queue}`);
  await boss.cancel(queue, id);
}

/** Waiting (not yet started) jobs of a queue, oldest first. */
export async function waitingJobs(boss: PgBoss, queue: string, limit = 50) {
  if (!getJob(queue)) throw new Error(`Unknown job: ${queue}`);
  const jobs = await boss.findJobs(queue, { queued: true, limit });
  return jobs.map((j) => ({
    id: j.id,
    createdAt: j.createdOn.toISOString(),
    payloadSummary: summarisePayload(j.data),
  }));
}

/** "Run now" for a job with a schedule (or any job whose payload accepts {}). */
export async function runNow(boss: PgBoss, name: string): Promise<string | null> {
  const def = getJob(name);
  if (!def) throw new Error(`Unknown job: ${name}`);
  const data = def.payload.parse({}) as object;
  return boss.send(name, { ...data, [TRIGGER_KEY]: "manual" });
}

export async function pruneRunHistory(db: Db, olderThanDays = 90): Promise<void> {
  await db
    .delete(jobRuns)
    .where(lt(jobRuns.startedAt, new Date(Date.now() - olderThanDays * 86_400_000)));
}
