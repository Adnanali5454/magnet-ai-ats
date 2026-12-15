import { writeFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { setupTestDb } from "../helpers/setup-test-db";
import { makeActors, openJob } from "../ats/_kit";
import {
  addApplicant,
  approvedRubric,
  drainScoring,
  useCollectingQueue,
} from "../helpers/screening-kit";
import { FAMILIES, generate } from "../helpers/screening-gen";
import { getRun, startRun } from "../../src/server/screening/runs";
import { getShortlist } from "../../src/server/screening/shortlist";
import type { Actor } from "../../src/server/ats/ctx";

// Pass mark (plan 12, Phase 2): 1,000 applications scored in under 15 minutes. Measured here with the Mock AI and 8 workers on this machine.
const t = setupTestDb("screening");
let P: Record<string, Actor>;

describe("throughput", () => {
  let jobId = "";
  beforeAll(async () => {
    P = (await makeActors(t)) as never;
    useCollectingQueue();
    const fam = FAMILIES[0];
    jobId = (await openJob(P.recruiter, { title: "Throughput Role" })).id;
    await approvedRubric(P.recruiter, jobId, {
      criteria: fam.criteria.map((c) => ({
        label: c.label,
        weight: c.weight,
        keywords: c.keywords,
      })),
      knockouts: [
        { type: "notice_period", label: "Joins within 90 days", params: { max_days: 90 } },
      ],
    });
    const base = generate(7);
    for (let i = 0; i < 1000; i++) {
      const a = base[i % base.length];
      await addApplicant(P.recruiter, jobId, {
        name: `${a.name} ${i}`,
        text: `${a.text}\nReference ${i}: project number ${i} delivered`,
        notice: 30,
        experienceMonths: 48,
      });
    }
  }, 600_000);

  it("scores 1,000 applications with 8 workers in far under 15 minutes", async () => {
    const run = await startRun(P.recruiter, jobId, { scope: "new", confirm: true });
    const t0 = Date.now();
    await drainScoring(t.db, 8);
    const seconds = (Date.now() - t0) / 1000;
    const done = await getRun(P.recruiter, run.id);
    expect(done.status).toBe("done");
    expect(done.done).toBe(1000);
    expect(seconds).toBeLessThan(15 * 60);
    const t1 = Date.now();
    const sl = await getShortlist(P.recruiter, jobId, { topN: 20 });
    const shortlistMs = Date.now() - t1;
    expect(sl.rows).toHaveLength(1000);
    writeFileSync(
      "tests/ai-evals/fixtures/screening/throughput.json",
      JSON.stringify(
        {
          applications: 1000,
          workers: 8,
          provider: "mock",
          seconds,
          per_second: Math.round((1000 / seconds) * 10) / 10,
          shortlist_payload_ms: shortlistMs,
        },
        null,
        2,
      ),
    );
  }, 900_000);
});
