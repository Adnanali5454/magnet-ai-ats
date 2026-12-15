import { sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "../../db/client";
import { getMlClient } from "../../ml/client";
import { pruneRunHistory, queueCounts } from "../admin";
import { recordBacklogSample } from "../alerts";
import { startedBoss } from "../boss";
import { defineJob, listJobs } from "../registry";

/** Every 5 minutes: database ping, queue depth per queue (feeds the 15 minute backlog alert), ML status, old run history cleanup. */
export const healthSweep = defineJob({
  name: "system.health-sweep",
  label: "Health sweep",
  description:
    "Checks the database, the queues and the ML service, and raises an alert when a queue keeps growing.",
  payload: z.object({}),
  schedule: { cron: "*/5 * * * *" },
  retryLimit: 1,
  expireInSeconds: 120,
  async handler(_p, ctx) {
    const db = getDb();
    await db.execute(sql`select 1`);
    const boss = startedBoss();
    const alerts: string[] = [];
    if (boss) {
      for (const d of listJobs()) {
        const c = await queueCounts(boss, d.name);
        const a = await recordBacklogSample(d.name, c.waiting);
        if (a) alerts.push(a.queue);
      }
    }
    const ml = getMlClient();
    const mlStatus = ml ? (await ml.health()).status : "not_configured";
    await pruneRunHistory(db);
    ctx.log("health sweep done", { mlStatus, backlogAlerts: alerts });
  },
});
