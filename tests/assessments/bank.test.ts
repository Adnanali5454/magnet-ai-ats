/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import { makeActors, openJob } from "../ats/_kit";
import { approvedRubric, useCollectingQueue } from "../helpers/screening-kit";
import type { Actor } from "../../src/server/ats/ctx";
import {
  approveQuestion,
  createQuestion,
  exportQuestions,
  getQuestion,
  importQuestionsCsv,
  importQuestionsJson,
  listQuestions,
  updateQuestion,
} from "../../src/server/assessments/questions";
import { draftQuestionsFromJob } from "../../src/server/assessments/builder";
import { auditLog, questionBank, questionVersions } from "../../src/server/db/schema";
import {
  coding,
  longAnswer,
  mcq,
  multi,
  q,
  shortAnswer,
  situational,
  typing,
  whiteboard,
} from "./_kit";

const t = setupTestDb("assessments");
let P: Record<string, Actor>;

beforeAll(async () => {
  P = (await makeActors(t)) as never;
  useCollectingQueue();
});

describe("question bank: every type", () => {
  it("creates all graded kinds and stores a first version", async () => {
    const made = [
      await mcq(P.recruiter),
      await multi(P.recruiter),
      await situational(P.recruiter),
      await shortAnswer(P.recruiter),
      await longAnswer(P.recruiter),
      await typing(P.recruiter),
      await coding(P.recruiter),
      await whiteboard(P.recruiter),
    ];
    expect(made.map((m) => m.type)).toEqual([
      "mcq_single",
      "mcq_multiple",
      "situational",
      "short_answer",
      "long_answer",
      "typing",
      "coding",
      "whiteboard",
    ]);
    for (const m of made) expect(m.status).toBe("active");
    const v = await t.db
      .select()
      .from(questionVersions)
      .where(eq(questionVersions.questionId, made[0].id));
    expect(v).toHaveLength(1);
  });

  it("refuses a key that does not match the content, in plain words", async () => {
    await expect(
      q(P.recruiter, {
        type: "mcq_single",
        title: "Bad",
        content: {
          prompt: "p",
          options: [
            { id: "a", text: "x" },
            { id: "b", text: "y" },
          ],
        },
        answer_key: { correct: ["z"] },
      }),
    ).rejects.toThrow(/correct answer must be one of the options/);
    await expect(
      q(P.recruiter, {
        type: "situational",
        title: "Bad",
        content: {
          scenario: "s",
          options: [
            { id: "a", text: "x" },
            { id: "b", text: "y" },
          ],
        },
        answer_key: { scores: { a: 50, b: 20 } },
      }),
    ).rejects.toThrow(/100 percent/);
    await expect(
      q(P.recruiter, {
        type: "coding",
        title: "Bad",
        content: { prompt: "p", languages: ["python"] },
        answer_key: { tests: [] },
      }),
    ).rejects.toThrow(/test case/);
  });

  it("dry run validates without saving", async () => {
    const before = (await listQuestions(P.recruiter, { limit: 200 })).total;
    const r: any = await createQuestion(
      P.recruiter,
      {
        type: "short_answer",
        title: "Dry",
        content: { prompt: "p" },
        answer_key: { accepted: ["x"] },
      },
      { dryRun: true },
    );
    expect(r.dry_run).toBe(true);
    expect((await listQuestions(P.recruiter, { limit: 200 })).total).toBe(before);
  });

  it("changing the content makes a new version and keeps the old one", async () => {
    const m = await mcq(P.recruiter, "Versioned");
    const u: any = await updateQuestion(P.recruiter, m.id, {
      content: { prompt: "New wording", options: m.content.options },
    });
    expect(u.version).toBe(2);
    const vs = await t.db
      .select()
      .from(questionVersions)
      .where(eq(questionVersions.questionId, m.id));
    expect(vs.map((v) => v.version).sort()).toEqual([1, 2]);
    const same: any = await updateQuestion(P.recruiter, m.id, { tags: ["only", "tags"] });
    expect(same.version).toBe(2);
  });

  it("filters by tag, difficulty, type and text", async () => {
    await mcq(P.recruiter, "Filter me", ["findme"], "hard");
    expect((await listQuestions(P.recruiter, { tag: "findme" })).data).toHaveLength(1);
    expect(
      (await listQuestions(P.recruiter, { difficulty: "hard", tag: "findme" })).data,
    ).toHaveLength(1);
    expect(
      (await listQuestions(P.recruiter, { tag: "findme", difficulty: "easy" })).data,
    ).toHaveLength(0);
    expect((await listQuestions(P.recruiter, { q: "filter me" })).data.length).toBeGreaterThan(0);
    expect(
      (await listQuestions(P.recruiter, { type: "typing" })).data.every(
        (r: any) => r.type === "typing",
      ),
    ).toBe(true);
  });
});

describe("who sees the key", () => {
  it("managers see the answer key, viewers and coordinators do not, interviewers and agency are refused", async () => {
    const m = await mcq(P.recruiter, "Key check");
    expect(((await getQuestion(P.recruiter, m.id)) as any).answer_key).toBeTruthy();
    expect(((await getQuestion(P.viewer, m.id)) as any).answer_key).toBeUndefined();
    expect(((await getQuestion(P.coordinator, m.id)) as any).answer_key).toBeUndefined();
    await expect(getQuestion(P.interviewer, m.id)).rejects.toThrow();
    await expect(listQuestions(P.interviewer)).rejects.toThrow();
    await expect(listQuestions(P.agency)).rejects.toThrow();
    await expect(mcq(P.viewer)).rejects.toThrow();
    await expect(mcq(P.coordinator)).rejects.toThrow();
  });
});

describe("import and export", () => {
  const csv = [
    "type,title,prompt,options,correct,scores,accepted,rubric,passage,seconds,min_wpm,min_accuracy,tags,difficulty",
    'mcq_single,Imported capital,"Capital of Spain?",Madrid|Porto|Rome,A,,,,,,,,geo|europe,easy',
    'mcq_multiple,Imported colours,"Pick the warm colours",Red|Blue|Orange,Red|Orange,,,,,,,,colour,medium',
    'situational,Imported SJT,"A guest is upset at the gate.",Calm them and find a manager|Ignore them|Argue,,100|30|0,,,,,,,judgement,medium',
    'short_answer,Imported short,"2+2?",,,,"4|four",,,,,,math,easy',
    'long_answer,Imported long,"Describe a time you led.",,,,,Situation:3|Action:4|Result:3,,,,,leadership,hard',
    "typing,Imported typing,,,,,,,The quick brown fox jumps over the lazy dog today,45,25,85,typing,easy",
    "coding,Imported coding,x,,,,,,,,,,code,medium",
    "mcq_single,Broken,Q?,Only one,Z,,,,,,,,,easy",
  ].join("\n");

  it("dry run reports good and bad rows and saves nothing", async () => {
    const before = (await listQuestions(P.recruiter, { limit: 200 })).total;
    const r: any = await importQuestionsCsv(P.recruiter, csv, { dryRun: true });
    expect(r.rows).toBe(8);
    expect(r.ok).toBe(6);
    expect(r.errors).toBe(2);
    expect(r.results.find((x: any) => x.row === 8).error).toBeTruthy();
    expect((await listQuestions(P.recruiter, { limit: 200 })).total).toBe(before);
  });

  it("saves the good rows and writes an event", async () => {
    const r: any = await importQuestionsCsv(P.recruiter, csv);
    expect(r.created).toBe(6);
    const sj = (await listQuestions(P.recruiter, { q: "Imported SJT" })).data[0] as any;
    expect(sj.type).toBe("situational");
    const full: any = await getQuestion(P.recruiter, sj.id);
    expect(full.answer_key.scores).toEqual({ a: 100, b: 30, c: 0 });
  });

  it("exports JSON that imports again, including coding questions", async () => {
    const out: any = await exportQuestions(P.recruiter, {}, "json");
    expect(out.count).toBeGreaterThan(8);
    expect(out.questions.some((x: any) => x.type === "coding")).toBe(true);
    const some = out.questions
      .filter((x: any) => ["coding", "situational"].includes(x.type))
      .slice(0, 2);
    const back: any = await importQuestionsJson(P.recruiter, { questions: some });
    expect(back.created).toBe(2);
    expect(back.errors).toBe(0);
  });

  it("exports CSV that the CSV import reads back", async () => {
    const out: any = await exportQuestions(P.recruiter, { tag: "geo" }, "csv");
    expect(out.csv.split("\n")[0]).toContain("type,title");
    expect(out.count).toBeGreaterThan(0);
    const back: any = await importQuestionsCsv(P.recruiter, out.csv, { dryRun: true });
    expect(back.errors).toBe(0);
  });

  it("exporting is audited and needs the manage right", async () => {
    await expect(exportQuestions(P.viewer, {}, "json")).rejects.toThrow();
    const rows = await t.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "assessment.questions_exported"));
    expect(rows.length).toBeGreaterThan(0);
  });
});

describe("AI drafts: a person approves", () => {
  let jobId = "";
  beforeAll(async () => {
    jobId = (await openJob(P.recruiter, { title: "Draft Role" })).id;
  });
  it("needs an approved rubric first", async () => {
    await expect(
      draftQuestionsFromJob(P.recruiter, jobId, {
        count: 2,
        types: ["mcq_single"],
        difficulty: "medium",
      }),
    ).rejects.toThrow(/approved rubric/);
  });
  it("saves drafts that tests cannot use until a person approves, and an API key cannot approve", async () => {
    await approvedRubric(P.recruiter, jobId);
    const dry: any = await draftQuestionsFromJob(
      P.recruiter,
      jobId,
      { count: 3, types: ["mcq_single"], difficulty: "easy" },
      { dryRun: true },
    );
    expect(dry.dry_run).toBe(true);
    const r: any = await draftQuestionsFromJob(P.recruiter, jobId, {
      count: 3,
      types: ["mcq_single", "long_answer"],
      difficulty: "medium",
    });
    expect(r.drafted).toBeGreaterThan(0);
    expect(r.model.mock).toBe(true);
    const drafts = (await listQuestions(P.recruiter, { status: "draft" })).data as any[];
    expect(drafts.length).toBe(r.drafted);
    expect(drafts.every((d) => d.ai_drafted)).toBe(true);
    // not in the usable bank
    expect(
      (await listQuestions(P.recruiter, { status: "active" })).data.some(
        (x: any) => x.id === drafts[0].id,
      ),
    ).toBe(false);
    await expect(approveQuestion(P.recruiter, drafts[0].id, { viaSession: false })).rejects.toThrow(
      /web app/,
    );
    const ok: any = await approveQuestion(P.recruiter, drafts[0].id, { viaSession: true });
    expect(ok.status).toBe("active");
    expect(ok.approved_at).toBeTruthy();
    await expect(
      approveQuestion(P.recruiter, drafts[0].id, { viaSession: true }),
    ).rejects.toThrow();
    const [row] = await t.db.select().from(questionBank).where(eq(questionBank.id, drafts[0].id));
    expect(row.approvedBy).toBe(P.recruiter.userId);
  });
});
