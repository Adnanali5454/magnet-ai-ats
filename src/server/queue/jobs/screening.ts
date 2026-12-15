/** Screening jobs: score one application of a bulk run, score a new applicant, and the monthly fairness report. */
import { z } from "zod";
import { sql } from "drizzle-orm";
import { getDb } from "../../db/client";
import { processAutoScore } from "../../screening/auto";
import { monthlyFairnessRun } from "../../screening/fairness";
import { processScoreItem } from "../../screening/runs";
import { defineJob } from "../registry";

export const screeningScoreApplication = defineJob({
  name: "screening.score_application",
  label: "Score an application",
  description:
    "Scores one application of a bulk run against the approved rubric and updates the run's progress.",
  payload: z.object({ runId: z.string().uuid(), applicationId: z.string().uuid() }),
  singletonKey: (p) => `${p.runId}:${p.applicationId}`,
  retryLimit: 1,
  retryDelaySeconds: 15,
  expireInSeconds: 300,
  concurrency: Number(process.env.MAGNET_SCREENING_CONCURRENCY ?? 8),
  async handler(p) {
    return processScoreItem(getDb(), p.runId, p.applicationId);
  },
});

export const screeningScoreNew = defineJob({
  name: "screening.score_new",
  label: "Score a new applicant",
  description:
    "Scores a new application when the job's score-new-applicants switch is on. Respects the AI budget.",
  payload: z.object({ applicationId: z.string().uuid() }),
  singletonKey: (p) => p.applicationId,
  retryLimit: 2,
  retryDelaySeconds: 30,
  expireInSeconds: 300,
  concurrency: Number(process.env.MAGNET_SCREENING_CONCURRENCY ?? 8),
  async handler(p) {
    return processAutoScore(getDb(), p.applicationId);
  },
});

export const screeningFairnessReport = defineJob({
  name: "screening.fairness_report",
  label: "Monthly fairness report",
  description:
    "On the 1st of each month: pass rates and adverse impact ratios by college tier and declared fields, per job family. Alerts when a gap crosses the threshold.",
  payload: z.object({}),
  schedule: { cron: "0 6 1 * *" },
  retryLimit: 1,
  expireInSeconds: 900,
  async handler() {
    const db = getDb();
    const rows = await db.execute<{ id: string }>(sql`select id from workspaces where active`);
    let reports = 0;
    let alerts = 0;
    for (const w of rows) {
      const r = await monthlyFairnessRun(db, w.id);
      reports += r.reports;
      alerts += r.alerts;
    }
    return { reports, alerts };
  },
});
