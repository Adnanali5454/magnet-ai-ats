/** pg-boss lifecycle. The web process starts it in "web" mode (enqueue only); the worker process in "worker" mode (runs handlers, cron, maintenance). */
import { PgBoss } from "pg-boss";
import { databaseUrl } from "../env";
import { DEAD_SUFFIX, listJobs, type JobDefinition } from "./registry";
import { logLine } from "./runner";

export type BossRole = "web" | "worker";
export const QUEUE_SCHEMA = "pgboss";
const DAY = 86_400;

let current: { boss: PgBoss; role: BossRole } | undefined;
let starting: Promise<PgBoss> | undefined;

export function queueOptions(def: JobDefinition) {
  return {
    retryLimit: def.retryLimit ?? 3,
    retryDelay: def.retryDelaySeconds ?? 30,
    retryBackoff: def.retryBackoff ?? true,
    expireInSeconds: def.expireInSeconds ?? 900,
    retentionSeconds: 14 * DAY,
    deleteAfterSeconds: 7 * DAY,
  };
}

/** Create (or update) the queue and its dead letter queue for every registered job. Safe to call many times. */
export async function ensureQueues(
  boss: PgBoss,
  defs: JobDefinition[] = listJobs(),
): Promise<void> {
  for (const def of defs) {
    const dead = `${def.name}${DEAD_SUFFIX}`;
    const existingDead = await boss.getQueue(dead);
    if (!existingDead)
      await boss.createQueue(dead, {
        retentionSeconds: 30 * DAY,
        deleteAfterSeconds: 30 * DAY,
        retryLimit: 0,
      });
    const opts = { ...queueOptions(def), deadLetter: dead };
    const existing = await boss.getQueue(def.name);
    const policy = def.singleton || def.singletonKey || def.schedule ? "short" : "standard";
    if (!existing) await boss.createQueue(def.name, { ...opts, policy });
    else await boss.updateQueue(def.name, opts);
  }
}

export async function startBoss(role: BossRole): Promise<PgBoss> {
  if (current) return current.boss;
  starting ??= (async () => {
    const boss = new PgBoss({
      connectionString: databaseUrl(),
      schema: QUEUE_SCHEMA,
      application_name: `magnet-${role}`,
      max: role === "worker" ? 8 : 3,
      supervise: role === "worker",
      schedule: role === "worker",
      instanceName: role,
    });
    boss.on("error", (e) =>
      logLine("error", "queue error", { error: e instanceof Error ? e.message : String(e) }),
    );
    await boss.start();
    await ensureQueues(boss);
    current = { boss, role };
    return boss;
  })();
  try {
    return await starting;
  } finally {
    starting = undefined;
  }
}

export function startedBoss(): PgBoss | undefined {
  return current?.boss;
}

export async function stopBoss(graceful = true): Promise<void> {
  const c = current;
  current = undefined;
  if (c) await c.boss.stop({ graceful, timeout: 30_000 });
}
