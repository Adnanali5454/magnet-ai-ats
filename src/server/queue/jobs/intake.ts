/** Intake jobs: one item at a time (a file or a spreadsheet row). The web process queues, the worker runs. */
import { z } from "zod";
import { getDb } from "../../db/client";
import { notifyIfComplete } from "../../intake/batches";
import { processItem } from "../../intake/pipeline";
import { defineJob } from "../registry";

export const intakeProcessItem = defineJob({
  name: "intake.process_item",
  label: "Read a resume",
  description:
    "Scans, reads, checks for hidden instructions, extracts the profile, finds duplicates and saves the candidate for one uploaded file or spreadsheet row.",
  payload: z.object({ itemId: z.string().uuid() }),
  singletonKey: (p) => p.itemId,
  retryLimit: 2,
  retryDelaySeconds: 20,
  expireInSeconds: 600,
  concurrency: Number(process.env.MAGNET_INTAKE_CONCURRENCY ?? 4),
  async handler(p) {
    const db = getDb();
    const out = await processItem(db, p.itemId);
    await notifyIfComplete(db, p.itemId);
    return { status: out.status };
  },
});
