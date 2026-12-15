/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeAll, describe, expect, it } from "vitest";
import { setupTestDb } from "../helpers/setup-test-db";
import * as C from "../../src/server/ats/candidates";
import * as CRM from "../../src/server/ats/crm";
import * as A from "../../src/server/ats/applications";
import { makeActors, newCandidate, openJob } from "./_kit";
import type { Actor } from "../../src/server/ats/ctx";

const t = setupTestDb("ats");
let P: Record<string, Actor>;
beforeAll(async () => {
  P = await makeActors(t);
});

describe("tags, notes, tasks, pools, views", () => {
  it("tags are case-insensitive, reusable and filterable", async () => {
    const c = await newCandidate(P.recruiter);
    await CRM.addTag(P.recruiter, c.id, "Silver Medalist");
    await CRM.addTag(P.recruiter, c.id, "silver medalist");
    const got = await C.getCandidate(P.recruiter, c.id);
    expect(got.tags.map((x) => x.name)).toEqual(["silver medalist"]);
    expect(
      (await C.listCandidates(P.recruiter, { tag: "SILVER MEDALIST", limit: 10 })).data.map(
        (x) => x.id,
      ),
    ).toEqual([c.id]);
    expect((await CRM.listTags(P.recruiter))[0]).toMatchObject({
      name: "silver medalist",
      candidates: 1,
    });
    await CRM.removeTag(P.recruiter, c.id, "silver medalist");
    expect((await C.getCandidate(P.recruiter, c.id)).tags).toEqual([]);
  });

  it("@mentions keep only real people and create a task for them", async () => {
    const c = await newCandidate(P.recruiter);
    const n = await CRM.addNote(P.recruiter, c.id, {
      body: "@Meera please look",
      mentions: [P.coordinator.userId!, "00000000-0000-0000-0000-000000000000"],
    });
    expect(n.mentions).toEqual([P.coordinator.userId]);
    const tasks = await CRM.listTasks(P.coordinator, {});
    expect(
      tasks.some((x: any) => x.title.includes("mentioned you") && x.candidate_id === c.id),
    ).toBe(true);
    const notes = await CRM.listNotes(P.recruiter, c.id);
    expect(notes[0].body).toBe("@Meera please look");
  });

  it("tasks: create, list mine, complete; due today counts on Home", async () => {
    const c = await newCandidate(P.recruiter);
    const before = (await CRM.homeNumbers(P.recruiter)).tasksDue;
    const task = await CRM.createTask(P.recruiter, {
      title: "Call back",
      candidateId: c.id,
      dueAt: new Date().toISOString(),
    });
    expect((await CRM.homeNumbers(P.recruiter)).tasksDue).toBe(before + 1);
    expect((await CRM.listTasks(P.recruiter, { status: "open" })).map((x: any) => x.id)).toContain(
      task.id,
    );
    await expect(CRM.completeTask(P.coordinator, task.id)).rejects.toThrow();
    expect((await CRM.completeTask(P.recruiter, task.id)).status).toBe("done");
    expect((await CRM.homeNumbers(P.recruiter)).tasksDue).toBe(before);
  });

  it("talent pools: create, add, no duplicates, list, remove", async () => {
    const p = await CRM.createPool(P.recruiter, { name: "Pune designers", kind: "city" });
    await expect(CRM.createPool(P.recruiter, { name: "Pune designers" })).rejects.toThrow(
      /already exists/,
    );
    const c = await newCandidate(P.recruiter);
    expect((await CRM.addToPool(P.recruiter, p.id, c.id)).added).toBe(true);
    expect((await CRM.addToPool(P.recruiter, p.id, c.id)).added).toBe(false);
    expect((await CRM.listPools(P.recruiter)).find((x) => x.id === p.id)?.members).toBe(1);
    expect((await C.listCandidates(P.recruiter, { pool_id: p.id, limit: 10 })).data).toHaveLength(
      1,
    );
    expect((await C.getCandidate(P.recruiter, c.id)).pools.map((x) => x.name)).toEqual([
      "Pune designers",
    ]);
    expect((await CRM.getPool(P.recruiter, p.id)).members).toHaveLength(1);
    await CRM.removeFromPool(P.recruiter, p.id, c.id);
    expect((await CRM.getPool(P.recruiter, p.id)).members).toHaveLength(0);
  });

  it("saved views are per person unless shared", async () => {
    await CRM.saveView(P.recruiter, {
      scope: "pipeline",
      name: "Strong matches",
      config: { minScore: 70 },
    });
    await CRM.saveView(P.admin, {
      scope: "pipeline",
      name: "Shared view",
      config: {},
      shared: true,
    });
    const mine = await CRM.listViews(P.recruiter, "pipeline");
    expect(mine.map((v) => v.name).sort()).toEqual(["Shared view", "Strong matches"]);
    expect((await CRM.listViews(P.manager, "pipeline")).map((v) => v.name)).toEqual([
      "Shared view",
    ]);
  });

  it("consent, files, profile versions and the Home numbers are real", async () => {
    const job = await openJob(P.recruiter, { title: "Counts" });
    const c = await newCandidate(P.recruiter, {
      consent: { purpose: "processing", given: true, channel: "form", textVersion: "v3" },
    });
    await A.addApplication(P.recruiter, { candidateId: c.id, jobId: job.id });
    let got = await C.getCandidate(P.recruiter, c.id);
    expect(got.consents[0]).toMatchObject({
      purpose: "processing",
      given: true,
      text_version: "v3",
    });
    await C.setConsent(P.recruiter, c.id, { purpose: "processing", given: false });
    got = await C.getCandidate(P.recruiter, c.id);
    expect(got.consents[0].given).toBe(false);
    const f = await C.addFile(P.recruiter, c.id, {
      name: "cv.pdf",
      mime: "application/pdf",
      contentBase64: Buffer.from("%PDF-1.4 test").toString("base64"),
      parsedText: "Typescript SQL",
    });
    expect(f.sha256).toHaveLength(64);
    expect((await C.getCandidate(P.recruiter, c.id)).files[0]).toMatchObject({
      name: "cv.pdf",
      parse_status: "parsed",
    });
    expect((await C.readFile(P.recruiter, f.id)).content?.toString()).toContain("%PDF");
    await expect(C.readFile(P.viewer, f.id)).rejects.toThrow();
    await C.addProfileVersion(P.recruiter, c.id, { skills: ["x"] });
    await C.addProfileVersion(P.recruiter, c.id, { skills: ["y"] });
    expect((await C.getCandidate(P.recruiter, c.id)).profile?.version).toBe(2);
    const h = await CRM.homeNumbers(P.recruiter);
    expect(h.jobsOpen).toBeGreaterThanOrEqual(1);
    expect(h.candidates).toBeGreaterThanOrEqual(1);
    expect(h.applicationsToReview).toBeGreaterThanOrEqual(1);
    expect(h.interviewsToday).toBe(0);
    const sim = await C.similarCandidates(P.recruiter, c.id);
    expect(Array.isArray(sim)).toBe(true);
  });
});

describe("candidate patching", () => {
  it("a patch keeps skills and other fields that were not sent", async () => {
    const c = await newCandidate(P.recruiter, { skills: ["figma", "sql"], city: "Pune" });
    const u = await C.updateCandidate(P.recruiter, c.id, { headline: "Designer who codes" });
    expect(u.headline).toBe("Designer who codes");
    expect(u.skills).toEqual(["figma", "sql"]);
    expect(u.city).toBe("Pune");
  });
});
