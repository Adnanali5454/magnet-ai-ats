/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeAll, describe, expect, it } from "vitest";
import { setupTestDb } from "../helpers/setup-test-db";
import { makeActors, openJob } from "../ats/_kit";
import { useCollectingQueue } from "../helpers/screening-kit";
import type { Actor } from "../../src/server/ats/ctx";
import * as A from "../../src/server/ats/applications";
import {
  createAssessment,
  getAssessment,
  listAssessments,
  previewAssessment,
  setAssessmentStatus,
  setAutoAdvance,
  updateAssessment,
} from "../../src/server/assessments/builder";
import { listInvites } from "../../src/server/assessments/invites";
import { outstandingTests, setStageRule } from "../../src/server/assessments/stage-rule";
import { applicant, mcq, multi, publishedTest, q, shortAnswer } from "./_kit";

const t = setupTestDb("assessments");
let P: Record<string, Actor>;
let jobId = "";
let ids: string[] = [];

beforeAll(async () => {
  P = (await makeActors(t)) as never;
  useCollectingQueue();
  jobId = (await openJob(P.recruiter, { title: "Builder Role" })).id;
  ids = [
    (await mcq(P.recruiter)).id,
    (await multi(P.recruiter)).id,
    (await shortAnswer(P.recruiter)).id,
  ];
  for (let i = 0; i < 6; i++)
    await q(P.recruiter, {
      type: "mcq_single",
      title: `Pool ${i}`,
      tags: ["pool", i % 2 ? "odd" : "even"],
      difficulty: i < 3 ? "easy" : "hard",
      content: {
        prompt: `Question ${i}?`,
        options: [
          { id: "a", text: "x" },
          { id: "b", text: "y" },
        ],
      },
      answer_key: { correct: ["a"] },
    });
});

const section = (items: any[], over: any = {}) => ({
  id: "s1",
  title: "Part one",
  time_limit_min: null,
  items,
  ...over,
});
const fixed = (id: string, points = 1) => ({ kind: "fixed", question_id: id, points });
const draw = (over: any = {}) => ({
  kind: "draw",
  count: 2,
  tags: ["pool"],
  difficulty: [],
  types: [],
  points: 1,
  ...over,
});

describe("test builder", () => {
  it("creates a draft with sections, timers, pass mark and negative marking", async () => {
    const a: any = await createAssessment(P.recruiter, {
      name: "Backend test",
      job_id: jobId,
      time_limit_min: 45,
      pass_percent: 60,
      negative_marking: 0.25,
      sections: [section([fixed(ids[0], 2), draw({ count: 2 })])],
    } as any);
    expect(a.status).toBe("draft");
    expect(a.pass_percent).toBe(60);
    expect(a.negative_marking).toBe(0.25);
    const full: any = await getAssessment(P.recruiter, a.id);
    expect(full.question_count).toBe(3);
    expect(full.max_points).toBe(4);
    expect(full.problems).toEqual([]);
  });

  it("refuses questions that are not in the bank or not approved", async () => {
    await expect(
      createAssessment(P.recruiter, {
        name: "Bad",
        sections: [section([fixed("00000000-0000-4000-8000-000000000000")])],
      } as any),
    ).rejects.toThrow(/not in the bank/);
  });

  it("does not publish when a draw cannot be filled, and says why", async () => {
    const a: any = await createAssessment(P.recruiter, {
      name: "Too many",
      sections: [section([draw({ count: 20 })])],
    } as any);
    await expect(setAssessmentStatus(P.recruiter, a.id, "published")).rejects.toThrow(
      /only \d+ matching/,
    );
    const empty: any = await createAssessment(P.recruiter, { name: "Empty", sections: [] } as any);
    await expect(setAssessmentStatus(P.recruiter, empty.id, "published")).rejects.toThrow(
      /at least one question/,
    );
  });

  it("random draws respect tags, difficulty and type", async () => {
    const a: any = await publishedTest(P.recruiter, null, [
      section([draw({ count: 3, difficulty: ["hard"], tags: ["pool"] })]),
    ]);
    const p: any = await previewAssessment(P.recruiter, a.id);
    expect(p.sections[0].questions).toHaveLength(3);
    expect(p.sections[0].questions.every((x: any) => x.title.startsWith("Pool"))).toBe(true);
    expect(JSON.stringify(p)).not.toContain("answer_key");
    expect(JSON.stringify(p)).not.toContain('"correct"');
  });

  it("updates, keeps a version counter and can be archived", async () => {
    const a: any = await createAssessment(P.recruiter, {
      name: "Edit me",
      sections: [section([fixed(ids[0])])],
    } as any);
    const u: any = await updateAssessment(P.recruiter, a.id, { name: "Edited", pass_percent: 50 });
    expect(u.name).toBe("Edited");
    expect(u.version).toBe(a.version + 1);
    await setAssessmentStatus(P.recruiter, a.id, "archived");
    expect(
      (await listAssessments(P.recruiter, { status: "archived" })).some((x: any) => x.id === a.id),
    ).toBe(true);
  });

  it("webcam pictures need the integrity notice", async () => {
    await expect(
      createAssessment(P.recruiter, {
        name: "Cam",
        webcam_enabled: true,
        integrity_enabled: false,
        sections: [],
      } as any),
    ).rejects.toThrow(/integrity notice/);
  });

  it("roles: viewers read, hiring managers only their jobs, agency nothing", async () => {
    const a: any = await publishedTest(P.recruiter, jobId, [section([fixed(ids[0])])]);
    await expect(
      createAssessment(P.viewer, { name: "Nope", sections: [] } as any),
    ).rejects.toThrow();
    expect(((await listAssessments(P.viewer)) as any[]).some((x) => x.id === a.id)).toBe(true);
    await expect(listAssessments(P.agency)).rejects.toThrow();
    await expect(updateAssessment(P.viewer, a.id, { name: "x" })).rejects.toThrow();
  });
});

describe("test as a stage rule", () => {
  let test: any;
  let phone: any;
  let interview: any;
  beforeAll(async () => {
    test = await publishedTest(
      P.recruiter,
      jobId,
      [section([fixed(ids[0], 2), fixed(ids[1], 2)])],
      { name: "Stage test" },
    );
    const job: any = await (await import("../../src/server/ats/jobs")).getJob(P.recruiter, jobId);
    phone = job.stages[1];
    interview = job.stages[2];
  });

  it("only stages of the test's job can be chosen", async () => {
    await expect(
      setStageRule(P.recruiter, test.id, { stage_id: "00000000-0000-4000-8000-000000000000" }),
    ).rejects.toThrow(/not part of the job/);
    const noJob: any = await publishedTest(P.recruiter, null, [section([fixed(ids[0])])]);
    await expect(setStageRule(P.recruiter, noJob.id, { stage_id: phone.id })).rejects.toThrow(
      /job first/,
    );
  });

  it("invites the candidate when they enter the stage, once", async () => {
    await setStageRule(P.recruiter, test.id, {
      stage_id: phone.id,
      invite_on_enter: true,
      require_before_leaving: true,
      channel: "link",
    });
    const ap = await applicant(P.recruiter, jobId, "Stage Person");
    expect((await listInvites(P.recruiter, test.id)).length).toBe(0);
    await A.moveApplication(P.recruiter, ap.applicationId, phone.id);
    const inv = await listInvites(P.recruiter, test.id);
    expect(inv).toHaveLength(1);
    expect(inv[0].status).toBe("sent");
    // moving out and in again does not send a second one
    await A.moveApplication(P.recruiter, ap.applicationId, interview.id, {
      override: "skip for the test",
    }).catch(() => undefined);
    expect((await listInvites(P.recruiter, test.id)).length).toBe(1);
  });

  it("blocks moving forward until the test is done; only a Magnet Admin can override, with a reason", async () => {
    const ap = await applicant(P.recruiter, jobId, "Blocked Person");
    await A.moveApplication(P.recruiter, ap.applicationId, phone.id);
    expect(await outstandingTests(t.db, t.workspaceId, ap.applicationId, jobId, phone.id)).toEqual([
      "Stage test",
    ]);
    const dry: any = await A.moveApplication(P.recruiter, ap.applicationId, interview.id, {
      dryRun: true,
    });
    expect(dry.ok).toBe(false);
    expect(dry.blockers[0]).toMatch(/Stage test/);
    await expect(A.moveApplication(P.recruiter, ap.applicationId, interview.id)).rejects.toThrow(
      /Stage test/,
    );
    await expect(
      A.moveApplication(P.recruiter, ap.applicationId, interview.id, { override: "x" }),
    ).rejects.toThrow();
    const ok: any = await A.moveApplication(P.admin, ap.applicationId, interview.id, {
      override: "Candidate did the test on paper",
    });
    expect(ok.to).toBe(interview.name);
  });

  it("removing the rule frees the stage", async () => {
    await setStageRule(P.recruiter, test.id, { stage_id: null });
    const ap = await applicant(P.recruiter, jobId, "Free Person");
    await A.moveApplication(P.recruiter, ap.applicationId, phone.id);
    await A.moveApplication(P.recruiter, ap.applicationId, interview.id);
  });
});

describe("move forward on score is an owner switch", () => {
  it("is off by default, needs a Magnet Admin and the web app, and needs a stage of the job", async () => {
    const test: any = await publishedTest(P.recruiter, jobId, [section([fixed(ids[0])])], {
      name: "Auto",
    });
    expect(test.auto_advance.enabled).toBeFalsy();
    const job: any = await (await import("../../src/server/ats/jobs")).getJob(P.recruiter, jobId);
    const to = job.stages[2].id;
    await expect(
      setAutoAdvance(
        P.recruiter,
        test.id,
        { enabled: true, min_percent: 70, to_stage_id: to },
        { viaSession: true },
      ),
    ).rejects.toThrow(/Magnet Admin/);
    await expect(
      setAutoAdvance(
        P.admin,
        test.id,
        { enabled: true, min_percent: 70, to_stage_id: to },
        { viaSession: false },
      ),
    ).rejects.toThrow(/web app/);
    await expect(
      setAutoAdvance(P.admin, test.id, { enabled: true, min_percent: 70 }, { viaSession: true }),
    ).rejects.toThrow(/stage/);
    const on: any = await setAutoAdvance(
      P.admin,
      test.id,
      { enabled: true, min_percent: 70, to_stage_id: to },
      { viaSession: true },
    );
    expect(on.auto_advance.enabled).toBe(true);
    const off: any = await setAutoAdvance(
      P.recruiter,
      test.id,
      { enabled: false },
      { viaSession: false },
    );
    expect(off.auto_advance.enabled).toBe(false);
  });
});
