import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import { jobRuns } from "../../src/server/db/schema";
import { defineJob, registerJob } from "../../src/server/queue/registry";
import { registerBuiltinJobs } from "../../src/server/queue/jobs";
import { startWorker } from "../../src/server/queue/worker-runtime";
import { getJobQueue } from "../../src/server/queue/service";
import { failedJobs, overview, retryDeadJob, runNow } from "../../src/server/queue/admin";
import { acquireJobLock, releaseJobLock } from "../../src/server/queue/locks";
import { describeCron, nextRuns, validateCron } from "../../src/server/queue/cron";
import { summarisePayload } from "../../src/server/queue/summary";
import {
  recordBacklogSample,
  resetBacklogState,
  setQueueAlertHook,
} from "../../src/server/queue/alerts";

const t = setupTestDb("queue");
const seen: string[] = [];
let failOnce = true;

const echo = defineJob({
  name: "test.echo",
  label: "Echo",
  description: "test",
  payload: z.object({ text: z.string(), apiKey: z.string().optional() }),
  singletonKey: (p) => p.text,
  async handler(p) {
    seen.push(p.text);
  },
});
const flaky = defineJob({
  name: "test.flaky",
  label: "Flaky",
  description: "fails once",
  payload: z.object({}),
  retryLimit: 1,
  retryDelaySeconds: 1,
  retryBackoff: false,
  async handler() {
    if (failOnce) {
      failOnce = false;
      throw new Error("first attempt fails");
    }
  },
});
const doomed = defineJob({
  name: "test.doomed",
  label: "Doomed",
  description: "always fails",
  payload: z.object({}),
  retryLimit: 0,
  async handler() {
    throw new Error("always fails");
  },
});

let worker: Awaited<ReturnType<typeof startWorker>>;
async function waitFor<T>(fn: () => Promise<T | undefined | false>, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v as T;
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 200));
  }
}

beforeAll(async () => {
  await t.sql.unsafe("drop schema if exists pgboss cascade");
  registerBuiltinJobs();
  for (const j of [echo, flaky, doomed]) registerJob(j);
  worker = await startWorker({ pollSeconds: 0.5 });
});
afterAll(async () => {
  await worker?.stop();
});

describe("cron helpers", () => {
  it("describes and validates", () => {
    expect(describeCron("0 9 * * 1-5")).toBe("Every weekday at 9:00 IST");
    expect(describeCron("*/5 * * * *")).toBe("Every 5 minutes");
    expect(() => validateCron("* * *")).toThrow(/5 parts/);
    expect(() => validateCron("0 9 * * *", "Mars/Base")).toThrow(/time zone/);
    expect(nextRuns("0 9 * * 1-5", "Asia/Kolkata", 3)).toHaveLength(3);
  });
  it("hides secrets in payload summaries", () => {
    const s = summarisePayload({ apiKey: "abc", note: "x".repeat(200) }) as Record<string, string>;
    expect(s.apiKey).toBe("[hidden]");
    expect(s.note.length).toBeLessThan(100);
  });
});

describe("queue", () => {
  it("runs an enqueued job and records the run without secrets", async () => {
    const id = await getJobQueue().enqueue("test.echo", { text: "hello", apiKey: "sk-secret" });
    expect(id).toBeTruthy();
    const run = await waitFor(async () => {
      const [r] = await t.db.select().from(jobRuns).where(eq(jobRuns.jobName, "test.echo"));
      return r?.status === "completed" ? r : false;
    });
    expect(seen).toContain("hello");
    expect(JSON.stringify(run.payloadSummary)).not.toContain("sk-secret");
    expect(run.durationMs).not.toBeNull();
  });
  it("rejects unknown jobs and bad payloads", async () => {
    await expect(getJobQueue().enqueue("nope", {})).rejects.toThrow(/Unknown job/);
    await expect(getJobQueue().enqueue("test.echo", { text: 5 })).rejects.toThrow();
  });
  it("collapses duplicates by singleton key", async () => {
    const q = getJobQueue();
    const a = await q.enqueue("test.echo", { text: "later" }, { startAfter: 3600 });
    const b = await q.enqueue("test.echo", { text: "later" }, { startAfter: 3600 });
    expect(a).toBeTruthy();
    expect(b).toBeNull();
  });
  it("retries a failed attempt then completes", async () => {
    await getJobQueue().enqueue("test.flaky", {});
    await waitFor(async () => {
      const rows = await t.db.select().from(jobRuns).where(eq(jobRuns.jobName, "test.flaky"));
      return (
        rows.some((r) => r.status === "failed") &&
        rows.some((r) => r.status === "completed" && r.attempt === 2)
      );
    });
  });
  it("moves a job that used its retries to the dead list and retries it", async () => {
    await getJobQueue().enqueue("test.doomed", {});
    const dead = await waitFor(async () => {
      const list = await failedJobs(worker.boss, "test.doomed");
      return list.length ? list : false;
    });
    const rows = await t.db.select().from(jobRuns).where(eq(jobRuns.jobName, "test.doomed"));
    expect(rows.some((r) => r.status === "dead")).toBe(true);
    const newId = await retryDeadJob(worker.boss, "test.doomed", dead[0].id);
    expect(newId).toBeTruthy();
    await waitFor(async () => (await failedJobs(worker.boss, "test.doomed")).length >= 1);
  });
  it("shows schedules, last run and runs a job now", async () => {
    await runNow(worker.boss, "digest.daily");
    await waitFor(async () => {
      const [r] = await t.db.select().from(jobRuns).where(eq(jobRuns.jobName, "digest.daily"));
      return r?.status === "completed" && r.trigger === "manual";
    });
    const o = await overview(t.db, worker.boss);
    const d = o.schedules.find((s) => s.name === "digest.daily")!;
    expect(d.human).toBe("Every weekday at 9:00 IST");
    expect(d.lastRun?.status).toBe("completed");
    expect(d.nextRun).toBeTruthy();
    expect(o.workers.running).toBeGreaterThan(0);
    expect(o.schedules.map((s) => s.name)).toContain("system.health-sweep");
  });
});

describe("locks and alerts", () => {
  it("allows one holder at a time", async () => {
    expect(await acquireJobLock(t.db, "lock.x", "a", 60)).toBe(true);
    expect(await acquireJobLock(t.db, "lock.x", "b", 60)).toBe(false);
    await releaseJobLock(t.db, "lock.x", "a");
    expect(await acquireJobLock(t.db, "lock.x", "b", 60)).toBe(true);
  });
  it("alerts when waiting jobs grow for 15 minutes", async () => {
    resetBacklogState();
    const got: string[] = [];
    setQueueAlertHook((a) => void got.push(a.queue));
    const t0 = 1_000_000;
    for (let m = 0; m <= 15; m += 5) await recordBacklogSample("q", 5 + m, t0 + m * 60_000);
    expect(got).toEqual(["q"]);
    resetBacklogState();
    got.length = 0;
    for (let m = 0; m <= 15; m += 5)
      await recordBacklogSample("q", m === 5 ? 1 : 5 + m, t0 + m * 60_000);
    expect(got).toEqual([]);
  });
});
