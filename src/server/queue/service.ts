/** The JobQueue implementation on pg-boss, plus schedule syncing. The web process and the worker both use `getJobQueue()`. */
import type { PgBoss } from "pg-boss";
import { startBoss, startedBoss } from "./boss";
import { DEFAULT_TZ, validateCron } from "./cron";
import { getJob, listJobs } from "./registry";
import { TRIGGER_KEY } from "./runner";
import type { EnqueueOptions, JobQueue, ScheduleOptions } from "./types";

async function boss(): Promise<PgBoss> {
  return startedBoss() ?? (await startBoss("web"));
}

export class PgBossQueue implements JobQueue {
  async enqueue(name: string, payload: unknown = {}, options: EnqueueOptions = {}) {
    const def = getJob(name);
    if (!def) throw new Error(`Unknown job: ${name}`);
    const data = def.payload.parse(payload) as object;
    const singletonKey = options.singletonKey ?? def.singletonKey?.(data);
    return (await boss()).send(name, data, {
      ...(singletonKey ? { singletonKey } : {}),
      ...(options.startAfter !== undefined ? { startAfter: options.startAfter } : {}),
      ...(options.priority !== undefined ? { priority: options.priority } : {}),
      ...(options.retryLimit !== undefined ? { retryLimit: options.retryLimit } : {}),
    });
  }

  async schedule(name: string, cron: string, payload: unknown = {}, options: ScheduleOptions = {}) {
    const def = getJob(name);
    if (!def) throw new Error(`Unknown job: ${name}`);
    const tz = options.tz ?? DEFAULT_TZ;
    validateCron(cron, tz);
    const data = def.payload.parse(payload) as object;
    await (await boss()).schedule(name, cron.trim(), { ...data, [TRIGGER_KEY]: "cron" }, { tz });
  }
}

let shared: JobQueue | undefined;
export function getJobQueue(): JobQueue {
  shared ??= new PgBossQueue();
  return shared;
}
/** Tests and other modules can swap the queue (for example a fake that records jobs). */
export function setJobQueue(q: JobQueue | undefined): void {
  shared = q;
}

/** Make the database schedules match the registry: add or update the scheduled jobs, remove schedules of jobs that no longer have one. */
export async function syncSchedules(b: PgBoss): Promise<void> {
  const wanted = new Map(
    listJobs()
      .filter((d) => d.schedule)
      .map((d) => [d.name, d.schedule!]),
  );
  const have = await b.getSchedules();
  for (const s of have) {
    if (!wanted.has(s.name) && getJob(s.name)) await b.unschedule(s.name);
  }
  for (const [name, sched] of wanted) {
    const tz = sched.tz ?? DEFAULT_TZ;
    validateCron(sched.cron, tz);
    const def = getJob(name)!;
    const data = def.payload.parse({}) as object;
    await b.schedule(name, sched.cron, { ...data, [TRIGGER_KEY]: "cron" }, { tz });
  }
}
