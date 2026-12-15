/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import * as A from "../../src/server/ats/applications";
import * as J from "../../src/server/ats/jobs";
import { applications, jobs } from "../../src/server/db/schema";
import { makeActors, newCandidate, openJob, stageByName } from "./_kit";
import type { Actor } from "../../src/server/ats/ctx";
import { createDb } from "../../src/server/db/client";

/** Phase 1A review carry-overs: parallel stage moves, headcount on Hired, description edit holds an open job. */
const t = setupTestDb("ats");
let P: Record<string, Actor>;
beforeAll(async () => {
  P = await makeActors(t);
});

describe("two simultaneous moves of one card (#9)", () => {
  it("apply exactly one, using real parallel connections", async () => {
    const j = await openJob(P.recruiter, { title: "Parallel Moves" });
    const screen = await stageByName(P.recruiter, j.id, "Screen");
    const tech = await stageByName(P.recruiter, j.id, "Technical round");
    for (let round = 0; round < 8; round++) {
      const c = await newCandidate(P.recruiter);
      const app = await A.addApplication(P.recruiter, { candidateId: c.id, jobId: j.id });
      // Hold the row lock in a third connection so both moves read the old stage and then collide on the UPDATE:
      // exactly the overlap that the "still in the stage I read" guard must resolve.
      const other = { ...P.recruiter, db: createDb(t.url, 2).db } as Actor;
      let pending: Promise<PromiseSettledResult<unknown>[]> = Promise.resolve([]);
      await t.sql.begin(async (tx) => {
        await tx`select id from applications where id = ${app.id} for update`;
        pending = Promise.allSettled([
          A.moveApplication(P.recruiter, app.id, screen.id),
          A.moveApplication(other, app.id, tech.id),
        ]);
        await new Promise((r) => setTimeout(r, 400));
      });
      const res = await pending;
      expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const [row] = await t.db.select().from(applications).where(eq(applications.id, app.id));
      expect([screen.id, tech.id]).toContain(row.stageId);
      const events =
        await t.sql`select 1 from application_events where application_id = ${app.id} and type = 'stage_changed'`;
      expect(events).toHaveLength(1);
    }
  });
});

describe("Hired needs a free seat", () => {
  it("refuses the second hire of a one seat job with a clear message, also in dry run", async () => {
    const j = await openJob(P.recruiter, { title: "One Seat" });
    const hired = await stageByName(P.recruiter, j.id, "Hired");
    const a1 = await A.addApplication(P.recruiter, {
      candidateId: (await newCandidate(P.recruiter)).id,
      jobId: j.id,
    });
    const a2 = await A.addApplication(P.recruiter, {
      candidateId: (await newCandidate(P.recruiter)).id,
      jobId: j.id,
    });
    expect((await A.moveApplication(P.recruiter, a1.id, hired.id)).status).toBe("hired");
    const dry = await A.moveApplication(P.recruiter, a2.id, hired.id, { dryRun: true });
    expect(dry.ok).toBe(false);
    expect(dry.blockers?.[0]).toMatch(/already filled/);
    await expect(A.moveApplication(P.recruiter, a2.id, hired.id)).rejects.toThrow(/already filled/);
    // undo frees the seat
    await A.reopenApplication(P.recruiter, a1.id, { reason: "Changed mind" });
    expect((await A.moveApplication(P.recruiter, a2.id, hired.id)).status).toBe("hired");
  });
  it("two simultaneous hires fill only one seat", async () => {
    const j = await openJob(P.recruiter, { title: "Seat Race" });
    const hired = await stageByName(P.recruiter, j.id, "Hired");
    const a1 = await A.addApplication(P.recruiter, {
      candidateId: (await newCandidate(P.recruiter)).id,
      jobId: j.id,
    });
    const a2 = await A.addApplication(P.recruiter, {
      candidateId: (await newCandidate(P.recruiter)).id,
      jobId: j.id,
    });
    const other = { ...P.recruiter, db: createDb(t.url, 2).db } as Actor;
    const res = await Promise.allSettled([
      A.moveApplication(P.recruiter, a1.id, hired.id),
      A.moveApplication(other, a2.id, hired.id),
    ]);
    expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  });
});

describe("editing the approved description of an open job", () => {
  it("puts it on hold until approved again", async () => {
    const j = await openJob(P.recruiter, { title: "Hold On Edit" });
    expect(j.status).toBe("open");
    const r = await J.updateJob(P.recruiter, j.id, {
      description: "A new text for the role.",
    } as any);
    expect(r.status).toBe("on_hold");
    expect(r.description_status).toBe("draft");
    await J.approveDescription(P.recruiter, j.id);
    const back = await J.jobAction(P.recruiter, j.id, "publish");
    expect(back.status).toBe("open");
    const [row] = await t.db.select().from(jobs).where(eq(jobs.id, j.id));
    expect(row.status).toBe("open");
  });
});
