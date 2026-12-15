/** Assessment jobs: grade a submitted attempt (code runs, AI suggestions), close attempts whose time ran out, reminders, snapshot retention. */
import { z } from "zod";
import { and, eq, lt } from "drizzle-orm";
import { getDb } from "../../db/client";
import { assessmentAttempts } from "../../db/schema";
import { finalizeAttempt, processGrading } from "../../assessments/grading";
import { runReminders } from "../../assessments/invites";
import { purgeSnapshots } from "../../assessments/integrity";
import { defineJob } from "../registry";

export const assessmentsGradeAttempt = defineJob({
  name: "assessments.grade_attempt",
  label: "Grade a test attempt",
  description:
    "Runs the code tests on the sandbox and asks the AI for grading suggestions on open answers. A person confirms them.",
  payload: z.object({ attemptId: z.string().uuid() }),
  singletonKey: (p) => p.attemptId,
  retryLimit: 2,
  retryDelaySeconds: 30,
  expireInSeconds: 300,
  concurrency: Number(process.env.MAGNET_ASSESS_CONCURRENCY ?? 6),
  async handler(p) {
    return processGrading(getDb(), p.attemptId);
  },
});

export const assessmentsCloseExpired = defineJob({
  name: "assessments.close_expired",
  label: "Close timed out tests",
  description:
    "Submits tests whose time is up when the candidate closed the page, so the result is never lost.",
  payload: z.object({}),
  schedule: { cron: "*/5 * * * *" },
  retryLimit: 1,
  expireInSeconds: 300,
  async handler() {
    const db = getDb();
    const late = await db
      .select({ id: assessmentAttempts.id })
      .from(assessmentAttempts)
      .where(
        and(
          eq(assessmentAttempts.status, "in_progress"),
          lt(assessmentAttempts.deadlineAt, new Date(Date.now() - 10_000)),
        ),
      )
      .limit(500);
    for (const a of late) await finalizeAttempt(db, a.id, "time_up");
    return { closed: late.length };
  },
});

export const assessmentsReminders = defineJob({
  name: "assessments.reminders",
  label: "Test reminders",
  description:
    "Reminds candidates who have not finished their test (at most two reminders a day apart) and expires old links.",
  payload: z.object({}),
  schedule: { cron: "0 * * * *" },
  retryLimit: 1,
  expireInSeconds: 600,
  async handler() {
    return runReminders(getDb());
  },
});

export const assessmentsPurgeSnapshots = defineJob({
  name: "assessments.purge_snapshots",
  label: "Delete old webcam snapshots",
  description: "Deletes webcam snapshots taken during tests after 30 days.",
  payload: z.object({}),
  schedule: { cron: "20 3 * * *" },
  retryLimit: 1,
  expireInSeconds: 600,
  async handler() {
    return purgeSnapshots(getDb());
  },
});
