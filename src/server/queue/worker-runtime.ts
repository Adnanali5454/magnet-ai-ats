/** Starts the handlers and the schedules. Used by src/worker.ts and by tests. */
import type { Job } from "pg-boss";
import { getDb } from "../db/client";
import { startBoss, stopBoss } from "./boss";
import { registerBuiltinJobs } from "./jobs";
import { listJobs } from "./registry";
import { runJob } from "./runner";
import { syncSchedules } from "./service";

export async function startWorker(opts: { pollSeconds?: number } = {}) {
  registerBuiltinJobs();
  const boss = await startBoss("worker");
  const db = getDb();
  for (const def of listJobs()) {
    await boss.work(
      def.name,
      {
        pollingIntervalSeconds: opts.pollSeconds ?? 2,
        localConcurrency: def.concurrency ?? (def.schedule ? 1 : 4),
        batchSize: 1,
      },
      async (jobs: Job<object>[]) => {
        for (const job of jobs) await runJob(db, def, job);
      },
    );
  }
  await syncSchedules(boss);
  return { boss, stop: () => stopBoss(true) };
}
