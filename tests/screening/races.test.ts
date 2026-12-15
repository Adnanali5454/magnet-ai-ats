import { beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import { makeActors, openJob } from "../ats/_kit";
import {
  addApplicant,
  approvedRubric,
  drainScoring,
  queue,
  STRONG,
  useCollectingQueue,
  WEAK,
} from "../helpers/screening-kit";
import { applicationScores, scoreRunItems, scoreRuns } from "../../src/server/db/schema";
import { getRun, processScoreItem, startRun } from "../../src/server/screening/runs";
import { scoreApplication } from "../../src/server/screening/score";
import { rowToRubric } from "../../src/server/screening/rubric";
import { activeRubricRow } from "../../src/server/screening/score";
import type { Actor } from "../../src/server/ats/ctx";

const t = setupTestDb("screening");
let P: Record<string, Actor>;
let jobId = "";
const apps: string[] = [];

beforeAll(async () => {
  P = (await makeActors(t)) as never;
  useCollectingQueue();
  jobId = (await openJob(P.recruiter)).id;
  for (let i = 0; i < 4; i++)
    apps.push(
      (
        await addApplicant(P.recruiter, jobId, {
          name: `Racer ${i}`,
          text: i % 2 ? STRONG : WEAK,
          experienceMonths: 36,
          notice: 30,
        })
      ).applicationId,
    );
  await approvedRubric(P.recruiter, jobId);
});

const currentRows = async (appId: string) =>
  (
    await t.db.select().from(applicationScores).where(eq(applicationScores.applicationId, appId))
  ).filter((r) => r.isCurrent);

describe("scoring runs are idempotent", () => {
  it("two people starting a run at once get one run and one plain conflict", async () => {
    const res = await Promise.allSettled([
      startRun(P.recruiter, jobId, { scope: "all", confirm: true }),
      startRun(P.recruiter, jobId, { scope: "all", confirm: true }),
    ]);
    expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const bad = res.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(String(bad.reason?.message)).toMatch(/already in progress/);
    const running = await t.db
      .select()
      .from(scoreRuns)
      .where(and(eq(scoreRuns.jobId, jobId), eq(scoreRuns.status, "running")));
    expect(running).toHaveLength(1);
    const items = await t.db
      .select()
      .from(scoreRunItems)
      .where(eq(scoreRunItems.runId, running[0].id));
    expect(items).toHaveLength(apps.length);
  });

  it("a queue job delivered twice counts once, and a concurrent single score leaves one current row", async () => {
    const rubric = rowToRubric((await activeRubricRow(t.db, jobId))!);
    // duplicate the queued deliveries of the running run
    const jobs = [...queue];
    queue.push(...jobs.map((j) => ({ ...j })));
    await Promise.all([
      drainScoring(t.db, 8),
      ...apps.map((id) =>
        scoreApplication(
          { db: t.db, workspaceId: t.workspaceId, userId: P.recruiter.userId ?? undefined },
          id,
          { rubric, force: true, trigger: "single" },
        ).catch(() => null),
      ),
    ]);
    const [run] = await t.db.select().from(scoreRuns).where(eq(scoreRuns.jobId, jobId));
    const d = await getRun(P.recruiter, run.id);
    expect(d.done + d.failed + d.skipped).toBe(apps.length);
    expect(d.status).toBe("done");
    const items = await t.db.select().from(scoreRunItems).where(eq(scoreRunItems.runId, run.id));
    expect(items.every((i) => ["done", "cached"].includes(i.status))).toBe(true);
    expect(items.every((i) => i.attempts === 1)).toBe(true);
    for (const id of apps) expect(await currentRows(id)).toHaveLength(1);
    // handing the same item to a worker again does nothing
    expect((await processScoreItem(t.db, run.id, apps[0])).status).toBe("duplicate");
    expect((await getRun(P.recruiter, run.id)).done).toBe(d.done);
  });

  it("a finished run lets the next one start", async () => {
    const run = await startRun(P.recruiter, jobId, { scope: "all", confirm: true });
    expect(run.status).toBe("running");
    await drainScoring(t.db, 4);
    expect((await getRun(P.recruiter, run.id)).status).toBe("done");
  });
});
