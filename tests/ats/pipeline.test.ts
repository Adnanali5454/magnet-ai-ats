import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import * as A from "../../src/server/ats/applications";
import * as AI from "../../src/server/ats/ai-panel";
import * as C from "../../src/server/ats/candidates";
import * as J from "../../src/server/ats/jobs";
import { applications, auditLog, tasks, webhookDeliveriesOut } from "../../src/server/db/schema";
import { createSubscription } from "../../src/server/webhooks/outbound";
import { approvedRubric } from "../helpers/screening-kit";
import { makeActors, newCandidate, openJob, reasonId, stageByName } from "./_kit";
import type { Actor } from "../../src/server/ats/ctx";

const t = setupTestDb("ats");
let P: Record<string, Actor>;
let job: Awaited<ReturnType<typeof openJob>>;
beforeAll(async () => {
  P = await makeActors(t);
  job = await openJob(P.recruiter);
  await createSubscription(
    t.db,
    t.workspaceId,
    { userId: P.admin.userId, label: "t" },
    { url: "https://hooks.example.com/y", events: ["*"] },
  );
});

const ALL_RATINGS = ["skills", "communication", "problem_solving", "team_fit"].map((key) => ({
  key,
  score: 4,
}));

describe("pipeline", () => {
  it("adds a candidate to the first stage and records the timeline", async () => {
    const c = await newCandidate(P.recruiter);
    const app = await A.addApplication(P.recruiter, { candidateId: c.id, jobId: job.id });
    expect(app.stage_name).toBe("Applied");
    await expect(
      A.addApplication(P.recruiter, { candidateId: c.id, jobId: job.id }),
    ).rejects.toThrow(/already in this job/);
    const tl = await A.applicationTimeline(P.recruiter, c.id);
    expect(tl.map((x) => x.type)).toEqual(
      expect.arrayContaining(["candidate_created", "application_created"]),
    );
    const ev = (await t.db.select().from(webhookDeliveriesOut)).map((e) => e.eventType);
    expect(ev).toEqual(expect.arrayContaining(["candidate.created", "application.created"]));
  });

  it("stage rule: a required scorecard blocks moving on; admin can override with a reason", async () => {
    const c = await newCandidate(P.recruiter);
    const app = await A.addApplication(P.recruiter, { candidateId: c.id, jobId: job.id });
    const screen = await stageByName(P.recruiter, job.id, "Screen");
    const tech = await stageByName(P.recruiter, job.id, "Technical round");
    const mgr = await stageByName(P.recruiter, job.id, "Manager round");
    await A.moveApplication(P.recruiter, app.id, screen.id);
    await A.moveApplication(P.recruiter, app.id, tech.id);
    const dry = await A.moveApplication(P.recruiter, app.id, mgr.id, { dryRun: true });
    expect(dry.ok).toBe(false);
    expect(dry.blockers?.[0]).toMatch(/scorecard/);
    await expect(A.moveApplication(P.recruiter, app.id, mgr.id)).rejects.toThrow(/scorecard/);
    await expect(
      A.moveApplication(P.recruiter, app.id, mgr.id, { override: "urgent" }),
    ).rejects.toThrow(/scorecard/); // recruiter cannot override
    await A.assignApplication(P.recruiter, app.id, P.interviewer.userId!);
    await A.submitScorecard(P.interviewer, app.id, {
      ratings: ALL_RATINGS,
      recommendation: "yes",
    });
    expect((await A.moveApplication(P.recruiter, app.id, mgr.id)).to).toBe("Manager round");
    await A.moveApplication(P.recruiter, app.id, tech.id); // moving back is free
    const c2 = await newCandidate(P.recruiter);
    const app2 = await A.addApplication(P.recruiter, { candidateId: c2.id, jobId: job.id });
    await A.moveApplication(P.recruiter, app2.id, tech.id);
    await A.moveApplication(P.admin, app2.id, mgr.id, { override: "CEO asked" });
    const audits = await t.db.select().from(auditLog).where(eq(auditLog.entityId, app2.id));
    expect(audits.map((a) => a.action)).toContain("application.stage_rule_override");
  });

  it("moving to the hired stage marks the application hired (a person clicks it)", async () => {
    const c = await newCandidate(P.recruiter);
    const app = await A.addApplication(P.recruiter, { candidateId: c.id, jobId: job.id });
    const hired = await stageByName(P.recruiter, job.id, "Hired");
    const r = await A.moveApplication(P.recruiter, app.id, hired.id);
    expect(r.status).toBe("hired");
    expect((await t.db.select().from(webhookDeliveriesOut)).map((e) => e.eventType)).toContain(
      "candidate.hired",
    );
  });

  it("reject needs a reason, keeps a template message stub (not sent), and can be reopened", async () => {
    const c = await newCandidate(P.recruiter);
    const app = await A.addApplication(P.recruiter, { candidateId: c.id, jobId: job.id });
    const screen = await stageByName(P.recruiter, job.id, "Screen");
    await A.moveApplication(P.recruiter, app.id, screen.id);
    await expect(
      A.rejectApplication(P.recruiter, app.id, {
        reasonId: "00000000-0000-0000-0000-000000000000",
      }),
    ).rejects.toThrow(/reason/);
    const wr = await reasonId(P.recruiter, "withdraw");
    await expect(A.rejectApplication(P.recruiter, app.id, { reasonId: wr })).rejects.toThrow(
      /reason/,
    ); // wrong kind
    const rid = await reasonId(P.recruiter);
    const dry = await A.rejectApplication(
      P.recruiter,
      app.id,
      { reasonId: rid, template: "polite_no" },
      true,
    );
    expect(dry).toMatchObject({ dry_run: true });
    expect(
      (await t.db.select().from(applications).where(eq(applications.id, app.id)))[0].status,
    ).toBe("active");
    const r = (await A.rejectApplication(P.recruiter, app.id, {
      reasonId: rid,
      template: "polite_no",
      note: "n",
    })) as { message_stub: { sent: boolean; body: string } };
    expect(r.message_stub.sent).toBe(false);
    expect(r.message_stub.body).toContain("Backend Engineer");
    await expect(A.moveApplication(P.recruiter, app.id, screen.id)).rejects.toThrow(/reopen/);
    const re = await A.reopenApplication(P.recruiter, app.id);
    expect(re.stage_name).toBe("Screen");
    const wd = await A.withdrawApplication(P.recruiter, app.id, { reasonId: wr });
    expect(wd.status).toBe("withdrawn");
  });

  it("bulk move and bulk reject report each result; dry run changes nothing", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 4; i++)
      ids.push(
        (
          await A.addApplication(P.recruiter, {
            candidateId: (await newCandidate(P.recruiter)).id,
            jobId: job.id,
          })
        ).id,
      );
    const screen = await stageByName(P.recruiter, job.id, "Screen");
    const dry = await A.bulkMove(P.recruiter, ids, screen.id, { dryRun: true });
    expect(dry.moved).toBe(4);
    const q = await A.queryApplications(P.recruiter, { jobId: job.id, stageId: screen.id });
    expect(q.data.filter((x) => ids.includes(x.id))).toHaveLength(0);
    expect((await A.bulkMove(P.recruiter, ids, screen.id)).moved).toBe(4);
    const rej = await A.bulkReject(P.recruiter, [...ids, "00000000-0000-0000-0000-000000000000"], {
      reasonId: await reasonId(P.recruiter),
    });
    expect(rej.rejected).toBe(4);
    expect(rej.failed).toBe(1);
  });

  it("board payload groups cards by stage with SLA state and tags", async () => {
    const b = await A.pipelineForJob(P.recruiter, job.id);
    expect(b.stages[0].name).toBe("Applied");
    expect(b.cards.length).toBe(b.stages.reduce((s, x) => s + x.count, 0));
    expect(b.cards[0]).toHaveProperty("sla_state");
    expect(b.truncated).toBe(false);
  });

  it("SLA nudges become one task per application and stage, never duplicated", async () => {
    const j = await openJob(P.recruiter, { title: "SLA job" });
    const c = await newCandidate(P.recruiter);
    const app = await A.addApplication(P.recruiter, { candidateId: c.id, jobId: j.id });
    await t.db
      .update(applications)
      .set({ slaDueAt: new Date(Date.now() - 3600_000) })
      .where(eq(applications.id, app.id));
    expect(await A.createSlaNudges(t.db, t.workspaceId)).toBeGreaterThanOrEqual(1);
    expect(await A.createSlaNudges(t.db, t.workspaceId)).toBe(0);
    const rows = await t.db.select().from(tasks).where(eq(tasks.applicationId, app.id));
    expect(rows).toHaveLength(1);
    expect(rows[0].kind).toBe("sla_nudge");
    const cards = (await A.pipelineForJob(P.recruiter, j.id)).cards;
    expect(cards.find((x) => x.id === app.id)?.sla_state).toBe("overdue");
  });

  it("viewer and interviewer cannot move or reject", async () => {
    const c = await newCandidate(P.recruiter);
    const app = await A.addApplication(P.recruiter, { candidateId: c.id, jobId: job.id });
    const screen = await stageByName(P.recruiter, job.id, "Screen");
    for (const who of [P.viewer, P.interviewer, P.coordinator, P.agency])
      await expect(A.moveApplication(who, app.id, screen.id)).rejects.toThrow();
    await expect(
      A.rejectApplication(P.viewer, app.id, { reasonId: await reasonId(P.recruiter) }),
    ).rejects.toThrow();
  });

  it("AI panel: match score with evidence, model version and time; suggestion; never moves anyone", async () => {
    const c = await newCandidate(P.recruiter, {
      skills: ["typescript", "sql"],
      headline: "Backend engineer, typescript and sql",
    });
    const app = await A.addApplication(P.recruiter, { candidateId: c.id, jobId: job.id });
    expect((await AI.aiPanel(P.recruiter, app.id)).match).toBeNull();
    await expect(AI.runMatch(P.viewer, app.id)).rejects.toThrow();
    // no approved rubric: refused with a clear message, nothing scored
    await expect(AI.runMatch(P.recruiter, app.id)).rejects.toThrow(/no approved scoring rubric/);
    expect((await AI.aiPanel(P.recruiter, app.id)).match).toBeNull();
    await approvedRubric(P.recruiter, job.id);
    const p = await AI.runMatch(P.recruiter, app.id);
    expect(p.match?.score).toBeGreaterThan(0);
    expect(p.match?.model).toBe("mock");
    expect(p.match?.prompt_version).toMatch(/score_match/);
    expect(p.match?.criteria.length).toBeGreaterThan(0);
    expect(p.match?.criteria.some((c) => c.evidence.length > 0)).toBe(true);
    expect(p.fit.status).toBe("early_signal");
    expect(p.next_action.action).toBeTruthy();
    const after = await t.db.select().from(applications).where(eq(applications.id, app.id));
    expect(Number(after[0].matchScore)).toBe(p.match?.score);
    expect(after[0].status).toBe("active");
    await expect(AI.aiPanel(P.interviewer, app.id)).rejects.toThrow();
  });

  it("search finds candidates by name, skill and city using full text", async () => {
    await newCandidate(P.recruiter, {
      fullName: "Zorya Quillfeather",
      city: "Pune",
      skills: ["figma"],
    });
    const r = await C.listCandidates(P.recruiter, { q: "quillfeather", limit: 10 });
    expect(r.data).toHaveLength(1);
    expect((await C.listCandidates(P.recruiter, { q: "Quill", limit: 10 })).data).toHaveLength(1);
    expect(
      (await C.listCandidates(P.recruiter, { city: "pune", skill: "figma", limit: 10 })).data.map(
        (x) => x.full_name,
      ),
    ).toContain("Zorya Quillfeather");
    void J;
  });
});
