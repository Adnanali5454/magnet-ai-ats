import { beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import * as A from "../../src/server/ats/applications";
import * as J from "../../src/server/ats/jobs";
import { seedAtsDemo, seedPerfPipeline } from "../../src/server/services/demo-ats";
import { makeActors } from "./_kit";
import type { Actor } from "../../src/server/ats/ctx";

const t = setupTestDb("ats");
let P: Record<string, Actor>;
beforeAll(async () => {
  P = await makeActors(t);
}, 60_000);

describe("demo seed and pipeline speed", () => {
  it("seeds 6 open jobs and 150 candidates spread over stages, and is idempotent", async () => {
    const r = await seedAtsDemo(t.db, t.workspaceId);
    expect(r).toMatchObject({ skipped: false, candidates: 150 });
    const open = await J.listJobs(P.recruiter, { status: "open" });
    expect(open).toHaveLength(6);
    const [{ n }] = await t.db.execute<{ n: number }>(
      sql`select count(distinct stage_id)::int n from applications`,
    );
    expect(n).toBeGreaterThan(12);
    const statuses = await t.db.execute<{ status: string; n: number }>(
      sql`select status, count(*)::int n from applications group by status`,
    );
    expect([...statuses].map((s) => s.status)).toEqual(
      expect.arrayContaining(["active", "rejected"]),
    );
    expect((await seedAtsDemo(t.db, t.workspaceId)).skipped).toBe(true);
  }, 120_000);

  it("a pipeline with 2,000 cards loads in well under the 1.5 s pass mark on the server", async () => {
    const { jobId, cards } = await seedPerfPipeline(t.db, t.workspaceId, P.recruiter, 2000);
    expect(cards).toBe(2000);
    const runs: number[] = [];
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now();
      const p = await A.pipelineForJob(P.recruiter, jobId);
      runs.push(performance.now() - t0);
      expect(p.cards).toHaveLength(2000);
    }
    const best = Math.min(...runs);
    const median = [...runs].sort((a, b) => a - b)[2];
    console.log(
      `PERF pipelineForJob 2000 cards: median ${median.toFixed(0)} ms, best ${best.toFixed(0)} ms`,
    );
    expect(median).toBeLessThan(600);
  }, 120_000);
});
