/** Workflow jobs: work one run, and the one minute sweep (due runs, cron triggers, no-reply scan, approvals that expired). */
import { z } from "zod";
import { getDb } from "../../db/client";
import { dueRunIds, executeRun, expireApprovals } from "../../automations/engine";
import { scanNoReply } from "../../automations/noreply";
import { fireDueSchedules } from "../../automations/schedule";
import { defineJob } from "../registry";

export const automationsRun = defineJob({
  name: "automations.run",
  label: "Run a workflow",
  description:
    "Works one workflow run step by step. A run that waits or needs a person is parked and picked up again later.",
  payload: z.object({ runId: z.string().uuid() }),
  singletonKey: (p) => p.runId,
  retryLimit: 2,
  retryDelaySeconds: 30,
  expireInSeconds: 600,
  concurrency: Number(process.env.MAGNET_AUTOMATION_CONCURRENCY ?? 4),
  async handler(p) {
    return executeRun(getDb(), p.runId);
  },
});

export const automationsTick = defineJob({
  name: "automations.tick",
  label: "Workflow sweep",
  description:
    "Every minute: starts scheduled workflows, wakes runs whose wait is over, resumes runs whose worker stopped, retries failed steps, starts no-reply workflows and expires old approvals.",
  payload: z.object({}),
  schedule: { cron: "* * * * *" },
  retryLimit: 1,
  expireInSeconds: 300,
  async handler() {
    const db = getDb();
    const started = await fireDueSchedules(db);
    const noReply = await scanNoReply(db);
    const expired = await expireApprovals(db);
    let worked = 0;
    for (const id of await dueRunIds(db, new Date(), 100)) {
      const r = await executeRun(db, id);
      if (r.status !== "not_claimed") worked++;
    }
    return { started: started.length, no_reply: noReply, expired, worked };
  },
});
