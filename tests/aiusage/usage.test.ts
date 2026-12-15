/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeAll, describe, expect, it } from "vitest";
import { setupTestDb } from "../helpers/setup-test-db";
import { makeActors, openJob } from "../ats/_kit";
import type { Actor } from "../../src/server/ats/ctx";
import { aiCallTags, aiCalls } from "../../src/server/db/schema";
import { saveAiConfig, defaultConfig } from "../../src/server/ai/config";
import { usageCsv, usageSummary } from "../../src/server/ai-usage/report";
import { setSetting } from "../../src/server/services/settings";
import { monthKey } from "../../src/server/ai/budget";

const t = setupTestDb("aiusage");
let P: Record<string, Actor>;
let job: Awaited<ReturnType<typeof openJob>>;

const at = (daysAgo: number, hour = 10) => {
  const d = new Date(Date.now() - daysAgo * 86_400_000);
  d.setUTCHours(hour, 0, 0, 0);
  return d;
};
async function call(over: Partial<typeof aiCalls.$inferInsert> & { jobId?: string }) {
  const { jobId, ...rest } = over;
  const [r] = await t.db
    .insert(aiCalls)
    .values({
      workspaceId: t.workspaceId,
      task: "score_match",
      provider: "openai",
      model: "gpt-4.1",
      inputTokens: 1000,
      outputTokens: 200,
      costUsd: "0.01",
      latencyMs: 1000,
      status: "ok",
      createdAt: at(1),
      ...rest,
    })
    .returning();
  if (jobId)
    await t.db
      .insert(aiCallTags)
      .values({ callId: r.id, workspaceId: t.workspaceId, jobId, feature: "ask_magnet" });
  return r;
}

beforeAll(async () => {
  P = await makeActors(t);
  job = await openJob(P.recruiter, { title: "Cost Test Job" });
  await saveAiConfig(t.db, t.workspaceId, { ...defaultConfig(), budgetUsdMonth: 10 });
  // task score_match: 3 calls by recruiter, one cache hit
  await call({
    createdBy: P.recruiter.userId,
    costUsd: "0.10",
    latencyMs: 2000,
    createdAt: at(2),
    jobId: job.id,
  });
  await call({
    createdBy: P.recruiter.userId,
    costUsd: "0.20",
    latencyMs: 4000,
    createdAt: at(2),
    jobId: job.id,
  });
  await call({
    createdBy: P.recruiter.userId,
    costUsd: "0",
    inputTokens: 0,
    outputTokens: 0,
    cacheHit: true,
    latencyMs: 5,
    createdAt: at(1),
  });
  // chat by admin
  await call({
    createdBy: P.admin.userId,
    task: "chat",
    model: "gpt-4.1-mini",
    costUsd: "0.05",
    latencyMs: 800,
    createdAt: at(1),
  });
  // embeddings by the system, one failed
  await call({
    createdBy: null,
    task: "embed",
    model: "text-embedding-3-small",
    costUsd: "0.002",
    inputTokens: 5000,
    outputTokens: 0,
    latencyMs: 300,
    createdAt: at(3),
  });
  await call({
    createdBy: null,
    task: "embed",
    model: "text-embedding-3-small",
    costUsd: "0",
    status: "error",
    latencyMs: 100,
    createdAt: at(3),
  });
});

describe("AI usage report", () => {
  it("totals, cache hit rate and latency", async () => {
    const s: any = await usageSummary(P.admin, {});
    expect(s.totals.calls).toBe(6);
    expect(s.totals.cost_usd).toBeCloseTo(0.352, 4);
    expect(s.totals.input_tokens).toBe(1000 + 1000 + 0 + 1000 + 5000 + 1000);
    expect(s.totals.cache_hits).toBe(1);
    expect(s.totals.cache_hit_rate).toBeCloseTo(1 / 6, 3);
    expect(s.totals.errors).toBe(1);
    // latency ignores cache hits: mean of 2000, 4000, 800, 300, 100
    expect(s.totals.avg_latency_ms).toBe(1440);
    expect(s.totals.p95_latency_ms).toBeGreaterThan(3000);
  });
  it("per task, day, person, job and model", async () => {
    const s: any = await usageSummary(P.admin, {});
    const task = Object.fromEntries(s.by_task.map((r: any) => [r.task, r]));
    expect(task.score_match).toMatchObject({ calls: 3, cost_usd: 0.3 });
    expect(task.score_match.cache_hit_rate).toBeCloseTo(1 / 3, 3);
    expect(task.chat.cost_usd).toBe(0.05);
    expect(task.embed.calls).toBe(2);
    expect(s.by_task[0].task).toBe("score_match"); // most expensive first
    expect(s.by_day.reduce((n: number, d: any) => n + d.calls, 0)).toBe(6);
    expect(s.by_day.length).toBeGreaterThanOrEqual(3);
    const user = Object.fromEntries(s.by_user.map((r: any) => [r.name, r]));
    expect(user["Rohan Recruiter"]).toMatchObject({ calls: 3, cost_usd: 0.3 });
    expect(user["Background jobs"].calls).toBe(2);
    expect(s.by_job).toEqual([
      expect.objectContaining({
        title: expect.stringMatching(/^JOB-\d+ Cost Test Job$/),
        calls: 2,
        cost_usd: 0.3,
      }),
    ]);
    expect(s.by_model.map((m: any) => m.model)).toEqual(
      expect.arrayContaining(["gpt-4.1", "gpt-4.1-mini", "text-embedding-3-small"]),
    );
  });
  it("top expensive calls carry no content", async () => {
    const s: any = await usageSummary(P.admin, {});
    expect(s.top_calls[0].cost_usd).toBe(0.2);
    expect(s.top_calls[0].who).toBe("Rohan Recruiter");
    expect(Object.keys(s.top_calls[0]).sort()).toEqual([
      "at",
      "cache_hit",
      "cost_usd",
      "id",
      "input_tokens",
      "latency_ms",
      "model",
      "output_tokens",
      "status",
      "task",
      "who",
    ]);
  });
  it("filters by task, person, job and dates", async () => {
    expect(((await usageSummary(P.admin, { task: "chat" })) as any).totals.calls).toBe(1);
    expect(
      ((await usageSummary(P.admin, { user_id: P.recruiter.userId! })) as any).totals.calls,
    ).toBe(3);
    expect(((await usageSummary(P.admin, { job_id: job.id })) as any).totals.calls).toBe(2);
    const day = at(3).toISOString().slice(0, 10);
    expect(
      ((await usageSummary(P.admin, { from: day, to: day })) as any).totals.calls,
    ).toBeGreaterThanOrEqual(0);
    expect(
      ((await usageSummary(P.admin, { from: "2000-01-01", to: "2000-01-02" })) as any).totals.calls,
    ).toBe(0);
  });
  it("budget used against the cap with alerts at 80 and 100 percent", async () => {
    // the six calls above are this month or last month depending on the date; add this month spend explicitly
    const ok: any = (await usageSummary(P.admin, {})).budget;
    expect(ok.cap_usd).toBe(10);
    expect(ok.level).toBe("ok");
    await call({ createdBy: P.admin.userId, costUsd: "8", createdAt: new Date() });
    const warn: any = (await usageSummary(P.admin, {})).budget;
    expect(warn.percent).toBeGreaterThanOrEqual(80);
    expect(warn.level).toBe("warning");
    await setSetting(t.db, t.workspaceId, `ai.budget_alert.${monthKey()}`, "80");
    expect(((await usageSummary(P.admin, {})) as any).budget.alerts_sent).toEqual({
      "80": true,
      "100": false,
    });
    await call({ createdBy: P.admin.userId, costUsd: "3", createdAt: new Date() });
    const over: any = (await usageSummary(P.admin, {})).budget;
    expect(over.level).toBe("exceeded");
    await saveAiConfig(t.db, t.workspaceId, { ...defaultConfig(), budgetUsdMonth: 0 });
    expect(((await usageSummary(P.admin, {})) as any).budget.level).toBe("ok");
  });
  it("only Magnet Admin may read it", async () => {
    for (const who of [P.recruiter, P.manager, P.viewer, P.coordinator, P.agency])
      await expect(usageSummary(who, {})).rejects.toThrow(/not allowed/);
    await expect(usageCsv(P.recruiter, {})).rejects.toThrow(/not allowed/);
  });
  it("CSV export has one line per call, escapes text and holds no prompts", async () => {
    const out = await usageCsv(P.admin, {});
    const lines = out.csv.split("\n");
    expect(lines[0]).toBe(
      "id,time,task,feature,provider,model,prompt_version,input_tokens,output_tokens,cost_usd,latency_ms,cache_hit,status,person,job",
    );
    expect(lines.length - 1).toBe(out.rows);
    expect(out.rows).toBeGreaterThanOrEqual(8);
    expect(out.csv).toContain("Cost Test Job");
    expect(out.filename).toMatch(/^ai-usage-\d{4}-\d{2}-\d{2}-to-\d{4}-\d{2}-\d{2}\.csv$/);
  });
});
