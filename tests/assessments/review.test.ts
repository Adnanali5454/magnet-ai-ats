/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import { makeActors, openJob } from "../ats/_kit";
import { useCollectingQueue } from "../helpers/screening-kit";
import { judge0Stub, SRC } from "../helpers/judge0-stub";
import type { Actor } from "../../src/server/ats/ctx";
import { updateQuestion } from "../../src/server/assessments/questions";
import {
  getState,
  saveAnswer,
  startAttempt,
  startLimitFor,
  submitAttempt,
  SUBMITTED_VIEW_GRACE_MS,
} from "../../src/server/assessments/attempt";
import { createInvites } from "../../src/server/assessments/invites";
import {
  computeResult,
  gradeCode,
  overrideGrade,
  processGrading,
} from "../../src/server/assessments/grading";
import {
  attemptReview,
  compareAttempts,
  fileForDownload,
  snapshotImage,
} from "../../src/server/assessments/results";
import { Judge0Runner, setCodeRunner } from "../../src/server/assessments/judge0";
import { updateAssessment } from "../../src/server/assessments/builder";
import { unblind } from "../../src/server/screening/blind";
import { clientIp } from "../../src/server/api/http";
import {
  assessmentAttempts,
  assessmentInvites,
  assessmentResults,
  attemptAnswers,
  attemptFiles,
  integritySnapshots,
  questionBank,
} from "../../src/server/db/schema";
import { applicant, inviteToken, mcq, publishedTest, shortAnswer, typing, q } from "./_kit";

const t = setupTestDb("assessments");
let P: Record<string, Actor>;
let jobId = "";
const NOW = new Date("2026-10-26T10:00:00Z");
const at = (s: number) => new Date(NOW.getTime() + s * 1000);
const fx = (id: string, points: number) => ({ kind: "fixed", question_id: id, points });
const mk = (items: any[], over: any = {}) =>
  publishedTest(P.recruiter, jobId, [{ id: "s", title: "Part", time_limit_min: null, items }], {
    time_limit_min: 60,
    shuffle_questions: false,
    shuffle_options: false,
    ...over,
  });
let n = 0;
async function begin(test: any) {
  const ap = await applicant(P.recruiter, jobId, `Review Person ${++n}`);
  const { token } = await inviteToken(P.recruiter, test.id, ap.applicationId);
  await startAttempt(t.db, token, { consent: { integrity: true } }, null, NOW);
  const [row] = await t.db
    .select()
    .from(assessmentAttempts)
    .where(eq(assessmentAttempts.applicationId, ap.applicationId));
  return { ap, token, attemptId: row.id };
}

beforeAll(async () => {
  P = (await makeActors(t)) as never;
  useCollectingQueue();
  process.env.MAGNET_ASSESS_INLINE = "off";
  jobId = (await openJob(P.recruiter, { title: "Review Fix Role" })).id;
});
afterEach(() => {
  setCodeRunner(undefined);
  delete process.env.TRUSTED_PROXY_HOPS;
  delete process.env.WEBHOOK_ALLOW_PRIVATE_HOSTS;
});
afterAll(() => {
  delete process.env.TRUSTED_PROXY_HOPS;
});

describe("1. AI drafts stay drafts until a person approves in the web app", () => {
  it("update cannot activate a draft; other edits still work", async () => {
    const qq = await mcq(P.recruiter, "Draft capital");
    await t.db.update(questionBank).set({ status: "draft" }).where(eq(questionBank.id, qq.id));
    await expect(updateQuestion(P.recruiter, qq.id, { status: "active" })).rejects.toThrow(
      /AI drafted/,
    );
    await expect(updateQuestion(P.recruiter, qq.id, { status: "archived" })).rejects.toThrow();
    const ok: any = await updateQuestion(P.recruiter, qq.id, { title: "Renamed draft" });
    expect(ok.status).toBe("draft");
    const [row] = await t.db.select().from(questionBank).where(eq(questionBank.id, qq.id));
    expect(row.status).toBe("draft");
  });
});

describe("2. typing speed cannot be forged with one big save", () => {
  it("a whole passage in one save goes to a person with no marks", async () => {
    const tq = (await typing(P.recruiter)).id;
    const test = await mk([fx(tq, 10)]);
    const r = await begin(test);
    const passage = "The quick brown fox jumps over the lazy dog near the river bank.";
    await saveAnswer(t.db, r.token, tq, { answer: { typed: passage } }, at(1));
    await submitAttempt(t.db, r.token, at(30));
    await processGrading(t.db, r.attemptId);
    const [a] = await t.db
      .select()
      .from(attemptAnswers)
      .where(eq(attemptAnswers.attemptId, r.attemptId));
    expect(Number(a.autoScore)).toBe(0);
    expect(a.gradedBy).toBe("typing_review");
    expect((a.aiGrade as any).typing.needs_review).toBeTruthy();
    const [res] = await t.db
      .select()
      .from(assessmentResults)
      .where(eq(assessmentResults.attemptId, r.attemptId));
    expect(res.needsReview).toBe(1);
  });
  it("normal typing in small saves is graded automatically", async () => {
    const tq = (await typing(P.recruiter)).id;
    const test = await mk([fx(tq, 10)]);
    const r = await begin(test);
    const passage = "The quick brown fox jumps over the lazy dog near the river bank.";
    for (let i = 1; i <= 8; i++)
      await saveAnswer(
        t.db,
        r.token,
        tq,
        { answer: { typed: passage.slice(0, i * 8) } },
        at(i * 4),
      );
    await submitAttempt(t.db, r.token, at(60));
    await processGrading(t.db, r.attemptId);
    const [a] = await t.db
      .select()
      .from(attemptAnswers)
      .where(eq(attemptAnswers.attemptId, r.attemptId));
    expect(a.gradedBy).toBe("auto");
    expect(Number(a.autoScore)).toBeGreaterThan(0);
  });
});

describe("3. answer keys are only for graders", () => {
  it("a viewer's review and compare carry no keys; a recruiter's do", async () => {
    const m = (await mcq(P.recruiter, "Key check")).id;
    const s = (await shortAnswer(P.recruiter, "Key check short")).id;
    const test = await mk([fx(m, 2), fx(s, 2)]);
    const r1 = await begin(test);
    const r2 = await begin(test);
    for (const r of [r1, r2]) {
      await saveAnswer(t.db, r.token, m, { answer: { selected: ["a"] } }, at(5));
      await submitAttempt(t.db, r.token, at(20));
    }
    const rec: any = await attemptReview(P.recruiter, r1.attemptId);
    const view: any = await attemptReview(P.viewer, r1.attemptId);
    const find = (rev: any, type: string) =>
      rev.sections[0].answers.find((x: any) => x.type === type);
    expect(find(rec, "mcq_single").options.some((o: any) => o.correct === true)).toBe(true);
    expect(find(rec, "short_answer").accepted).toEqual(["Rome", "Roma"]);
    expect(JSON.stringify(view)).not.toMatch(/"correct"|"accepted"|"rubric"|"share"/);
    expect(find(view, "mcq_single").options.every((o: any) => !("correct" in o))).toBe(true);
    const cmp: any = await compareAttempts(P.viewer, [r1.attemptId, r2.attemptId]);
    expect(JSON.stringify(cmp)).not.toMatch(/"correct"|"accepted"|"rubric"|"share"/);
  });
});

describe("4. a coding answer with a rubric is not final at 70%", () => {
  it("is listed for a person when the AI review did not run", async () => {
    const cq = (
      await q(P.recruiter, {
        type: "coding",
        title: "Sum with review",
        tags: ["code"],
        content: {
          prompt: "Read two integers and print their sum.",
          languages: ["python"],
          samples: [{ input: "1 2", expected: "3" }],
        },
        answer_key: {
          tests: [{ input: "10 20", expected: "30", hidden: true }],
          compare: "trim",
          rubric: [{ label: "Readable", points: 5, description: "clear names" }],
        },
      })
    ).id;
    const test = await mk([fx(cq, 10)]);
    const r = await begin(test);
    await saveAnswer(t.db, r.token, cq, { answer: { language: "python", source: SRC.ok } }, at(5));
    await submitAttempt(t.db, r.token, at(30));
    setCodeRunner(
      new Judge0Runner({
        baseUrl: "https://judge0.example.test",
        sleep: async () => undefined,
        fetch: judge0Stub().fetch,
      }),
    );
    await gradeCode(t.db, r.attemptId); // the AI step never runs (skipped or failed)
    const res = await computeResult(t.db, r.attemptId);
    const [a] = await t.db
      .select()
      .from(attemptAnswers)
      .where(eq(attemptAnswers.attemptId, r.attemptId));
    expect(Number(a.autoScore)).toBe(7);
    expect(a.gradedBy).toBe("code_pending");
    expect(res.needsReview).toBe(1);
  });
});

describe("5. no duplicate invites under concurrency", () => {
  it("two parallel invites for one person make one row and report the other as existing", async () => {
    const m = (await mcq(P.recruiter, "Concurrent")).id;
    const test = await mk([fx(m, 1)]);
    const ap = await applicant(P.recruiter, jobId, "Parallel Person");
    const run = () =>
      createInvites(P.recruiter, test.id, {
        application_ids: [ap.applicationId],
        channel: "link",
      } as any) as Promise<any>;
    const out = await Promise.all([run(), run(), run()]);
    expect(out.reduce((s, o) => s + o.invited, 0)).toBe(1);
    const rows = await t.db
      .select()
      .from(assessmentInvites)
      .where(eq(assessmentInvites.applicationId, ap.applicationId));
    expect(rows).toHaveLength(1);
    const skipped = out.flatMap((o) => o.skipped);
    expect(skipped.length).toBe(2);
    expect(skipped.every((s: any) => s.reason.includes("open invite"))).toBe(true);
  });
});

describe("6. the questions go away after submit", () => {
  it("returns questions during a short grace, status only after it", async () => {
    const m = (await mcq(P.recruiter, "Grace")).id;
    const test = await mk([fx(m, 1)]);
    const r = await begin(test);
    await submitAttempt(t.db, r.token, at(10));
    const soon: any = await getState(t.db, r.token, at(60));
    expect(soon.sections[0].questions.length).toBe(1);
    const later: any = await getState(
      t.db,
      r.token,
      new Date(at(10).getTime() + SUBMITTED_VIEW_GRACE_MS + 1000),
    );
    expect(later.status).toBe("submitted");
    expect(later.sections.every((s: any) => s.questions.length === 0)).toBe(true);
    expect(later.questions_hidden).toBe(true);
  });
});

describe("7. photos and files stay closed to a blinded reviewer", () => {
  it("denies snapshots, files and the file list until the reviewer unblinds (audited)", async () => {
    const m = (await mcq(P.recruiter, "Blind media")).id;
    const test = await mk([fx(m, 1)]);
    const r = await begin(test);
    await submitAttempt(t.db, r.token, at(10));
    const [snap] = await t.db
      .insert(integritySnapshots)
      .values({ attemptId: r.attemptId, takenAt: at(5), expiresAt: at(86400 * 30) })
      .returning();
    const [file] = await t.db
      .insert(attemptFiles)
      .values({
        attemptId: r.attemptId,
        questionId: m,
        filename: "a.txt",
        contentType: "text/plain",
        sizeBytes: 1,
        sha256: "x",
        content: Buffer.from("x"),
      })
      .returning();
    await t.sql`update jobs set blind_mode = true where id = ${jobId}`;
    try {
      await expect(snapshotImage(P.recruiter, snap.id)).rejects.toThrow(/blinded/);
      await expect(fileForDownload(P.recruiter, file.id)).rejects.toThrow(/blinded/);
      const rev: any = await attemptReview(P.recruiter, r.attemptId);
      expect(rev.integrity.snapshots.every((s: any) => s.has_image === false)).toBe(true);
      await unblind(P.recruiter, r.ap.applicationId, "checking identity for the interview");
      expect((await fileForDownload(P.recruiter, file.id)).id).toBe(file.id);
      await expect(snapshotImage(P.recruiter, snap.id)).rejects.toThrow(/no picture/);
    } finally {
      await t.sql`update jobs set blind_mode = false where id = ${jobId}`;
    }
  });
});

describe("8. client address and start limits", () => {
  const req = (xff: string) =>
    new Request("http://x.test/", { headers: { "x-forwarded-for": xff } });
  it("reads the address the trusted proxy appended, not what the caller put first", () => {
    expect(clientIp(req("6.6.6.6, 203.0.113.9"))).toBe("203.0.113.9");
    process.env.TRUSTED_PROXY_HOPS = "2";
    expect(clientIp(req("6.6.6.6, 203.0.113.9, 10.0.0.2"))).toBe("203.0.113.9");
    process.env.TRUSTED_PROXY_HOPS = "0";
    expect(clientIp(req("6.6.6.6"))).toBeNull();
    delete process.env.TRUSTED_PROXY_HOPS;
    expect(clientIp(new Request("http://x.test/"))).toBeNull();
  });
  it("a test can raise its own start limit", async () => {
    const m = (await mcq(P.recruiter, "Campus")).id;
    const test = await mk([fx(m, 1)]);
    expect((await startLimitFor(t.db, await tokenFor(test.id))).perHour).toBeNull();
    await updateAssessment(P.recruiter, test.id, { starts_per_ip_per_hour: 900 });
    const lim = await startLimitFor(t.db, await tokenFor(test.id));
    expect(lim.perHour).toBe(900);
    expect(lim.assessmentId).toBe(test.id);
  });
  async function tokenFor(testId: string) {
    const ap = await applicant(P.recruiter, jobId, `Limit Person ${++n}`);
    return (await inviteToken(P.recruiter, testId, ap.applicationId)).token;
  }
});

describe("9. only a person in the web app confirms a grade", () => {
  it("an API key call records a suggestion and leaves the review open", async () => {
    const lq = (
      await q(P.recruiter, {
        type: "long_answer",
        title: "Confirm gate",
        content: { prompt: "Explain an index." },
        answer_key: { rubric: [{ label: "Defines", points: 10, description: "speeds lookups" }] },
      })
    ).id;
    const test = await mk([fx(lq, 10)]);
    const r = await begin(test);
    await saveAnswer(
      t.db,
      r.token,
      lq,
      { answer: { text: "An index is a structure that speeds up lookups on a column." } },
      at(5),
    );
    await submitAttempt(t.db, r.token, at(30));
    await processGrading(t.db, r.attemptId);
    const [a] = await t.db
      .select()
      .from(attemptAnswers)
      .where(eq(attemptAnswers.attemptId, r.attemptId));
    const viaKey: any = await overrideGrade(P.recruiter, a.id, { score: 10, note: "fine" });
    expect(viaKey.suggestion_recorded).toBe(true);
    const [after] = await t.db.select().from(attemptAnswers).where(eq(attemptAnswers.id, a.id));
    expect(after.humanScore).toBeNull();
    expect((after.aiGrade as any).suggested.score).toBe(10);
    const [res] = await t.db
      .select()
      .from(assessmentResults)
      .where(eq(assessmentResults.attemptId, r.attemptId));
    expect(res.needsReview).toBe(1);
    const dry: any = await overrideGrade(P.recruiter, a.id, { score: 10 }, { dryRun: true });
    expect(dry.dry_run).toBe(true);
    const viaWeb: any = await overrideGrade(P.recruiter, a.id, { score: 10 }, { viaSession: true });
    expect(viaWeb.result.needs_review).toBe(0);
  });
});

describe("10. the Judge0 address gets the SSRF guard", () => {
  const run = (baseUrl: string, stub = judge0Stub()) =>
    new Judge0Runner({ baseUrl, sleep: async () => undefined, fetch: stub.fetch }).run({
      language: "python",
      source: SRC.ok,
      cases: [{ id: "s1", stdin: "1 2", expected: "3" }],
    });
  it("refuses metadata, private and credentialed addresses and never calls them", async () => {
    for (const url of [
      "http://169.254.169.254",
      "https://10.1.2.3",
      "https://user:pw@judge0.example.test",
    ]) {
      const stub = judge0Stub();
      const r = await run(url, stub);
      expect(r[0].status).toBe("internal_error");
      expect(stub.calls).toHaveLength(0);
    }
  });
  it("a private host works only when it is on the allowlist", async () => {
    process.env.WEBHOOK_ALLOW_PRIVATE_HOSTS = "10.1.2.3";
    const stub = judge0Stub();
    const r = await run("https://10.1.2.3", stub);
    expect(r[0].ok).toBe(true);
    expect(stub.calls.length).toBeGreaterThan(0);
    // link-local is never allowed
    process.env.WEBHOOK_ALLOW_PRIVATE_HOSTS = "169.254.169.254";
    expect((await run("https://169.254.169.254"))[0].status).toBe("internal_error");
  });
});
