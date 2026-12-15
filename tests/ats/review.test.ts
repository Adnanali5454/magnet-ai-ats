/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeAll, describe, expect, it } from "vitest";
import { setupTestDb } from "../helpers/setup-test-db";
import * as A from "../../src/server/ats/applications";
import * as C from "../../src/server/ats/candidates";
import * as CRM from "../../src/server/ats/crm";
import * as R from "../../src/server/ats/requisitions";
import { handleApiV1, sessionAuth } from "../../src/server/rest/router";
import { resetRateLimits } from "../../src/server/rest/limits";
import * as J from "../../src/server/ats/jobs";
import { eq } from "drizzle-orm";
import { applications, auditLog, jobs, requisitions } from "../../src/server/db/schema";
import { makeActors, newCandidate, openJob, reasonId, stageByName } from "./_kit";
import type { Actor } from "../../src/server/ats/ctx";

/** Regression tests for the Phase 1A independent review findings. */
const t = setupTestDb("ats");
let P: Record<string, Actor>;
let jobA: any, jobB: any;

beforeAll(async () => {
  P = await makeActors(t);
  jobA = await openJob(P.recruiter, { title: "Review A" });
  jobB = await openJob(P.recruiter, { title: "Review B" });
  await J.setTeam(P.recruiter, jobA.id, [
    { userId: P.recruiter.userId!, role: "recruiter" },
    { userId: P.agency.userId!, role: "agency" },
  ]);
});

describe("skill filter keeps workspace and role scope (#6)", () => {
  it("agency and interviewer only see their own people when filtering by skill", async () => {
    const own = (await C.createCandidate(P.agency, {
      fullName: "Agency Own",
      email: "own.skill@example.test",
      skills: ["rustlang"],
      jobId: jobA.id,
    })) as any;
    const other = await newCandidate(P.recruiter, { skills: ["rustlang"] });
    const app = await A.addApplication(P.recruiter, { candidateId: other.id, jobId: jobB.id });
    const ag = await C.listCandidates(P.agency, { skill: "rustlang", limit: 50 });
    expect(ag.data.map((c) => c.id)).toEqual([own.candidate.id]);
    expect((await C.listCandidates(P.interviewer, { skill: "rustlang", limit: 50 })).data).toEqual(
      [],
    );
    await A.assignApplication(P.recruiter, app.id, P.interviewer.userId!);
    expect(
      (await C.listCandidates(P.interviewer, { skill: "RUSTLANG", limit: 50 })).data.map(
        (c) => c.id,
      ),
    ).toEqual([other.id]);
    expect((await C.listCandidates(P.manager, { skill: "rustlang", limit: 50 })).data).toEqual([]);
  });
});

describe("agency only sees applications of jobs shared with them (#1)", () => {
  it("a recruiter adding the agency's candidate to an unshared job does not expose that application", async () => {
    const r = (await C.createCandidate(P.agency, {
      fullName: "Agency Two",
      email: "two.agency@example.test",
      jobId: jobA.id,
    })) as any;
    const app = await A.addApplication(P.recruiter, {
      candidateId: r.candidate.id,
      jobId: jobB.id,
    });
    const cards = await A.queryApplications(P.agency, { candidateId: r.candidate.id });
    expect(cards.data.map((c) => c.job_id)).toEqual([jobA.id]);
    await expect(A.moveApplication(P.agency, app.id, "x")).rejects.toThrow();
    const full = (await C.getCandidate(P.agency, r.candidate.id)) as any;
    expect(full.applications.map((x: any) => x.job_id)).toEqual([jobA.id]);
  });
});

describe("cursors round trip (#7)", () => {
  it("candidates and applications page 2 differs from page 1", async () => {
    for (let i = 0; i < 4; i++) {
      const c = await newCandidate(P.recruiter);
      await A.addApplication(P.recruiter, { candidateId: c.id, jobId: jobB.id });
    }
    const p1 = await C.listCandidates(P.recruiter, { limit: 2 });
    expect(p1.next_cursor).toBeTruthy();
    const p2 = await C.listCandidates(P.recruiter, { limit: 2, cursor: p1.next_cursor! });
    expect(p2.data.length).toBe(2);
    expect(p2.data.map((c) => c.id)).not.toEqual(expect.arrayContaining([p1.data[0].id]));
    expect(p2.data[0].id < p1.data[1].id).toBe(true);
    const a1 = await A.queryApplications(P.recruiter, { limit: 2 });
    const { decodeCursor } = await import("../../src/server/rest/limits");
    const a2 = await A.queryApplications(P.recruiter, {
      limit: 2,
      afterId: decodeCursor(a1.next_cursor),
    });
    expect(a2.data[0].id < a1.data[1].id).toBe(true);
  });
});

describe("parsed profile JSON is role gated (#4)", () => {
  it("interviewer gets work fields only; recruiter gets everything", async () => {
    const c = await newCandidate(P.recruiter);
    const app = await A.addApplication(P.recruiter, { candidateId: c.id, jobId: jobB.id });
    await C.addProfileVersion(P.recruiter, c.id, {
      skills: ["go"],
      email: "leak@example.test",
      phone: "9000000000",
      address: "1 Example Street",
      current_ctc: 900000,
    });
    await A.assignApplication(P.recruiter, app.id, P.interviewer.userId!);
    const iv = (await C.getCandidate(P.interviewer, c.id)) as any;
    expect(iv.profile.data).toEqual({ skills: ["go"] });
    expect(JSON.stringify(iv)).not.toContain("leak@example.test");
    const viewer = (await C.getCandidate(P.viewer, c.id)) as any;
    expect(viewer.profile.data).toEqual({ skills: ["go"] });
    const rec = (await C.getCandidate(P.recruiter, c.id)) as any;
    expect(rec.profile.data.email).toBe("leak@example.test");
    const hm = await stageByName(P.recruiter, jobB.id, "Applied");
    expect(hm).toBeTruthy();
  });
});

const rate = (keys: string[], score = 4) => keys.map((key) => ({ key, score }));
const ALL = ["skills", "communication", "problem_solving", "team_fit"];

describe("getJob hides internal data from agency and interviewer (#2)", () => {
  it("no team emails, criteria, knock-outs, AI draft or requisition link", async () => {
    const j = await openJob(P.recruiter, {
      title: "Internal Data",
      screeningQuestions: [
        { question: "Can you relocate?", type: "yes_no", knockoutExpected: "yes" },
      ],
    });
    await J.setCriteria(P.recruiter, j.id, { criteria: [{ key: "x" }], knockouts: [{ k: 1 }] });
    await J.setTeam(P.recruiter, j.id, [
      { userId: P.recruiter.userId!, role: "recruiter" },
      { userId: P.agency.userId!, role: "agency" },
      { userId: P.interviewer.userId!, role: "panel" },
    ]);
    const full = await J.getJob(P.recruiter, j.id);
    expect(full.criteria).not.toBeNull();
    expect(JSON.stringify(full.screening_questions)).toContain("knockoutExpected");
    for (const who of [P.agency, P.interviewer]) {
      const v = await J.getJob(who, j.id);
      expect(v.criteria).toBeNull();
      expect(v.jd_meta).toEqual({});
      expect(v.requisition_id).toBeNull();
      expect(JSON.stringify(v.screening_questions)).not.toContain("knockoutExpected");
      expect(v.hiring_team.every((m) => m.email === undefined)).toBe(true);
    }
  });
});

describe("hire undo, scorecard gate and stale writes (#8 #9 #10)", () => {
  it("hired can be undone by a recruiter or admin with a reason, and it is audited", async () => {
    const j = await openJob(P.recruiter, { title: "Hire Undo" });
    const c = await newCandidate(P.recruiter);
    const app = await A.addApplication(P.recruiter, { candidateId: c.id, jobId: j.id });
    const hired = await stageByName(P.recruiter, j.id, "Hired");
    expect((await A.moveApplication(P.recruiter, app.id, hired.id)).status).toBe("hired");
    await expect(A.reopenApplication(P.manager, app.id, { reason: "oops" })).rejects.toThrow();
    await expect(A.reopenApplication(P.recruiter, app.id)).rejects.toThrow(/why/);
    const r = await A.reopenApplication(P.recruiter, app.id, { reason: "Offer fell through" });
    expect(r.status).toBe("active");
    expect(r.stage_name).toBe("Offer");
    const logs = await t.db.select().from(auditLog).where(eq(auditLog.entityId, app.id));
    expect(JSON.stringify(logs.map((l) => l.after))).toContain("Offer fell through");
  });
  it("only the last stage may be Hired", async () => {
    const j = await openJob(P.recruiter, { title: "Stage Kinds" });
    const st = (await J.getJob(P.recruiter, j.id)).stages.map((s) => ({
      id: s.id,
      name: s.name,
      kind: s.kind as any,
      requiresScorecard: s.requires_scorecard,
    }));
    st[2].kind = "hired";
    await expect(J.setStages(P.recruiter, j.id, st)).rejects.toThrow(/Only the last stage/);
  });
  it("scorecards need the current stage, an open application and every criterion", async () => {
    const j = await openJob(P.recruiter, { title: "Scorecard Gate" });
    const c = await newCandidate(P.recruiter);
    const app = await A.addApplication(P.recruiter, { candidateId: c.id, jobId: j.id });
    const screen = await stageByName(P.recruiter, j.id, "Screen");
    const tech = await stageByName(P.recruiter, j.id, "Technical round");
    await A.moveApplication(P.recruiter, app.id, screen.id);
    await A.moveApplication(P.recruiter, app.id, tech.id);
    const base = { recommendation: "yes" as const };
    await expect(
      A.submitScorecard(P.recruiter, app.id, { ...base, ratings: rate(["skills"]) }),
    ).rejects.toThrow(/Rate every criterion/);
    await expect(
      A.submitScorecard(P.recruiter, app.id, { ...base, stageId: screen.id, ratings: rate(ALL) }),
    ).rejects.toThrow(/stage the person is in now/);
    await A.submitScorecard(P.recruiter, app.id, { ...base, ratings: rate(ALL) });
    const rid = await reasonId(P.recruiter);
    await A.rejectApplication(P.recruiter, app.id, { reasonId: rid });
    await expect(
      A.submitScorecard(P.recruiter, app.id, { ...base, ratings: rate(ALL) }),
    ).rejects.toThrow(/rejected/);
  });
  it("an old scorecard does not satisfy the gate after the person returns to the stage", async () => {
    const j = await openJob(P.recruiter, { title: "Gate Reentry" });
    const c = await newCandidate(P.recruiter);
    const app = await A.addApplication(P.recruiter, { candidateId: c.id, jobId: j.id });
    const screen = await stageByName(P.recruiter, j.id, "Screen");
    const tech = await stageByName(P.recruiter, j.id, "Technical round");
    const mgr = await stageByName(P.recruiter, j.id, "Manager round");
    await A.moveApplication(P.recruiter, app.id, screen.id);
    await A.moveApplication(P.recruiter, app.id, tech.id);
    await A.submitScorecard(P.recruiter, app.id, { recommendation: "yes", ratings: rate(ALL) });
    await A.moveApplication(P.recruiter, app.id, mgr.id);
    await A.moveApplication(P.recruiter, app.id, tech.id);
    await expect(A.moveApplication(P.recruiter, app.id, mgr.id)).rejects.toThrow(/scorecard/);
  });
  it("a reject racing a move never leaves a rejected card active", async () => {
    const j = await openJob(P.recruiter, { title: "Race" });
    const rid = await reasonId(P.recruiter);
    const screen = await stageByName(P.recruiter, j.id, "Screen");
    for (let i = 0; i < 6; i++) {
      const c = await newCandidate(P.recruiter);
      const app = await A.addApplication(P.recruiter, { candidateId: c.id, jobId: j.id });
      await Promise.allSettled([
        A.rejectApplication(P.recruiter, app.id, { reasonId: rid }),
        A.moveApplication(P.recruiter, app.id, screen.id),
      ]);
      const [row] = await t.db.select().from(applications).where(eq(applications.id, app.id));
      const rej = await t.sql`select 1 from rejections where application_id = ${app.id}`;
      expect(row.status === "rejected").toBe(rej.length > 0);
    }
  });
  it("a stale move after a reject is a conflict", async () => {
    const j = await openJob(P.recruiter, { title: "Stale" });
    const c = await newCandidate(P.recruiter);
    const app = await A.addApplication(P.recruiter, { candidateId: c.id, jobId: j.id });
    const screen = await stageByName(P.recruiter, j.id, "Screen");
    await A.rejectApplication(P.recruiter, app.id, { reasonId: await reasonId(P.recruiter) });
    await expect(A.moveApplication(P.recruiter, app.id, screen.id)).rejects.toThrow(/reopen/);
    const [row] = await t.db.select().from(applications).where(eq(applications.id, app.id));
    expect(row.status).toBe("rejected");
  });
});

describe("job lifecycle and team (#14 #15 #16 #17)", () => {
  it("reopening needs an approved description", async () => {
    const j = await openJob(P.recruiter, { title: "Reopen Gate" });
    await J.jobAction(P.recruiter, j.id, "close", "done");
    await J.updateJob(P.recruiter, j.id, { description: "Rewritten and unapproved" });
    await expect(J.jobAction(P.recruiter, j.id, "reopen")).rejects.toThrow(/Approve the job/);
    await J.approveDescription(P.recruiter, j.id);
    expect((await J.jobAction(P.recruiter, j.id, "reopen")).status).toBe("open");
  });
  it("a stage that holds rejected or hired applications cannot be removed", async () => {
    const j = await openJob(P.recruiter, { title: "Stage Removal" });
    const c = await newCandidate(P.recruiter);
    const app = await A.addApplication(P.recruiter, { candidateId: c.id, jobId: j.id });
    const screen = await stageByName(P.recruiter, j.id, "Screen");
    await A.moveApplication(P.recruiter, app.id, screen.id);
    await A.rejectApplication(P.recruiter, app.id, { reasonId: await reasonId(P.recruiter) });
    const st = (await J.getJob(P.recruiter, j.id)).stages
      .filter((s) => s.id !== screen.id)
      .map((s) => ({ id: s.id, name: s.name, kind: s.kind as any }));
    await expect(J.setStages(P.recruiter, j.id, st)).rejects.toThrow(/Move or reopen/);
    const [row] = await t.db.select().from(applications).where(eq(applications.id, app.id));
    expect(row.stageId).toBe(screen.id);
  });
  it("replacing the hiring manager removes the old person's access", async () => {
    const j = await openJob(P.recruiter, {
      title: "Manager Swap",
      hiringManagerId: P.manager.userId,
    });
    expect((await J.listJobs(P.manager)).map((x) => x.id)).toContain(j.id);
    await J.updateJob(P.recruiter, j.id, { hiringManagerId: P.manager2.userId });
    expect((await J.listJobs(P.manager)).map((x) => x.id)).not.toContain(j.id);
    expect((await J.listJobs(P.manager2)).map((x) => x.id)).toContain(j.id);
  });
  it("createJob is all or nothing and respects the requisition headcount", async () => {
    const before = await t.db.select().from(jobs);
    await expect(
      J.createJob(P.recruiter, {
        title: "Half Made",
        panelIds: ["00000000-0000-4000-8000-000000000000"],
      }),
    ).rejects.toThrow();
    expect((await t.db.select().from(jobs)).length).toBe(before.length);
    const [r] = await t.db
      .insert(requisitions)
      .values({
        workspaceId: t.workspaceId,
        code: "REQ-9001",
        title: "Two seats",
        department: "Engineering",
        reason: "expansion",
        headcount: 2,
        status: "approved",
        requestedBy: P.admin.userId,
      } as any)
      .returning();
    await J.createJob(P.recruiter, { title: "Seat 1", headcount: 2, requisitionId: r.id });
    await expect(
      J.createJob(P.recruiter, { title: "Seat 3", headcount: 1, requisitionId: r.id }),
    ).rejects.toThrow(/open position/);
  });
});

describe("notes, tasks and tags (#5 #11)", () => {
  it("notes and tasks cannot point at another candidate's application or an unseen job", async () => {
    const mine = await openJob(P.recruiter, { title: "HM Job", hiringManagerId: P.manager.userId });
    const other = await openJob(P.recruiter, {
      title: "Other HM Job",
      hiringManagerId: P.manager2.userId,
    });
    const c = await newCandidate(P.recruiter);
    const a1 = await A.addApplication(P.recruiter, { candidateId: c.id, jobId: mine.id });
    const a2 = await A.addApplication(P.recruiter, { candidateId: c.id, jobId: other.id });
    const c2 = await newCandidate(P.recruiter);
    const foreign = await A.addApplication(P.recruiter, { candidateId: c2.id, jobId: mine.id });
    await expect(CRM.addNote(P.manager, c.id, { body: "x", applicationId: a2.id })).rejects.toThrow(
      /does not belong/,
    );
    await expect(
      CRM.addNote(P.manager, c.id, { body: "x", applicationId: foreign.id }),
    ).rejects.toThrow(/does not belong/);
    await expect(
      CRM.createTask(P.manager, { title: "Chase", candidateId: c.id, jobId: other.id }),
    ).rejects.toThrow(/No such job/);
    await CRM.addNote(P.manager, c.id, { body: "fine", applicationId: a1.id });
    await CRM.addNote(P.recruiter, c.id, { body: "secret about other job", applicationId: a2.id });
    const bodies = (await CRM.listNotes(P.manager, c.id)).map((n) => n.body);
    expect(bodies).toContain("fine");
    expect(bodies).not.toContain("secret about other job");
  });
  it("adding an existing tag keeps its colour", async () => {
    await CRM.createTag(P.recruiter, "Referral Star", "violet");
    const again = await CRM.createTag(P.recruiter, "referral star");
    expect(again.color).toBe("violet");
    expect((await CRM.createTag(P.recruiter, "referral star", "red")).color).toBe("red");
  });
});

describe("requisition approvals (#12 #13)", () => {
  const form = {
    title: "Review Role",
    department: "Design",
    headcount: 1,
    reason: "new_role" as const,
  };
  it("only an admin can name approvers, and they must hold the step role", async () => {
    await expect(
      R.createRequisition(P.recruiter, { ...form, approvers: { hr: P.recruiter.userId! } }),
    ).rejects.toThrow(/Only a Magnet Admin/);
    const r = await R.createRequisition(P.admin, {
      ...form,
      approvers: { manager: P.agency.userId! },
    });
    await expect(R.submitRequisition(P.admin, r.id)).rejects.toThrow(/does not hold/);
  });
  it("one person cannot approve two steps", async () => {
    const r = await R.createRequisition(P.recruiter, form, { submit: true });
    await R.decideRequisition(P.admin, r.id, "approve");
    await expect(R.decideRequisition(P.admin, r.id, "approve")).rejects.toThrow(/earlier step/);
    expect((await R.decideRequisition(P.manager, r.id, "approve")).current_step).toBe(2);
  });
  it("a second decision on the same step is a conflict, not a double approval", async () => {
    const r = await R.createRequisition(P.recruiter, form, { submit: true });
    const res = await Promise.allSettled([
      R.decideRequisition(P.manager, r.id, "approve"),
      R.decideRequisition(P.manager2, r.id, "approve"),
    ]);
    expect(res.filter((x) => x.status === "fulfilled").length).toBe(1);
    expect((await R.get(P.recruiter, r.id)).current_step).toBe(1);
  });
  it("the list limit applies after the visibility rules", async () => {
    const mgrOwn = await R.createRequisition(P.manager, { ...form, title: "Manager Own" });
    for (let i = 0; i < 3; i++)
      await R.createRequisition(P.recruiter, { ...form, title: `Vis ${i}` });
    const list = await R.listRequisitions(P.manager, { limit: 1 });
    expect(list.map((x) => x.id)).toEqual([mgrOwn.id]);
  });
});

describe("web sessions have their own rate-limit bucket (#3)", () => {
  it("one person using up their budget does not lock out another", async () => {
    resetRateLimits();
    const as = (a: Actor) =>
      sessionAuth({
        id: a.userId!,
        email: a.email,
        name: a.name,
        roles: a.roles,
        workspaceId: a.workspaceId,
      });
    const call = (a: Actor) =>
      handleApiV1(new Request("http://localhost:4100/api/app/jobs"), {
        ...as(a),
        rateLimitPerMin: 2,
      });
    expect((await call(P.recruiter)).status).toBe(200);
    expect((await call(P.recruiter)).status).toBe(200);
    expect((await call(P.recruiter)).status).toBe(429);
    expect((await call(P.admin)).status).toBe(200);
    expect(as(P.admin).keyId).not.toBe(as(P.recruiter).keyId);
    resetRateLimits();
  });
});

describe("candidate with a job is all or nothing (#17)", () => {
  it("a refused job leaves no candidate behind", async () => {
    const j = await openJob(P.recruiter, { title: "Closed Soon" });
    await J.jobAction(P.recruiter, j.id, "close", "filled");
    const before = (await t.sql`select count(*)::int n from candidates`)[0].n;
    await expect(
      C.createCandidate(P.recruiter, {
        fullName: "Ghost Person",
        email: "ghost@example.test",
        jobId: j.id,
      }),
    ).rejects.toThrow(/not taking/);
    expect((await t.sql`select count(*)::int n from candidates`)[0].n).toBe(before);
  });
});
