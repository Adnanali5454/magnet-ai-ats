/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
import { applicationScores, applications, auditLog } from "../../src/server/db/schema";
import { defaultConfig, saveAiConfig, setProviderOverride } from "../../src/server/ai/config";
import { MockProvider } from "../../src/server/ai/providers/mock";
import { estimateRun, getRun, startRun } from "../../src/server/screening/runs";
import { saveRubric, getRubricState } from "../../src/server/screening/rubric";
import { approveRubric } from "../../src/server/screening/approve";
import { setAutoScore } from "../../src/server/screening/blind";
import * as A from "../../src/server/ats/applications";
import type { AiProvider, CompletionRequest } from "../../src/server/ai/types";
import type { Actor } from "../../src/server/ats/ctx";

const t = setupTestDb("screening");
let P: Record<string, Actor>;
let jobId = "";
const ids: string[] = [];

/** Acts like a paid provider: the mock's answers, but with token counts so costs and the budget cap are real. */
class PricedFake implements AiProvider {
  id = "openai" as const;
  label = "Fake OpenAI (test)";
  private m = new MockProvider();
  async complete(req: CompletionRequest) {
    const r = await this.m.complete(req);
    return { ...r, model: "gpt-4.1", inputTokens: 4000, outputTokens: 600 };
  }
  embed = this.m.embed.bind(this.m);
  transcribe = this.m.transcribe.bind(this.m);
}

beforeAll(async () => {
  P = (await makeActors(t)) as never;
  useCollectingQueue();
  jobId = (await openJob(P.recruiter)).id;
  for (let i = 0; i < 6; i++)
    ids.push(
      (
        await addApplicant(P.recruiter, jobId, {
          name: `Person ${i}`,
          text: i % 2 ? STRONG : WEAK,
          experienceMonths: 36,
          notice: 30,
        })
      ).applicationId,
    );
});
afterAll(() => setProviderOverride(undefined));

describe("bulk scoring", () => {
  it("needs an approved rubric, then estimates BEFORE running and requires a confirm", async () => {
    await expect(estimateRun(P.recruiter, jobId, { scope: "new" })).rejects.toThrow(
      /Approve a rubric/,
    );
    await approvedRubric(P.recruiter, jobId);
    const est = await estimateRun(P.recruiter, jobId, { scope: "new" });
    expect(est.applications).toBe(6);
    expect(est.to_score).toBe(6);
    expect(est.mock).toBe(true);
    expect(est.charged_usd).toBe(0);
    expect(est.estimate_usd).toBeGreaterThan(0); // what a real model would cost
    await expect(startRun(P.recruiter, jobId, { scope: "new" })).rejects.toThrow(/confirm/i);
    expect(queue).toHaveLength(0);
    const run = await startRun(P.recruiter, jobId, { scope: "new", confirm: true });
    expect(run.status).toBe("running");
    expect(run.total).toBe(6);
    expect(queue).toHaveLength(6);
    await drainScoring(t.db, 4);
    const done = await getRun(P.recruiter, run.id);
    expect(done.status).toBe("done");
    expect(done.done).toBe(6);
    expect(done.percent).toBe(100);
    const [{ n }] = (await t.db.execute<{ n: number }>(
      `select count(*)::int n from application_scores where is_current` as never,
    )) as any;
    expect(n).toBeGreaterThanOrEqual(6);
    // audit: run start is logged
    const logs = await t.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "screening.run_started"));
    expect(logs.length).toBeGreaterThan(0);
  });

  it("scope new skips scored applications; scope all re-uses unchanged scores (cached, cost 0)", async () => {
    const est = await estimateRun(P.recruiter, jobId, { scope: "new" });
    expect(est.applications).toBe(0);
    const all = await estimateRun(P.recruiter, jobId, { scope: "all" });
    expect(all.already_current).toBe(6);
    expect(all.to_score).toBe(0);
    const run = await startRun(P.recruiter, jobId, { scope: "all", confirm: true });
    await drainScoring(t.db, 4);
    const done = await getRun(P.recruiter, run.id);
    expect(done.done).toBe(6);
    expect(done.cached).toBe(6);
    expect(done.cost_usd).toBe(0);
  });

  it("a weights-only change recomputes instantly with no model call; a criteria change makes scores stale and re-scores on request", async () => {
    const before = (
      await t.db
        .select()
        .from(applicationScores)
        .where(
          and(eq(applicationScores.applicationId, ids[1]), eq(applicationScores.isCurrent, true)),
        )
    )[0];
    const st = await getRubricState(P.recruiter, jobId);
    const active = st.active!;
    const v2: any = await saveRubric(P.recruiter, jobId, {
      criteria: active.criteria.map((c) => (c.label.startsWith("SQL") ? { ...c, weight: 1 } : c)),
      knockouts: active.knockouts,
      redFlags: active.red_flags,
      evidenceRules: active.evidence_rules,
    });
    const res: any = await approveRubric(P.recruiter, jobId, v2.version, { viaSession: true });
    expect(res.diff.weightsOnly).toBe(true);
    expect(res.rescored.reweighed).toBe(6);
    expect(queue).toHaveLength(0);
    const after = (
      await t.db
        .select()
        .from(applicationScores)
        .where(
          and(eq(applicationScores.applicationId, ids[1]), eq(applicationScores.isCurrent, true)),
        )
    )[0];
    expect(after.rubricVersion).toBe(v2.version);
    expect(Number(after.score)).not.toBe(Number(before.score));
    expect((after.details as any).reweighedFrom).toBe(1);
    // criteria change
    const v3: any = await saveRubric(P.recruiter, jobId, {
      criteria: [
        ...active.criteria,
        { label: "Docker and containers", weight: 3, keywords: ["docker"] },
      ],
      knockouts: active.knockouts,
    });
    const r3: any = await approveRubric(P.recruiter, jobId, v3.version, { viaSession: true });
    expect(r3.rescored.stale).toBe(true);
    const est = await estimateRun(P.recruiter, jobId, { scope: "stale" });
    expect(est.applications).toBe(6);
    const run = await startRun(P.recruiter, jobId, { scope: "stale", confirm: true }, "manual");
    await drainScoring(t.db, 4);
    expect((await getRun(P.recruiter, run.id)).status).toBe("done");
    const cur = (
      await t.db
        .select()
        .from(applicationScores)
        .where(
          and(eq(applicationScores.applicationId, ids[1]), eq(applicationScores.isCurrent, true)),
        )
    )[0];
    expect(cur.rubricVersion).toBe(v3.version);
  });

  it("score all new applicants is off by default, and when switched on scores arrivals within the budget", async () => {
    const queued = queue.length;
    const a = await addApplicant(P.recruiter, jobId, {
      name: "Late One",
      text: STRONG,
      experienceMonths: 40,
      notice: 20,
    });
    expect(queue.length).toBe(queued); // off by default: nothing queued
    await setAutoScore(P.recruiter, jobId, true);
    const b = await addApplicant(P.recruiter, jobId, {
      name: "Later One",
      text: STRONG,
      experienceMonths: 40,
      notice: 20,
    });
    expect(queue.map((q) => q.name)).toContain("screening.score_new");
    await drainScoring(t.db, 2);
    const rows = await t.db
      .select()
      .from(applicationScores)
      .where(eq(applicationScores.applicationId, b.applicationId));
    expect(rows).toHaveLength(1);
    const none = await t.db
      .select()
      .from(applicationScores)
      .where(eq(applicationScores.applicationId, a.applicationId));
    expect(none).toHaveLength(0);
    await setAutoScore(P.recruiter, jobId, false);
  });

  it("stops cleanly with a plain message when the monthly AI budget is used up", async () => {
    const job2 = (await openJob(P.recruiter, { title: "Budget Test Role" })).id;
    await approvedRubric(P.recruiter, job2);
    for (let i = 0; i < 8; i++)
      await addApplicant(P.recruiter, job2, {
        name: `Budget ${i}`,
        text: `${STRONG}\nVariant ${i} built a feature number ${i} in TypeScript`,
        experienceMonths: 36,
        notice: 30,
      });
    setProviderOverride(new PricedFake());
    await saveAiConfig(t.db, t.workspaceId, { ...defaultConfig(), budgetUsdMonth: 1000 });
    const est = await estimateRun(P.recruiter, job2, { scope: "new" });
    expect(est.mock).toBe(false);
    expect(est.estimate_usd).toBeGreaterThan(0);
    // refused up front when the estimate does not fit
    await saveAiConfig(t.db, t.workspaceId, { ...defaultConfig(), budgetUsdMonth: 0.001 });
    await expect(startRun(P.recruiter, job2, { scope: "new", confirm: true })).rejects.toThrow(
      /AI budget/,
    );
    // allowed as a partial run: stops when the money runs out, says so, keeps what it made
    await saveAiConfig(t.db, t.workspaceId, { ...defaultConfig(), budgetUsdMonth: 0.03 });
    const run = await startRun(P.recruiter, job2, {
      scope: "new",
      confirm: true,
      allowPartial: true,
    });
    await drainScoring(t.db, 1);
    const r = await getRun(P.recruiter, run.id);
    expect(r.status).toBe("budget_stopped");
    expect(r.message).toMatch(/budget/i);
    expect(r.done).toBeGreaterThan(0);
    expect(r.done).toBeLessThan(8);
    expect(r.cost_usd).toBeGreaterThan(0);
    setProviderOverride(undefined);
    await saveAiConfig(t.db, t.workspaceId, defaultConfig());
  });

  it("never changes a stage or status: scoring, running and re-ranking leave applications where they were", async () => {
    const rows = await t.db.select().from(applications).where(eq(applications.jobId, jobId));
    expect(rows.every((r) => r.status === "active")).toBe(true);
    const first = rows.filter((r) => ids.includes(r.id));
    const stages = new Set(first.map((r) => r.stageId));
    expect(stages.size).toBe(1); // everyone is still in the first stage
    void A;
  });
});
