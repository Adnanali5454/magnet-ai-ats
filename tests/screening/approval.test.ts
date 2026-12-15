/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import { makeActors, openJob } from "../ats/_kit";
import { approvedRubric, RUBRIC, useCollectingQueue } from "../helpers/screening-kit";
import { jobCriteria, weightSuggestions } from "../../src/server/db/schema";
import { approveRubric } from "../../src/server/screening/approve";
import { saveRubric } from "../../src/server/screening/rubric";
import { respondToSuggestion } from "../../src/server/screening/learning";
import * as J from "../../src/server/ats/jobs";
import type { Actor } from "../../src/server/ats/ctx";

const t = setupTestDb("screening");
let P: Record<string, Actor>;
let jobId = "";
beforeAll(async () => {
  P = (await makeActors(t)) as never;
  useCollectingQueue();
  jobId = (await openJob(P.recruiter)).id;
  await approvedRubric(P.recruiter, jobId);
});

describe("only a person in the web app approves a rubric", () => {
  it("refuses approval of a human written version without a session", async () => {
    const v: any = await saveRubric(P.recruiter, jobId, {
      ...RUBRIC,
      criteria: RUBRIC.criteria.map((c, i) => (i === 0 ? { ...c, weight: 9 } : c)),
    });
    expect(v.ai_origin).toBe(false);
    await expect(
      approveRubric(P.recruiter, jobId, v.version, { viaSession: false }),
    ).rejects.toThrow(/web app/);
    await expect(approveRubric(P.recruiter, jobId, v.version)).rejects.toThrow(/web app/);
    const rows = await t.db.select().from(jobCriteria).where(eq(jobCriteria.jobId, jobId));
    expect(rows.find((r) => r.version === v.version)!.approvedAt).toBeNull();
  });

  it("accepting a weight suggestion needs a session, leaves no stray draft, and expires when the rubric moved on", async () => {
    const before = (await t.db.select().from(jobCriteria).where(eq(jobCriteria.jobId, jobId)))
      .length;
    const active = (await t.db.select().from(jobCriteria).where(eq(jobCriteria.jobId, jobId)))
      .filter((r) => r.approvedAt)
      .sort((a, b) => b.version - a.version)[0];
    const key = (active.criteria as any[])[0].key;
    const [sg] = await t.db
      .insert(weightSuggestions)
      .values({
        workspaceId: t.workspaceId,
        jobId,
        criterionKey: key,
        direction: "raise",
        fromWeight: "8",
        toWeight: "10",
        message: "test",
        rubricVersion: active.version - 1,
      })
      .returning();
    await expect(
      respondToSuggestion(P.recruiter, sg.id, true, { viaSession: false }),
    ).rejects.toThrow(/web app/);
    expect((await t.db.select().from(jobCriteria).where(eq(jobCriteria.jobId, jobId))).length).toBe(
      before,
    );
    // made against an older version: conflict, marked expired, nothing saved
    await expect(
      respondToSuggestion(P.recruiter, sg.id, true, { viaSession: true }),
    ).rejects.toThrow(/changed/);
    const [after] = await t.db
      .select()
      .from(weightSuggestions)
      .where(eq(weightSuggestions.id, sg.id));
    expect(after.status).toBe("expired");
    expect((await t.db.select().from(jobCriteria).where(eq(jobCriteria.jobId, jobId))).length).toBe(
      before,
    );
  });

  it("the older criteria endpoint cannot approve without a session and refuses protected attributes", async () => {
    const before = (await t.db.select().from(jobCriteria).where(eq(jobCriteria.jobId, jobId)))
      .length;
    await expect(
      J.setCriteria(P.recruiter, jobId, { criteria: [{ label: "SQL", weight: 3 }], approve: true }),
    ).rejects.toThrow(/web app/);
    await expect(
      J.setCriteria(P.recruiter, jobId, {
        criteria: [{ label: "Under 30 years of age", weight: 3 }],
      }),
    ).rejects.toThrow(/cannot be about/);
    expect((await t.db.select().from(jobCriteria).where(eq(jobCriteria.jobId, jobId))).length).toBe(
      before,
    );
  });
});
