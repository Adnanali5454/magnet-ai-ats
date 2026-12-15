/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import { makeActors, openJob } from "../ats/_kit";
import { useCollectingQueue } from "../helpers/screening-kit";
import { judge0Stub, SRC } from "../helpers/judge0-stub";
import type { Actor } from "../../src/server/ats/ctx";
import { Judge0Runner, OfflineRunner, setCodeRunner } from "../../src/server/assessments/judge0";
import { runnerForWorkspace } from "../../src/server/assessments/runner";
import { runCode } from "../../src/server/assessments/code";
import { saveAnswer, startAttempt, submitAttempt } from "../../src/server/assessments/attempt";
import { processGrading } from "../../src/server/assessments/grading";
import {
  saveSettings,
  runTest,
  setEnabled,
  connectorDetail,
} from "../../src/server/connectors/instance";
import {
  assessmentAttempts,
  assessmentResults,
  attemptAnswers,
  codeRuns,
  integrationLogs,
} from "../../src/server/db/schema";
import { applicant, coding, inviteToken, publishedTest } from "./_kit";

const t = setupTestDb("assessments");
let P: Record<string, Actor>;
let jobId = "";
let codeQ = "";
const cases = [
  { id: "s1", stdin: "1 2", expected: "3" },
  { id: "h1", stdin: "10 20", expected: "30" },
  { id: "h2", stdin: "-5 5", expected: "0" },
];
const NOW = new Date("2026-10-26T10:00:00Z");

beforeAll(async () => {
  P = (await makeActors(t)) as never;
  useCollectingQueue();
  process.env.MAGNET_ASSESS_INLINE = "off";
  jobId = (await openJob(P.recruiter, { title: "Code Role" })).id;
  codeQ = (await coding(P.recruiter)).id;
});
afterEach(() => {
  setCodeRunner(undefined);
  vi.unstubAllGlobals();
});

describe("Judge0 adapter (stubbed Judge0 API shapes)", () => {
  const run = (src: string, stub = judge0Stub(), opts: any = {}) =>
    new Judge0Runner({
      baseUrl: "https://judge0.example.test/",
      sleep: async () => undefined,
      fetch: stub.fetch,
      ...opts,
    }).run({ language: "python", source: src, cases });

  it("passes correct code", async () => {
    const r = await run(SRC.ok);
    expect(r.map((x) => x.status)).toEqual(["accepted", "accepted", "accepted"]);
    expect(r.every((x) => x.ok)).toBe(true);
    expect(r[0].timeMs).toBe(21);
  });
  it("sends source and input base64 encoded, with limits and the auth token", async () => {
    const stub = judge0Stub();
    await run(SRC.ok, stub, { authToken: "tok-secret" });
    const post = stub.calls.find((c) => c.method === "POST")!;
    expect(post.url).toBe("https://judge0.example.test/submissions/batch?base64_encoded=true");
    expect(post.headers["x-auth-token"]).toBe("tok-secret");
    const sub = post.body.submissions[0];
    expect(Buffer.from(sub.source_code, "base64").toString()).toBe(SRC.ok);
    expect(Buffer.from(sub.stdin, "base64").toString()).toBe("1 2");
    expect(sub.language_id).toBe(71);
    expect(sub.cpu_time_limit).toBeGreaterThan(0);
    expect(sub.memory_limit).toBeGreaterThan(0);
  });
  it("waits while Judge0 is still processing", async () => {
    const stub = judge0Stub({ pollsBeforeDone: 2 });
    const r = await run(SRC.ok, stub);
    expect(r.every((x) => x.ok)).toBe(true);
    expect(stub.calls.filter((c) => c.method === "GET").length).toBeGreaterThanOrEqual(3);
  });
  it("maps wrong answer, compile error, runtime error and time limit", async () => {
    expect((await run(SRC.wrong)).map((x) => x.status)).toEqual([
      "wrong_answer",
      "wrong_answer",
      "wrong_answer",
    ]);
    const c = await run(SRC.syntax);
    expect(c[0].status).toBe("compile_error");
    expect(c[0].stderr).toContain("SyntaxError");
    expect((await run(SRC.runtime))[0].status).toBe("runtime_error");
    expect((await run(SRC.loop))[0].status).toBe("time_limit");
  });
  it("a Judge0 that is down gives internal errors, never a thrown error or a fake pass", async () => {
    const r = await run(SRC.ok, judge0Stub({ down: true }));
    expect(r.every((x) => x.status === "internal_error" && !x.ok)).toBe(true);
  });
  it("refuses a language it does not know and code that is too long", async () => {
    const runner = new Judge0Runner({
      baseUrl: "https://j.example.test",
      fetch: judge0Stub().fetch,
    });
    await expect(runner.run({ language: "cobol", source: "x", cases })).rejects.toThrow();
    await expect(
      runner.run({ language: "python", source: "x".repeat(70_000), cases }),
    ).rejects.toThrow(/too long/);
  });
  it("the offline runner says nothing ran", async () => {
    const r = await new OfflineRunner().run({ language: "python", source: "x", cases });
    expect(r.every((x) => x.status === "not_run")).toBe(true);
  });
});

describe("Judge0 connector in the Control Center", () => {
  const actor = { userId: null, label: "test" };
  it("is listed, needs an address, and shows how to switch it on", async () => {
    const d: any = await connectorDetail(t.db, t.workspaceId, "judge0");
    expect(d.name).toBe("Judge0");
    expect(d.group).toBe("Developer");
    const bad = await runTest(t.db, t.workspaceId, "judge0");
    expect(bad.ok).toBe(false);
    expect(bad.message).toMatch(/address/);
  });
  it("tests the connection with GET /about and masks the token in the log", async () => {
    await saveSettings(t.db, t.workspaceId, "judge0", actor, {
      config: { baseUrl: "https://judge0.example.test" },
      credentials: { auth_token: "very-secret-token-1234" },
    });
    const stub = judge0Stub();
    vi.stubGlobal("fetch", stub.fetch);
    const r = await runTest(t.db, t.workspaceId, "judge0");
    expect(r.ok).toBe(true);
    expect(r.account).toBe("Judge0 1.13.1");
    expect(stub.calls[0].url).toBe("https://judge0.example.test/about");
    expect(stub.calls[0].headers["x-auth-token"]).toBe("very-secret-token-1234");
    const logs = await t.db.select().from(integrationLogs);
    expect(JSON.stringify(logs)).not.toContain("very-secret-token-1234");
  });
  it("reports a refused token in plain words", async () => {
    vi.stubGlobal("fetch", judge0Stub({ about: { status: 403, body: {} } }).fetch);
    const r = await runTest(t.db, t.workspaceId, "judge0");
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/refused/);
  });
  it("code runs on Judge0 only after it is switched on; before that the offline runner answers", async () => {
    expect((await runnerForWorkspace(t.db, t.workspaceId)).available).toBe(false);
    vi.stubGlobal("fetch", judge0Stub().fetch);
    await setEnabled(t.db, t.workspaceId, "judge0", true, actor);
    const r = await runnerForWorkspace(t.db, t.workspaceId);
    expect(r).toBeInstanceOf(Judge0Runner);
    await setEnabled(t.db, t.workspaceId, "judge0", false, actor);
    expect((await runnerForWorkspace(t.db, t.workspaceId)).available).toBe(false);
  });
});

async function startCodeTest() {
  const test = await publishedTest(
    P.recruiter,
    jobId,
    [
      {
        id: "c",
        title: "Code",
        time_limit_min: null,
        items: [{ kind: "fixed", question_id: codeQ, points: 10 }],
      },
    ],
    { name: `Code ${Math.random()}`, time_limit_min: 60 },
  );
  const ap = await applicant(P.recruiter, jobId, "Coder " + Math.random().toString(36).slice(2, 6));
  const { token } = await inviteToken(P.recruiter, test.id, ap.applicationId);
  await startAttempt(t.db, token, {}, null, NOW);
  return { token, test };
}
const sleepless = (stub: ReturnType<typeof judge0Stub>) =>
  new Judge0Runner({
    baseUrl: "https://judge0.example.test",
    fetch: stub.fetch,
    sleep: async () => undefined,
  });

describe("candidate runs and grading", () => {
  it("a sample run shows input, expected and their own output; hidden cases are not run", async () => {
    setCodeRunner(sleepless(judge0Stub()));
    const { token } = await startCodeTest();
    const r: any = await runCode(t.db, token, codeQ, { language: "python", source: SRC.ok }, NOW);
    expect(r.status).toBe("ok");
    expect(r.passed).toBe(1);
    expect(r.total).toBe(1);
    expect(r.hidden).toBeNull();
    expect(r.visible[0]).toMatchObject({ input: "1 2", expected: "3", output: "3\n" });
  });
  it("a full run shows only how many hidden cases passed, never their input or expected output", async () => {
    setCodeRunner(sleepless(judge0Stub()));
    const { token } = await startCodeTest();
    const r: any = await runCode(
      t.db,
      token,
      codeQ,
      { language: "python", source: SRC.examplesOnly, full: true },
      NOW,
    );
    expect(r.passed).toBe(1);
    expect(r.total).toBe(3);
    expect(r.hidden).toEqual({ passed: 0, total: 2 });
    const text = JSON.stringify(r);
    expect(text).not.toContain("10 20");
    expect(text).not.toContain('"30');
  });
  it("tells the candidate plainly when the sandbox is down, and keeps their code", async () => {
    setCodeRunner(sleepless(judge0Stub({ down: true })));
    const { token } = await startCodeTest();
    const r: any = await runCode(t.db, token, codeQ, { language: "python", source: SRC.ok }, NOW);
    expect(r.status).toBe("runner_down");
    expect(r.message).toMatch(/not available/);
  });
  it("rejects a language the question does not allow, empty code and too many runs", async () => {
    setCodeRunner(sleepless(judge0Stub()));
    const { token } = await startCodeTest();
    await expect(
      runCode(t.db, token, codeQ, { language: "java", source: "x" }, NOW),
    ).rejects.toMatchObject({ code: "bad_language" });
    await expect(
      runCode(t.db, token, codeQ, { language: "python", source: "   " }, NOW),
    ).rejects.toMatchObject({ code: "empty" });
    // the run counter reads the database clock, so use the real time here
    const real = new Date();
    for (let i = 0; i < 8; i++)
      await runCode(t.db, token, codeQ, { language: "python", source: SRC.ok }, real);
    await expect(
      runCode(t.db, token, codeQ, { language: "python", source: SRC.ok }, real),
    ).rejects.toMatchObject({ status: 429 });
    expect((await t.db.select().from(codeRuns)).length).toBeGreaterThanOrEqual(8);
  });
  it("on submit the code is checked against every test and scored by how many pass", async () => {
    setCodeRunner(sleepless(judge0Stub()));
    const { token, test } = await startCodeTest();
    await saveAnswer(t.db, token, codeQ, { answer: { language: "python", source: SRC.ok } }, NOW);
    await submitAttempt(t.db, token, NOW);
    const [at] = await t.db
      .select()
      .from(assessmentAttempts)
      .where(eq(assessmentAttempts.assessmentId, test.id));
    await processGrading(t.db, at.id);
    const [a] = await t.db.select().from(attemptAnswers).where(eq(attemptAnswers.attemptId, at.id));
    expect(Number(a.autoScore)).toBe(10);
    const [res] = await t.db
      .select()
      .from(assessmentResults)
      .where(eq(assessmentResults.attemptId, at.id));
    expect(Number(res.percent)).toBe(100);
  });
  it("partial credit for partly right code", async () => {
    setCodeRunner(sleepless(judge0Stub()));
    const { token, test } = await startCodeTest();
    await saveAnswer(
      t.db,
      token,
      codeQ,
      { answer: { language: "python", source: SRC.examplesOnly } },
      NOW,
    );
    await submitAttempt(t.db, token, NOW);
    const [at] = await t.db
      .select()
      .from(assessmentAttempts)
      .where(eq(assessmentAttempts.assessmentId, test.id));
    await processGrading(t.db, at.id);
    const [a] = await t.db.select().from(attemptAnswers).where(eq(attemptAnswers.attemptId, at.id));
    expect(Number(a.autoScore)).toBeCloseTo(3.33, 1);
  });
  it("when the sandbox is down at grading time the code is left for a person, not scored zero silently", async () => {
    setCodeRunner(sleepless(judge0Stub({ down: true })));
    const { token, test } = await startCodeTest();
    await saveAnswer(t.db, token, codeQ, { answer: { language: "python", source: SRC.ok } }, NOW);
    await submitAttempt(t.db, token, NOW);
    const [at] = await t.db
      .select()
      .from(assessmentAttempts)
      .where(eq(assessmentAttempts.assessmentId, test.id));
    await processGrading(t.db, at.id);
    const [res] = await t.db
      .select()
      .from(assessmentResults)
      .where(eq(assessmentResults.attemptId, at.id));
    expect(res.needsReview).toBe(1);
  });
});
