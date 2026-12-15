/** "Score all new applicants" (per job switch, off by default): scoring a new application on arrival, within the AI budget. */
import { eq } from "drizzle-orm";
import { getDb, type Db } from "../db/client";
import { BudgetExceeded } from "../ai/errors";
import { applications, jobs } from "../db/schema";
import { log } from "../log";
import { getJobQueue } from "../queue/service";
import { activeRubricRow, scoreApplication } from "./score";
import { rowToRubric } from "./rubric";

const inlineOn = () =>
  (
    process.env.MAGNET_SCREENING_INLINE ??
    process.env.MAGNET_INTAKE_INLINE ??
    "off"
  ).toLowerCase() === "on";

/** Called after an application is created. Never throws and never blocks the caller. */
export async function maybeAutoScore(db: Db, jobId: string, applicationId: string): Promise<void> {
  try {
    const [job] = await db.select({ on: jobs.autoScoreNew }).from(jobs).where(eq(jobs.id, jobId));
    if (!job?.on) return;
    if (inlineOn()) {
      void processAutoScore(getDb(), applicationId).catch(() => undefined);
      return;
    }
    await getJobQueue().enqueue("screening.score_new", { applicationId });
  } catch (e) {
    log.warn("auto score not queued", { error: e instanceof Error ? e.message : String(e) });
  }
}

export async function processAutoScore(db: Db, applicationId: string): Promise<{ status: string }> {
  const [a] = await db.select().from(applications).where(eq(applications.id, applicationId));
  if (!a || a.status !== "active") return { status: "skipped" };
  const row = await activeRubricRow(db, a.jobId);
  if (!row) return { status: "no_rubric" };
  try {
    await scoreApplication(
      { db, workspaceId: a.workspaceId, label: "screening: new applicant" },
      applicationId,
      { rubric: rowToRubric(row), trigger: "run" },
    );
    return { status: "scored" };
  } catch (e) {
    if (e instanceof BudgetExceeded) {
      log.warn("auto score stopped: AI budget used up", { jobId: a.jobId });
      return { status: "budget" };
    }
    throw e;
  }
}
