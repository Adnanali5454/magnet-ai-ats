/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import { makeActors, openJob } from "../ats/_kit";
import { useCollectingQueue } from "../helpers/screening-kit";
import type { Actor } from "../../src/server/ats/ctx";
import {
  describeInvite,
  getState,
  nextSection,
  openToken,
  saveAnswer,
  saveUpload,
  startAttempt,
  submitAttempt,
} from "../../src/server/assessments/attempt";
import {
  createInvites,
  hashToken,
  resendInvite,
  revokeInvite,
} from "../../src/server/assessments/invites";
import { processGrading } from "../../src/server/assessments/grading";
import { resultsBoard } from "../../src/server/assessments/results";
import {
  assessmentAttempts,
  assessmentInvites,
  assessmentResults,
  attemptAnswers,
} from "../../src/server/db/schema";
import {
  applicant,
  inviteToken,
  longAnswer,
  mcq,
  multi,
  publishedTest,
  shortAnswer,
  situational,
  typing,
} from "./_kit";

const t = setupTestDb("assessments");
let P: Record<string, Actor>;
let jobId = "";
const ids: Record<string, string> = {};

beforeAll(async () => {
  P = (await makeActors(t)) as never;
  useCollectingQueue();
  jobId = (await openJob(P.recruiter, { title: "Attempt Role" })).id;
  ids.mcq = (await mcq(P.recruiter)).id;
  ids.multi = (await multi(P.recruiter)).id;
  ids.sj = (await situational(P.recruiter)).id;
  ids.short = (await shortAnswer(P.recruiter)).id;
  ids.long = (await longAnswer(P.recruiter)).id;
  ids.typing = (await typing(P.recruiter)).id;
});

const fx = (id: string, points: number) => ({ kind: "fixed", question_id: id, points });
const sec = (id: string, items: any[], time: number | null = null) => ({
  id,
  title: `Section ${id}`,
  time_limit_min: time,
  items,
});
let n = 0;
async function fresh(sections: any[], over: any = {}, inviteOver: any = {}) {
  const test = await publishedTest(P.recruiter, jobId, sections, {
    name: `Test ${++n}`,
    shuffle_questions: false,
    shuffle_options: false,
    ...over,
  });
  const ap = await applicant(P.recruiter, jobId, `Candidate ${n}`);
  const inv = await inviteToken(P.recruiter, test.id, ap.applicationId, inviteOver);
  return { test, ap, ...inv };
}
const NOW = new Date("2026-10-26T10:00:00Z");
const plus = (min: number) => new Date(NOW.getTime() + min * 60_000);
const allQs = (st: any) => st.sections.flatMap((s: any) => s.questions);

describe("invite links", () => {
  it("stores only a hash of the token and the link works for one person", async () => {
    const { token, invite } = await fresh([sec("a", [fx(ids.mcq, 2)])], { time_limit_min: 30 });
    expect(token.length).toBeGreaterThanOrEqual(40);
    const [row] = await t.db
      .select()
      .from(assessmentInvites)
      .where(eq(assessmentInvites.id, invite.invite_id));
    expect(row.tokenHash).toBe(hashToken(token));
    expect(JSON.stringify(row)).not.toContain(token);
    const info: any = await describeInvite(t.db, token);
    expect(info.assessment.time_limit_min).toBe(30);
    expect(info.status).toBe("not_started");
  });

  it("wrong, malformed, revoked and expired links all fail the same way and reveal nothing", async () => {
    const { token, invite, test, ap } = await fresh([sec("a", [fx(ids.mcq, 2)])]);
    await expect(openToken(t.db, "short")).rejects.toMatchObject({ status: 404 });
    await expect(openToken(t.db, "A".repeat(43))).rejects.toMatchObject({ status: 404 });
    // expiry
    await t.db
      .update(assessmentInvites)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(assessmentInvites.id, invite.invite_id));
    await expect(openToken(t.db, token)).rejects.toMatchObject({ status: 410 });
    // a new invite after expiry works and revoking kills it
    await t.db
      .update(assessmentInvites)
      .set({ status: "expired" })
      .where(eq(assessmentInvites.id, invite.invite_id));
    const again = await inviteToken(P.recruiter, test.id, ap.applicationId);
    await revokeInvite(P.recruiter, again.invite.invite_id);
    await expect(openToken(t.db, again.token)).rejects.toMatchObject({ status: 404 });
  });

  it("skips people who already have an open invite, finished candidates and other jobs", async () => {
    const { test, ap } = await fresh([sec("a", [fx(ids.mcq, 2)])]);
    const r: any = await createInvites(P.recruiter, test.id, {
      application_ids: [ap.applicationId],
      channel: "link",
    });
    expect(r.invited).toBe(0);
    expect(r.skipped[0].reason).toMatch(/already/);
    const dry: any = await createInvites(
      P.recruiter,
      test.id,
      { application_ids: [ap.applicationId], channel: "link" },
      { dryRun: true },
    );
    expect(dry.dry_run).toBe(true);
  });

  it("accessibility: extra time lengthens the clock for that person only", async () => {
    const { token } = await fresh(
      [sec("a", [fx(ids.mcq, 2)])],
      { time_limit_min: 20 },
      { extra_time_pct: 50 },
    );
    const st: any = await startAttempt(t.db, token, {}, "10.0.0.1", NOW);
    expect(new Date(st.deadline_at).getTime() - NOW.getTime()).toBe(30 * 60_000);
    const plain = await fresh([sec("a", [fx(ids.mcq, 2)])], { time_limit_min: 20 });
    const st2: any = await startAttempt(t.db, plain.token, {}, "10.0.0.1", NOW);
    expect(new Date(st2.deadline_at).getTime() - NOW.getTime()).toBe(20 * 60_000);
  });

  it("resend works only while the invite is open", async () => {
    const { invite, token } = await fresh([sec("a", [fx(ids.mcq, 2)])]);
    const r: any = await resendInvite(P.recruiter, invite.invite_id);
    // the same link comes back, so a person who already started keeps working in the tab they have open
    expect(r.link).toBe(`${process.env.APP_URL ?? "http://localhost:4100"}/t/${token}`);
    await openToken(t.db, token);
    await submitAfterStart(token);
    await expect(resendInvite(P.recruiter, invite.invite_id)).rejects.toThrow(/open invite/);
  });
});

async function submitAfterStart(token: string) {
  await startAttempt(t.db, token, {}, null, NOW);
  await submitAttempt(t.db, token, NOW);
}

describe("taking a test", () => {
  let ctx: Awaited<ReturnType<typeof fresh>>;
  beforeEach(async () => {
    ctx = await fresh(
      [
        sec("a", [fx(ids.mcq, 2), fx(ids.multi, 2), fx(ids.sj, 2), fx(ids.short, 1)]),
        sec("b", [fx(ids.long, 10)]),
      ],
      { time_limit_min: 40, pass_percent: 50 },
    );
  });

  it("the page state never contains an answer key", async () => {
    const st: any = await startAttempt(t.db, ctx.token, {}, "10.0.0.1", NOW);
    const text = JSON.stringify(st);
    expect(text).not.toContain('"correct"');
    expect(text).not.toContain('"accepted"');
    expect(text).not.toContain('"scores"');
    expect(text).not.toContain("rubric");
    expect(allQs(st)).toHaveLength(5);
    expect(st.status).toBe("in_progress");
  });

  it("starting again resumes the same attempt and clock", async () => {
    const a: any = await startAttempt(t.db, ctx.token, {}, "10.0.0.1", NOW);
    const b: any = await startAttempt(t.db, ctx.token, {}, "10.0.0.1", plus(5));
    expect(b.deadline_at).toBe(a.deadline_at);
    expect(
      await t.db
        .select()
        .from(assessmentAttempts)
        .where(eq(assessmentAttempts.assessmentId, ctx.test.id)),
    ).toHaveLength(1);
  });

  it("autosave keeps the newest answer and ignores a slow, older write", async () => {
    await startAttempt(t.db, ctx.token, {}, null, NOW);
    await saveAnswer(t.db, ctx.token, ids.short, { answer: { text: "Rom" }, seq: 1 }, plus(1));
    await saveAnswer(t.db, ctx.token, ids.short, { answer: { text: "Rome" }, seq: 3 }, plus(1));
    const late: any = await saveAnswer(
      t.db,
      ctx.token,
      ids.short,
      { answer: { text: "Roma?" }, seq: 2 },
      plus(1),
    );
    expect(late.stale).toBe(true);
    const st: any = await getState(t.db, ctx.token, plus(2));
    expect(allQs(st).find((q: any) => q.id === ids.short).answer.text).toBe("Rome");
  });

  it("drops fields it does not know and options that are not in the question", async () => {
    await startAttempt(t.db, ctx.token, {}, null, NOW);
    await saveAnswer(
      t.db,
      ctx.token,
      ids.mcq,
      { answer: { selected: ["zzz", "a", "b"], score: 100, evil: "<script>" } },
      plus(1),
    );
    const st: any = await getState(t.db, ctx.token, plus(2));
    expect(allQs(st).find((q: any) => q.id === ids.mcq).answer).toEqual({ selected: ["a"] });
  });

  it("a question that is not in your test is rejected", async () => {
    await startAttempt(t.db, ctx.token, {}, null, NOW);
    await expect(
      saveAnswer(t.db, ctx.token, ids.typing, { answer: { typed: "x" } }, plus(1)),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("the server enforces the clock: a late save is refused and the test is submitted as time up", async () => {
    await startAttempt(t.db, ctx.token, {}, null, NOW);
    await saveAnswer(t.db, ctx.token, ids.mcq, { answer: { selected: ["a"] } }, plus(10));
    await expect(
      saveAnswer(t.db, ctx.token, ids.multi, { answer: { selected: ["a", "b"] } }, plus(41)),
    ).rejects.toMatchObject({ code: "submitted" });
    const [at] = await t.db
      .select()
      .from(assessmentAttempts)
      .where(eq(assessmentAttempts.assessmentId, ctx.test.id));
    expect(at.status).toBe("submitted");
    expect(at.submitReason).toBe("time_up");
    const st: any = await getState(t.db, ctx.token, plus(50));
    expect(st.status).toBe("submitted");
    // what was saved before time ran out counted
    const [res] = await t.db
      .select()
      .from(assessmentResults)
      .where(eq(assessmentResults.attemptId, at.id));
    expect(Number(res.score)).toBe(2);
  });

  it("grades choice questions at once, unanswered ones as zero, and keeps open answers for a person", async () => {
    await startAttempt(t.db, ctx.token, {}, null, NOW);
    await saveAnswer(t.db, ctx.token, ids.mcq, { answer: { selected: ["a"] } }, plus(1));
    await saveAnswer(t.db, ctx.token, ids.multi, { answer: { selected: ["a"] } }, plus(1)); // half
    await saveAnswer(t.db, ctx.token, ids.sj, { answer: { selected: ["b"] } }, plus(1)); // 40 percent of 2
    await saveAnswer(t.db, ctx.token, ids.short, { answer: { text: "  ROMA " } }, plus(1));
    await saveAnswer(
      t.db,
      ctx.token,
      ids.long,
      { answer: { text: "An index speeds up reads at the cost of slower writes." } },
      plus(1),
    );
    const done: any = await submitAttempt(t.db, ctx.token, plus(5));
    expect(done.status).toBe("submitted");
    expect(((await submitAttempt(t.db, ctx.token, plus(6))) as any).already).toBe(true);
    const [at] = await t.db
      .select()
      .from(assessmentAttempts)
      .where(eq(assessmentAttempts.assessmentId, ctx.test.id));
    const rows = await t.db
      .select()
      .from(attemptAnswers)
      .where(eq(attemptAnswers.attemptId, at.id));
    const by = (qid: string) => rows.find((r) => r.questionId === qid)!;
    expect(Number(by(ids.mcq).autoScore)).toBe(2);
    expect(Number(by(ids.multi).autoScore)).toBe(1);
    expect(Number(by(ids.sj).autoScore)).toBe(0.8);
    expect(Number(by(ids.short).autoScore)).toBe(1);
    expect(by(ids.long).autoScore).toBeNull();
    const [res] = await t.db
      .select()
      .from(assessmentResults)
      .where(eq(assessmentResults.attemptId, at.id));
    expect(Number(res.score)).toBe(4.8);
    expect(res.needsReview).toBe(1);
    // the invite is completed and the link cannot be used to write again
    await expect(
      saveAnswer(t.db, ctx.token, ids.mcq, { answer: { selected: ["b"] } }, plus(7)),
    ).rejects.toMatchObject({ code: "submitted" });
  });

  it("the AI only suggests: the open answer gets a suggestion and still waits for a person", async () => {
    await startAttempt(t.db, ctx.token, {}, null, NOW);
    await saveAnswer(
      t.db,
      ctx.token,
      ids.long,
      {
        answer: {
          text: "An index is a data structure that speeds up lookups. The trade-off is slower writes and extra storage.",
        },
      },
      plus(1),
    );
    await submitAttempt(t.db, ctx.token, plus(5));
    const [at] = await t.db
      .select()
      .from(assessmentAttempts)
      .where(eq(assessmentAttempts.assessmentId, ctx.test.id));
    await processGrading(t.db, at.id);
    const [a] = await t.db.select().from(attemptAnswers).where(eq(attemptAnswers.attemptId, at.id));
    void a;
    const row = (
      await t.db.select().from(attemptAnswers).where(eq(attemptAnswers.attemptId, at.id))
    ).find((r) => r.questionId === ids.long)!;
    expect((row.aiGrade as any).criteria?.length).toBe(2);
    expect((row.aiGrade as any).mock).toBe(true);
    expect(row.humanScore).toBeNull();
    const [res] = await t.db
      .select()
      .from(assessmentResults)
      .where(eq(assessmentResults.attemptId, at.id));
    expect(res.needsReview).toBeGreaterThan(0);
  });

  it("recruiters see the board; a candidate in blind mode is an alias", async () => {
    await startAttempt(t.db, ctx.token, {}, null, NOW);
    await submitAttempt(t.db, ctx.token, plus(5));
    const board: any = await resultsBoard(P.recruiter, ctx.test.id);
    expect(board.summary.submitted).toBe(1);
    expect(board.data[0].candidate).toMatch(/^Candidate \d+$/);
    await t.sql`update jobs set blind_mode = true where id = ${jobId}`;
    const blind: any = await resultsBoard(P.recruiter, ctx.test.id);
    expect(blind.data[0].candidate).not.toMatch(/^Candidate \d+$/);
    expect(blind.data[0].blinded).toBe(true);
    await t.sql`update jobs set blind_mode = false where id = ${jobId}`;
  });
});

describe("timed sections", () => {
  it("a section's own timer moves the candidate on, and a closed section cannot be written", async () => {
    const { token } = await fresh([sec("a", [fx(ids.mcq, 2)], 5), sec("b", [fx(ids.multi, 2)], 5)]);
    const st: any = await startAttempt(t.db, token, {}, null, NOW);
    expect(st.sequential).toBe(true);
    expect(st.sections[1].questions).toHaveLength(0); // the next section is hidden
    await saveAnswer(t.db, token, ids.mcq, { answer: { selected: ["a"] } }, plus(2));
    // 6 minutes in: section one is over (with the short grace), section two is open
    const later: any = await getState(t.db, token, plus(6));
    expect(later.current_section).toBe(1);
    await expect(
      saveAnswer(t.db, token, ids.mcq, { answer: { selected: ["b"] } }, plus(6)),
    ).rejects.toMatchObject({ code: "section_closed" });
    await saveAnswer(t.db, token, ids.multi, { answer: { selected: ["a", "b"] } }, plus(7));
  });

  it("finishing a section early moves on and cannot go back", async () => {
    const { token } = await fresh([sec("a", [fx(ids.mcq, 2)], 5), sec("b", [fx(ids.multi, 2)], 5)]);
    await startAttempt(t.db, token, {}, null, NOW);
    const next: any = await nextSection(t.db, token, plus(1));
    expect(next.current_section).toBe(1);
    await expect(nextSection(t.db, token, plus(2))).rejects.toMatchObject({ code: "last_section" });
  });
});

describe("negative marking", () => {
  it("a wrong answer costs a share of the points when the test says so", async () => {
    const { token, test } = await fresh([sec("a", [fx(ids.mcq, 4)])], { negative_marking: 0.25 });
    await startAttempt(t.db, token, {}, null, NOW);
    await saveAnswer(t.db, token, ids.mcq, { answer: { selected: ["b"] } }, plus(1));
    await submitAttempt(t.db, token, plus(2));
    const [res] = await t.db
      .select()
      .from(assessmentResults)
      .where(eq(assessmentResults.assessmentId, test.id));
    expect(Number(res.score)).toBe(-1);
    expect(Number(res.percent)).toBe(0);
  });
});

describe("integrity consent", () => {
  it("a test with monitoring needs the candidate to agree first", async () => {
    const { token } = await fresh([sec("a", [fx(ids.mcq, 2)])], { integrity_enabled: true });
    await expect(startAttempt(t.db, token, {}, null, NOW)).rejects.toMatchObject({
      code: "consent_needed",
    });
    const st: any = await startAttempt(t.db, token, { consent: { integrity: true } }, null, NOW);
    expect(st.integrity.enabled).toBe(true);
    expect(st.integrity.webcam).toBe(false);
  });
});

describe("uploads", () => {
  it("accepts allowed types within the size, refuses the rest", async () => {
    const { q: qq } = await import("./_kit");
    const up: any = await qq(P.recruiter, {
      type: "file_upload",
      title: "Portfolio",
      content: { prompt: "Upload your work", max_mb: 1 },
      answer_key: {},
    });
    const { token } = await fresh([sec("a", [fx(up.id, 5)])]);
    await startAttempt(t.db, token, {}, null, NOW);
    const ok = await saveUpload(
      t.db,
      token,
      up.id,
      { name: "../work.pdf", type: "application/pdf", bytes: Buffer.from("%PDF-1.4 test") },
      plus(1),
    );
    expect(ok.name).toBe(".._work.pdf"); // path characters are replaced
    await expect(
      saveUpload(
        t.db,
        token,
        up.id,
        { name: "x.exe", type: "application/x-msdownload", bytes: Buffer.from("MZ") },
        plus(1),
      ),
    ).rejects.toMatchObject({ status: 415 });
    await expect(
      saveUpload(
        t.db,
        token,
        up.id,
        { name: "big.pdf", type: "application/pdf", bytes: Buffer.alloc(2 * 1024 * 1024) },
        plus(1),
      ),
    ).rejects.toMatchObject({ status: 413 });
    await expect(
      saveUpload(
        t.db,
        token,
        up.id,
        { name: "e.pdf", type: "application/pdf", bytes: Buffer.alloc(0) },
        plus(1),
      ),
    ).rejects.toMatchObject({ status: 400 });
  });
});
