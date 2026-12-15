import { beforeAll, describe, expect, it } from "vitest";
import { setupTestDb } from "../helpers/setup-test-db";
import * as J from "../../src/server/ats/jobs";
import * as R from "../../src/server/ats/requisitions";
import { PIPELINE_TEMPLATES, PIPELINE_TEMPLATE_KEYS } from "../../src/lib/ats";
import { aiCalls } from "../../src/server/db/schema";
import { makeActors, openJob } from "./_kit";
import type { Actor } from "../../src/server/ats/ctx";

const t = setupTestDb("ats");
let P: Record<string, Actor>;
beforeAll(async () => {
  P = await makeActors(t);
});

describe("jobs", () => {
  it("creates a job with stages and default scorecards for every pipeline template", async () => {
    for (const key of PIPELINE_TEMPLATE_KEYS) {
      const j = await J.createJob(P.recruiter, { title: `Role ${key}`, pipelineTemplate: key });
      expect(j.stages.map((s) => s.name)).toEqual(
        PIPELINE_TEMPLATES[key].stages.map((s) => s.name),
      );
      const need = j.stages.filter((s) => s.requires_scorecard).length;
      expect(j.scorecards.length).toBe(need);
      expect(j.stages[0].kind).toBe("applied");
      expect(j.stages.at(-1)!.kind).toBe("hired");
      expect(j.hiring_team.some((m) => m.role === "recruiter")).toBe(true);
    }
  });

  it("only Magnet Admin and Recruiter manage jobs; hiring manager sees only their own", async () => {
    await expect(J.createJob(P.manager, { title: "Nope" })).rejects.toThrow();
    await expect(J.createJob(P.viewer, { title: "Nope" })).rejects.toThrow();
    const mine = await J.createJob(P.recruiter, {
      title: "Manager's job",
      hiringManagerId: P.manager.userId,
    });
    const other = await J.createJob(P.recruiter, { title: "Someone else's job" });
    const seen = (await J.listJobs(P.manager)).map((j) => j.id);
    expect(seen).toContain(mine.id);
    expect(seen).not.toContain(other.id);
    await expect(J.getJob(P.manager, other.id)).rejects.toThrow(/No such job/);
    expect((await J.listJobs(P.viewer)).length).toBeGreaterThan(5);
    expect(await J.listJobs(P.interviewer)).toEqual([]);
  });

  it("a job from a requisition needs the requisition approved", async () => {
    const r = await R.createRequisition(
      P.recruiter,
      { title: "From req", department: "Ops", reason: "backfill" },
      { submit: true },
    );
    await expect(
      J.createJob(P.recruiter, { title: "From req", requisitionId: r.id }),
    ).rejects.toThrow(/not approved/);
  });

  it("publish needs an approved description; editing it needs approval again", async () => {
    const j = await J.createJob(P.recruiter, { title: "Publish me", description: "Draft text" });
    await expect(J.jobAction(P.recruiter, j.id, "publish")).rejects.toThrow(
      /Approve the job description/,
    );
    await J.approveDescription(P.recruiter, j.id);
    expect((await J.jobAction(P.recruiter, j.id, "publish")).status).toBe("open");
    const edited = await J.updateJob(P.recruiter, j.id, { description: "New text" });
    expect(edited.description_status).toBe("draft");
    expect(edited.status).toBe("on_hold"); // an open job is held until the new text is approved
    await expect(J.jobAction(P.recruiter, j.id, "publish")).rejects.toThrow(/Approve/);
  });

  it("close, archive, reopen and clone as draft; save as template", async () => {
    const j = await openJob(P.recruiter, { title: "Cycle" });
    expect((await J.jobAction(P.recruiter, j.id, "close", "filled")).closed_reason).toBe("filled");
    expect((await J.jobAction(P.recruiter, j.id, "archive")).status).toBe("archived");
    expect((await J.jobAction(P.recruiter, j.id, "reopen")).status).toBe("open");
    const c = await J.cloneJob(P.recruiter, j.id);
    expect(c.status).toBe("draft");
    expect(c.title).toBe("Cycle (copy)");
    expect(c.description_status).toBe("draft");
    expect(c.stages.length).toBe(j.stages.length);
    expect(c.scorecards.length).toBe(j.scorecards.length);
    const tpl = await J.cloneJob(P.recruiter, j.id, {
      asTemplate: true,
      templateName: "Backend template",
    });
    expect(tpl.is_template).toBe(true);
    expect((await J.listJobs(P.recruiter, { templates: true })).map((x) => x.id)).toContain(tpl.id);
    expect((await J.listJobs(P.recruiter)).map((x) => x.id)).not.toContain(tpl.id);
  });

  it("edits stages, SLA and scorecards; refuses to drop a stage that holds candidates", async () => {
    const j = await J.createJob(P.recruiter, { title: "Stages" });
    const stages = j.stages.map((s) => ({
      id: s.id,
      name: s.name,
      kind: s.kind as "applied" | "active" | "offer" | "hired",
      slaHours: s.sla_hours,
      requiresScorecard: s.requires_scorecard,
    }));
    stages.splice(2, 0, {
      id: undefined as never,
      name: "Culture chat",
      kind: "active",
      slaHours: 24,
      requiresScorecard: false,
    });
    const j2 = await J.setStages(P.recruiter, j.id, stages);
    expect(j2.stages.map((s) => s.name)).toContain("Culture chat");
    await expect(J.setStages(P.recruiter, j.id, stages.slice(1))).rejects.toThrow(/first stage/);
    const card = await J.setScorecard(P.recruiter, j.id, j2.stages[1].id, {
      criteria: [{ key: "x", label: "X", weight: 2 }],
    });
    expect(card.scorecards.find((s) => s.stage_id === j2.stages[1].id)?.criteria).toHaveLength(1);
    const v1 = await J.setCriteria(P.recruiter, j.id, { criteria: [{ label: "SQL", weight: 3 }] });
    const v2 = await J.setCriteria(
      P.recruiter,
      j.id,
      {
        criteria: [
          { label: "SQL", weight: 3 },
          { label: "TS", weight: 2 },
        ],
        approve: true,
      },
      { viaSession: true },
    );
    expect(v1.criteria?.version).toBe(1);
    expect(v2.criteria?.version).toBe(2);
  });

  it("hides the salary band from roles without compensation access unless shown", async () => {
    const j = await openJob(P.recruiter, {
      title: "Pay",
      salaryMin: 1000000,
      salaryMax: 2000000,
      salaryVisible: false,
      hiringManagerId: P.manager.userId,
    });
    expect((await J.getJob(P.recruiter, j.id)).salary_max).toBe(2000000);
    expect((await J.getJob(P.viewer, j.id)).salary_max).toBeNull();
    await J.updateJob(P.recruiter, j.id, { salaryVisible: true });
    expect((await J.getJob(P.viewer, j.id)).salary_max).toBe(2000000);
  });

  it("AI job description writer uses the gateway (mock) and stays a draft until a person approves", async () => {
    const j = await J.createJob(P.recruiter, {
      title: "Writer",
      skillsMust: ["sql", "typescript"],
    });
    await expect(J.draftDescription(P.viewer, j.id, { notes: "x" })).rejects.toThrow();
    const d = await J.draftDescription(P.recruiter, j.id, {
      notes: "We need a rockstar who loves events",
    });
    expect(d.mock).toBe(true);
    expect(d.description).toContain("What you will do");
    expect(d.social.linkedin).toBeTruthy();
    expect(d.inclusive_flags.length).toBeGreaterThan(0);
    expect(d.screening_criteria.length).toBeGreaterThan(0);
    const after = await J.getJob(P.recruiter, j.id);
    expect(after.description).toBe(""); // not applied without a human
    expect(after.description_status).toBe("draft");
    expect((await t.db.select().from(aiCalls)).length).toBeGreaterThan(0);
  });
});

describe("patching", () => {
  it("a patch only changes what was sent (defaults never reset other fields)", async () => {
    const j = await J.createJob(P.recruiter, {
      title: "Patch me",
      skillsMust: ["sql"],
      description: "Keep this text",
      locations: ["Pune"],
      headcount: 3,
    });
    const after = await J.updateJob(P.recruiter, j.id, { title: "Patched title" });
    expect(after.title).toBe("Patched title");
    expect(after.skills_must).toEqual(["sql"]);
    expect(after.description).toBe("Keep this text");
    expect(after.locations).toEqual(["Pune"]);
    expect(after.headcount).toBe(3);
  });
});
