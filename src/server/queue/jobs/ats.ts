/** ATS jobs: SLA nudges every 15 minutes (one task per application and stage past its SLA, see ats/applications.ts). */
import { z } from "zod";
import { sql } from "drizzle-orm";
import { getDb } from "../../db/client";
import { createSlaNudges } from "../../ats/applications";
import { defineJob } from "../registry";

export const atsSlaNudges = defineJob({
  name: "ats.sla_nudges",
  label: "SLA nudges",
  description:
    "Creates a task for the owner when a candidate has waited longer than the stage SLA. A task is only created once per stage.",
  payload: z.object({}),
  schedule: { cron: "*/15 * * * *" },
  retryLimit: 1,
  expireInSeconds: 300,
  async handler() {
    const db = getDb();
    const rows = await db.execute<{ id: string }>(sql`select id from workspaces where active`);
    let created = 0;
    for (const w of rows) created += await createSlaNudges(db, w.id);
    return { created };
  },
});
