/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import * as A from "../../src/server/ats/applications";
import * as AI from "../../src/server/ats/ai-panel";
import * as C from "../../src/server/ats/candidates";
import * as CRM from "../../src/server/ats/crm";
import * as J from "../../src/server/ats/jobs";
import { auditLog } from "../../src/server/db/schema";
import { blindIndex, normalizePhone } from "../../src/server/ats/pii";
import { makeActors, newCandidate, openJob } from "./_kit";
import type { Actor } from "../../src/server/ats/ctx";

const t = setupTestDb("ats");
let P: Record<string, Actor>;
let jobA: any, jobB: any;
let c1: any, c2: any, cAgency: any;
let app1: any, app2: any, appAgency: any;

beforeAll(async () => {
  P = await makeActors(t);
  jobA = await openJob(P.recruiter, { title: "Job A", hiringManagerId: P.manager.userId });
  jobB = await openJob(P.recruiter, { title: "Job B", hiringManagerId: P.manager2.userId });
  c1 = await newCandidate(P.recruiter, {
    fullName: "Alpha Applicant",
    email: "alpha@example.test",
    phone: "+91 98765 43210",
    currentCtc: 900000,
    expectedCtc: 1200000,
  });
  c2 = await newCandidate(P.recruiter, {
    fullName: "Beta Applicant",
    email: "beta@example.test",
    phone: "9123456780",
  });
  app1 = await A.addApplication(P.recruiter, { candidateId: c1.id, jobId: jobA.id });
  app2 = await A.addApplication(P.recruiter, { candidateId: c2.id, jobId: jobB.id });
  await J.setTeam(P.recruiter, jobA.id, [
    { userId: P.recruiter.userId!, role: "recruiter" },
    { userId: P.manager.userId!, role: "hiring_manager" },
    { userId: P.agency.userId!, role: "agency" },
  ]);
});

describe("personal data at rest", () => {
  it("email, phone, pay and notes are encrypted; blind index finds exact matches only", async () => {
    const [row] =
      await t.sql`select email_enc, email_idx, phone_enc, phone_idx, current_ctc_enc from candidates where id = ${c1.id}`;
    for (const col of ["email_enc", "phone_enc", "current_ctc_enc"]) {
      expect(row[col]).toMatch(/^enc:v1:/);
      expect(row[col]).not.toContain("alpha");
    }
    expect(row.email_idx).toBe(blindIndex("email", "ALPHA@example.test "));
    expect(row.phone_idx).toBe(blindIndex("phone", "09876543210"));
    expect(normalizePhone("+91 98765 43210")).toBe("9876543210");
    const dup = await C.findDuplicates(P.recruiter, { phone: "98765-43210" });
    expect(dup.map((d) => d.candidate_id)).toContain(c1.id);
    expect(await C.findDuplicates(P.recruiter, { email: "alph@example.test" })).toEqual([]);
    await CRM.addNote(P.recruiter, c1.id, { body: "secret salary talk", isPrivate: true });
    const [n] = await t.sql`select body_enc from notes where candidate_id = ${c1.id}`;
    expect(n.body_enc).toMatch(/^enc:v1:/);
    expect(n.body_enc).not.toContain("secret");
    const [i] =
      await t.sql`select value_enc from candidate_identities where candidate_id = ${c1.id} and kind = 'email'`;
    expect(i.value_enc).not.toContain("alpha@");
  });

  it("creating a person with an existing email or phone stops with the match; staff may force it", async () => {
    await expect(
      C.createCandidate(P.recruiter, { fullName: "Alpha Again", email: "ALPHA@example.test" }),
    ).rejects.toMatchObject({ status: 409, details: { duplicates: [{ candidate_id: c1.id }] } });
    const forced = await C.createCandidate(P.recruiter, {
      fullName: "Alpha Forced",
      email: "alpha@example.test",
      allowDuplicate: true,
    });
    expect(forced.candidate.full_name).toBe("Alpha Forced");
    const full = await C.getCandidate(P.recruiter, c1.id);
    expect(full.duplicates.some((d) => d.full_name === "Alpha Forced")).toBe(true);
  });

  it("reading contact or pay is audit logged; the list does not reveal them", async () => {
    await C.getCandidate(P.recruiter, c2.id);
    const logs = await t.db.select().from(auditLog).where(eq(auditLog.entityId, c2.id));
    expect(logs.some((l) => l.action === "candidate.sensitive_read")).toBe(true);
    const list = await C.listCandidates(P.recruiter, { limit: 50 });
    expect(JSON.stringify(list)).not.toContain("beta@example.test");
    expect(JSON.stringify(list)).not.toMatch(/current_ctc|"email"|"phone"/);
  });
});

describe("Interviewer: only assigned candidates and only scorecard-relevant fields", () => {
  it("sees nothing until assigned", async () => {
    expect((await C.listCandidates(P.interviewer, { limit: 50 })).data).toHaveLength(0);
    await expect(C.getCandidate(P.interviewer, c1.id)).rejects.toThrow(/No such candidate/);
    expect(await J.listJobs(P.interviewer)).toEqual([]);
    await A.assignApplication(P.recruiter, app1.id, P.interviewer.userId!);
  });
  it("then sees the assigned person with a reduced profile", async () => {
    const list = await C.listCandidates(P.interviewer, { limit: 50 });
    expect(list.data.map((c) => c.id)).toEqual([c1.id]);
    const c = (await C.getCandidate(P.interviewer, c1.id)) as any;
    expect(c.full_name).toBe("Alpha Applicant");
    for (const k of [
      "email",
      "phone",
      "current_ctc",
      "expected_ctc",
      "source_id",
      "owner_id",
      "notice_period_days",
    ])
      expect(c, k).not.toHaveProperty(k);
    expect(c.identities).toEqual([]);
    expect(c.consents).toEqual([]);
    expect(c.tags).toEqual([]);
    expect(c.applications[0]).not.toHaveProperty("match_score");
    expect((await J.listJobs(P.interviewer)).map((j) => j.id)).toEqual([jobA.id]);
    await expect(C.getCandidate(P.interviewer, c2.id)).rejects.toThrow();
    await expect(AI.aiPanel(P.interviewer, app1.id)).rejects.toThrow();
    const pipe = await A.pipelineForJob(P.interviewer, jobA.id);
    expect(pipe.cards).toHaveLength(1);
    expect(pipe.cards[0]).not.toHaveProperty("match_score");
    expect(pipe.cards[0]).not.toHaveProperty("source");
  });
  it("sees only their own notes, cannot write candidates, can submit a scorecard", async () => {
    await CRM.addNote(P.recruiter, c1.id, { body: "recruiter note" });
    await CRM.addNote(P.interviewer, c1.id, { body: "my note" });
    expect((await CRM.listNotes(P.interviewer, c1.id)).map((n) => n.body)).toEqual(["my note"]);
    await expect(C.updateCandidate(P.interviewer, c1.id, { headline: "x" })).rejects.toThrow();
    await expect(
      A.submitScorecard(P.interviewer, app2.id, {
        ratings: [{ key: "skills", score: 3 }],
        recommendation: "no",
      }),
    ).rejects.toThrow(/No such/);
    await J.setScorecard(
      P.recruiter,
      jobA.id,
      (await J.getJob(P.recruiter, jobA.id)).stages[0].id,
      {
        criteria: [{ key: "skills", label: "Skills" }],
      },
    );
    expect(
      (
        await A.submitScorecard(P.interviewer, app1.id, {
          ratings: [{ key: "skills", score: 3 }],
          recommendation: "yes",
        })
      ).ok,
    ).toBe(true);
    const tl = await A.applicationTimeline(P.interviewer, c1.id);
    expect(
      tl.every((e) =>
        ["stage_changed", "application_created", "scorecard_submitted"].includes(e.type),
      ),
    ).toBe(true);
  });
});

describe("Agency: only own candidates", () => {
  it("creates and sees only what it submitted", async () => {
    const r = await C.createCandidate(P.agency, {
      fullName: "Agency Person",
      email: "agency.person@example.test",
      jobId: jobA.id,
    });
    cAgency = r.candidate;
    appAgency = r.application;
    expect(appAgency.stage_name).toBe("Applied");
    expect((await C.listCandidates(P.agency, { limit: 50 })).data.map((c) => c.id)).toEqual([
      cAgency.id,
    ]);
    await expect(C.getCandidate(P.agency, c1.id)).rejects.toThrow(/No such candidate/);
    expect(((await C.getCandidate(P.agency, cAgency.id)) as any).email).toBe(
      "agency.person@example.test",
    ); // their own
    expect((await J.listJobs(P.agency)).map((j) => j.id)).toEqual([jobA.id]);
    expect((await A.pipelineForJob(P.agency, jobA.id)).cards.map((c) => c.candidate_id)).toEqual([
      cAgency.id,
    ]);
  });
  it("cannot see internal fields, notes, tags or scores; cannot move or reject; cannot learn about other people's duplicates", async () => {
    const c = (await C.getCandidate(P.agency, cAgency.id)) as any;
    expect(c).not.toHaveProperty("source_id");
    expect(c).not.toHaveProperty("owner_id");
    expect(c.consents).toEqual([]);
    expect(await CRM.listNotes(P.agency, cAgency.id)).toEqual([]);
    await expect(CRM.addNote(P.agency, cAgency.id, { body: "x" })).rejects.toThrow();
    await expect(
      A.moveApplication(
        P.agency,
        appAgency.id,
        (await J.getJob(P.recruiter, jobA.id)).stages[1].id,
      ),
    ).rejects.toThrow();
    await expect(AI.aiPanel(P.agency, appAgency.id)).rejects.toThrow();
    const err: any = await C.createCandidate(P.agency, {
      fullName: "Alpha Sneaky",
      email: "alpha@example.test",
    }).catch((e) => e);
    expect(err.status).toBe(409);
    expect(err.details.duplicates.length).toBeGreaterThan(0);
    for (const d of err.details.duplicates)
      expect(d).toMatchObject({ candidate_id: null, full_name: null });
    await expect(
      C.createCandidate(P.agency, {
        fullName: "Alpha Sneaky",
        email: "alpha@example.test",
        allowDuplicate: true,
      }),
    ).rejects.toMatchObject({ status: 409 });
  });
  it("cannot submit to a job that is not shared with them", async () => {
    await expect(
      C.createCandidate(P.agency, {
        fullName: "Wrong Job",
        email: "wrong@example.test",
        jobId: jobB.id,
      }),
    ).rejects.toThrow(/No such job/);
  });
});

describe("Viewer: read only; Hiring manager: own jobs", () => {
  it("viewer reads but never writes and never sees contact or pay", async () => {
    const c = (await C.getCandidate(P.viewer, c1.id)) as any;
    expect(c.full_name).toBe("Alpha Applicant");
    expect(c).not.toHaveProperty("email");
    expect(c).not.toHaveProperty("current_ctc");
    expect(c.identities).toEqual([]);
    await expect(
      C.createCandidate(P.viewer, { fullName: "X Y", email: "x@example.test" }),
    ).rejects.toThrow();
    await expect(C.updateCandidate(P.viewer, c1.id, { headline: "x" })).rejects.toThrow();
    await expect(CRM.addNote(P.viewer, c1.id, { body: "x" })).rejects.toThrow();
    await expect(CRM.addTag(P.viewer, c1.id, "x")).rejects.toThrow();
    await expect(CRM.createPool(P.viewer, { name: "No pool" })).rejects.toThrow();
    await expect(CRM.createTask(P.viewer, { title: "nope" })).rejects.toThrow();
    await expect(
      A.addApplication(P.viewer, { candidateId: c1.id, jobId: jobA.id }),
    ).rejects.toThrow();
    expect(await CRM.listNotes(P.viewer, c1.id)).toBeDefined();
  });
  it("viewer does not see private notes of others", async () => {
    expect(
      (await CRM.listNotes(P.viewer, c1.id)).some((n) => n.body === "secret salary talk"),
    ).toBe(false);
    expect((await CRM.listNotes(P.admin, c1.id)).some((n) => n.body === "secret salary talk")).toBe(
      true,
    );
    expect(
      (await CRM.listNotes(P.recruiter, c1.id)).some((n) => n.body === "secret salary talk"),
    ).toBe(true); // author
  });
  it("hiring manager sees candidates of their own job with contact, not other jobs; can move", async () => {
    const list = await C.listCandidates(P.manager, { limit: 50 });
    expect(list.data.map((c) => c.id).sort()).toEqual([c1.id, cAgency.id].sort());
    expect(((await C.getCandidate(P.manager, c1.id)) as any).email).toBe("alpha@example.test");
    await expect(C.getCandidate(P.manager, c2.id)).rejects.toThrow();
    const stage = (await J.getJob(P.manager, jobA.id)).stages[1];
    expect((await A.moveApplication(P.manager, app1.id, stage.id)).to).toBe(stage.name);
    await expect(A.moveApplication(P.manager, app2.id, stage.id)).rejects.toThrow();
    expect((await CRM.homeNumbers(P.manager)).jobsOpen).toBe(1);
  });
});
