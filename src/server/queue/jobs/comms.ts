/** Communication hub jobs: the sender, the sequence runner and the bulk send settler. All of them are safe on several workers. */
import { z } from "zod";
import { getDb } from "../../db/client";
import { settleBulk } from "../../comms/bulk";
import { dispatchAll } from "../../comms/dispatch";
import { runDueEnrollments } from "../../comms/sequences";
import { defineJob } from "../registry";

export const commsDispatch = defineJob({
  name: "comms.dispatch",
  label: "Send queued messages",
  description:
    "Every minute: sends queued messages through the switched-on providers in failover order, checks opt-outs again just before each send, and returns messages from a crashed worker to the queue.",
  payload: z.object({}),
  schedule: { cron: "* * * * *" },
  singleton: true,
  retryLimit: 1,
  expireInSeconds: 300,
  concurrency: 1,
  async handler() {
    return dispatchAll(getDb(), { budgetMs: 50_000 });
  },
});

export const commsSequences = defineJob({
  name: "comms.sequences",
  label: "Run message sequences",
  description:
    "Every minute: moves sequences one step (stop on reply, stage change and opt-out first), queues the next approved template, and closes finished bulk sends.",
  payload: z.object({}),
  schedule: { cron: "* * * * *" },
  singleton: true,
  retryLimit: 1,
  expireInSeconds: 300,
  concurrency: 1,
  async handler() {
    const db = getDb();
    const r = await runDueEnrollments(db);
    await settleBulk(db);
    return r;
  },
});
