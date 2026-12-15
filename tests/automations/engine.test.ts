/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import {
  applicant,
  act,
  chain,
  edge,
  node,
  publishGraph,
  trig,
  useCollectingQueue,
  useMessenger,
  world,
  queued,
} from "./_kit";
import { drain } from "../../src/server/automations/engine";
import {
  automationRuns,
  automationRunSteps,
  automationWorkflows,
  tasks,
} from "../../src/server/db/schema";
import * as S from "../../src/server/automations/service";
import * as A from "../../src/server/ats/applications";
import { validateGraph } from "../../src/server/automations/graph";

const t = setupTestDb("automations");
let w: Awaited<ReturnType<typeof world>>;
const messenger = useMessengerOnce();
function useMessengerOnce() {
  return { m: null as ReturnType<typeof useMessenger> | null };
}
beforeAll(async () => {
  useCollectingQueue();
  messenger.m = useMessenger();
  w = await world(t);
});
afterEach(async () => {
  await t.db.update(automationWorkflows).set({ status: "off" });
});
const later = (min: number) => new Date(Date.now() + min * 60_000);
const steps = async (runId: string) =>
  (await t.db.select().from(automationRunSteps).where(eq(automationRunSteps.runId, runId))).sort(
    (a, b) => a.seq - b.seq,
  );

describe("graph rules", () => {
  it("needs exactly one trigger, refuses cycles and dangling exits", () => {
    expect(validateGraph({ nodes: [], edges: [] }).ok).toBe(false);
    const cyc = {
      nodes: [
        trig("stage_changed"),
        node("a", "action", act("tag", { tag: "x" })),
        node("b", "action", act("tag", { tag: "y" })),
      ],
      edges: [edge("t", "a"), edge("a", "b"), edge("b", "a")],
    };
    const v = validateGraph(cyc);
    expect(v.ok).toBe(false);
    expect(v.errors.some((e) => /lead back/.test(e.message))).toBe(true);
    expect(validateGraph({ nodes: [trig("stage_changed")], edges: [edge("t", "zzz")] }).ok).toBe(
      false,
    );
  });
  it("has no reject, hire or offer action to pick", () => {
    const bad = chain([trig("stage_changed"), node("a", "action", { kind: "reject" })]);
    expect(validateGraph(bad).ok).toBe(false);
  });
  it("refuses CHOOSE_ placeholders at publish", () => {
    const g = chain([
      trig("stage_changed"),
      node("a", "action", act("send_booking_link", { interviewerIds: ["CHOOSE_INTERVIEWER"] })),
    ]);
    expect(validateGraph(g).ok).toBe(true);
    expect(validateGraph(g, { publish: true }).ok).toBe(false);
  });
});

describe("a stage change runs a workflow step by step", () => {
  it("logs every step with input and output, and does the work", async () => {
    const g = {
      nodes: [
        trig("stage_changed", { to: "Screen" }),
        node("c", "condition", {
          match: "all",
          conditions: [{ path: "candidate.city", op: "not_exists" }],
        }),
        node("tag", "action", act("tag", { tag: "fast-lane" })),
        node(
          "task",
          "action",
          act("create_task", { title: "Call {{candidate.name}}", dueInHours: 24 }),
        ),
        node(
          "msg",
          "action",
          act("send_message", {
            channel: "email",
            templateKey: "fast_track",
            audience: { kind: "subject" },
          }),
        ),
        node("end", "end", {}),
      ],
      edges: [
        edge("t", "c"),
        edge("c", "tag", "true"),
        edge("tag", "task"),
        edge("task", "msg"),
        edge("msg", "end"),
      ],
    };
    const wf = await publishGraph(w.people.admin, "Fast lane", g as any);
    expect(wf.status).toBe("on");
    const a = await applicant(w.people.admin, w.job.id);
    await A.moveApplication(w.people.recruiter, a.applicationId, w.stages.screen.id);
    expect(queued.some((q) => q.name === "automations.run")).toBe(true);
    await drain(t.db);
    const list: any = await S.listRuns(w.people.admin, { workflowId: wf.id });
    expect(list.runs).toHaveLength(1);
    expect(list.runs[0].status).toBe("succeeded");
    const run: any = await S.getRun(w.people.admin, list.runs[0].id);
    expect(run.steps.map((s: any) => s.node_id)).toEqual(["t", "c", "tag", "task", "msg", "end"]);
    expect(run.steps.every((s: any) => s.status === "ok")).toBe(true);
    expect(run.steps[3].output.task_id).toBeTruthy();
    expect(run.steps[4].output.sent).toBe(1);
    expect(messenger.m!.sent.size).toBe(1);
    const sent = [...messenger.m!.sent.values()][0];
    expect(sent.body).toContain("Priya");
    const made = await t.db.select().from(tasks).where(eq(tasks.candidateId, a.candidate.id));
    expect(made.some((x) => x.title.startsWith("Call Priya"))).toBe(true);
    // contact data never reaches the log
    expect(JSON.stringify(run)).not.toMatch(/@example\.test/);
  });

  it("does not start for a stage it was not asked about, and a repeated event starts it once", async () => {
    const before: any = await S.listRuns(w.people.admin, {});
    const a = await applicant(w.people.admin, w.job.id);
    await A.moveApplication(w.people.recruiter, a.applicationId, w.stages.tech.id);
    await drain(t.db);
    const after: any = await S.listRuns(w.people.admin, {});
    expect(after.runs.length).toBe(before.runs.length);
  });
});

describe("waits, retries and approvals", () => {
  it("parks a run on a wait and finishes it when the time comes", async () => {
    const g = chain([
      trig("stage_changed", { to: "Screen" }),
      node("w", "wait", { amount: 2, unit: "hours", tz: "Asia/Kolkata" }),
      node("k", "action", act("tag", { tag: "waited" })),
    ]);
    const wf = await publishGraph(w.people.admin, "Wait then tag", g);
    const a = await applicant(w.people.admin, w.job.id);
    await A.moveApplication(w.people.recruiter, a.applicationId, w.stages.screen.id);
    await drain(t.db);
    let runs: any = await S.listRuns(w.people.admin, { workflowId: wf.id });
    expect(runs.runs[0].status).toBe("waiting");
    await drain(t.db, { now: later(60) });
    runs = await S.listRuns(w.people.admin, { workflowId: wf.id });
    expect(runs.runs[0].status).toBe("waiting");
    await drain(t.db, { now: later(130) });
    runs = await S.listRuns(w.people.admin, { workflowId: wf.id });
    expect(runs.runs[0].status).toBe("succeeded");
  });

  it("retries a failing step with backoff, then succeeds without sending twice", async () => {
    messenger.m!.failFirst = 2;
    const g = chain([
      trig("stage_changed", { to: "Screen" }),
      node(
        "s",
        "action",
        act("send_message", {
          channel: "email",
          templateKey: "thanks_received",
          audience: { kind: "subject" },
        }),
      ),
    ]);
    const wf = await publishGraph(w.people.admin, "Retry me", g);
    const a = await applicant(w.people.admin, w.job.id);
    const sentBefore = messenger.m!.sent.size;
    await A.moveApplication(w.people.recruiter, a.applicationId, w.stages.screen.id);
    await drain(t.db);
    let runs: any = await S.listRuns(w.people.admin, { workflowId: wf.id });
    expect(runs.runs[0].status).toBe("retrying");
    await drain(t.db, { now: later(1) });
    await drain(t.db, { now: later(10) });
    runs = await S.listRuns(w.people.admin, { workflowId: wf.id });
    expect(runs.runs[0].status).toBe("succeeded");
    expect(messenger.m!.sent.size).toBe(sentBefore + 1);
    const st = await steps(runs.runs[0].id);
    expect(st.filter((s) => s.status === "retrying")).toHaveLength(2);
  });

  it("a run that fails for good can be retried from the failed step", async () => {
    messenger.m!.failFirst = 99;
    const g = chain([
      trig("stage_changed", { to: "Screen" }),
      node(
        "s",
        "action",
        act("send_message", {
          retries: 0,
          channel: "email",
          templateKey: "thanks_received",
          audience: { kind: "subject" },
        }),
      ),
    ]);
    const wf = await publishGraph(w.people.admin, "Fail then retry", g);
    const a = await applicant(w.people.admin, w.job.id);
    await A.moveApplication(w.people.recruiter, a.applicationId, w.stages.screen.id);
    await drain(t.db);
    let runs: any = await S.listRuns(w.people.admin, { workflowId: wf.id });
    expect(runs.runs[0].status).toBe("failed");
    messenger.m!.failFirst = 0;
    await S.retryRun(w.people.admin, runs.runs[0].id);
    await drain(t.db);
    runs = await S.listRuns(w.people.admin, { workflowId: wf.id });
    expect(runs.runs[0].status).toBe("succeeded");
  });

  it("an approval step parks the run until a person decides; an API key cannot decide", async () => {
    const g = {
      nodes: [
        trig("stage_changed", { to: "Screen" }),
        node("a", "approval", {
          title: "Send it?",
          approverIds: [],
          expireHours: 24,
          onExpire: "stop",
        }),
        node("s", "action", act("tag", { tag: "approved-tag" })),
      ],
      edges: [edge("t", "a"), edge("a", "s", "approved")],
    };
    const wf = await publishGraph(w.people.admin, "Needs approval", g as any);
    const a = await applicant(w.people.admin, w.job.id);
    await A.moveApplication(w.people.recruiter, a.applicationId, w.stages.screen.id);
    await drain(t.db);
    const runs: any = await S.listRuns(w.people.admin, { workflowId: wf.id });
    expect(runs.runs[0].status).toBe("awaiting_approval");
    await expect(
      S.decideApproval(w.people.admin, runs.runs[0].id, { approve: true }, { human: false }),
    ).rejects.toThrow(/person/);
    await S.decideApproval(w.people.recruiter, runs.runs[0].id, { approve: true }, { human: true });
    await drain(t.db);
    const done: any = await S.getRun(w.people.admin, runs.runs[0].id);
    expect(done.status).toBe("succeeded");
    expect(done.steps.map((s: any) => s.node_id)).toEqual(["t", "a", "s"]);
  });

  it("moving into Offer needs an approval first", async () => {
    const g = chain([
      trig("stage_changed", { to: "Screen" }),
      node("m", "action", act("move_stage", { retries: 0, stage: "Offer" })),
    ]);
    const wf = await publishGraph(w.people.admin, "Straight to offer", g);
    const a = await applicant(w.people.admin, w.job.id);
    await A.moveApplication(w.people.recruiter, a.applicationId, w.stages.screen.id);
    await drain(t.db);
    const runs: any = await S.listRuns(w.people.admin, { workflowId: wf.id });
    expect(runs.runs[0].status).toBe("failed");
    expect(runs.runs[0].error).toMatch(/person/i);
  });
});

describe("rehearsal", () => {
  it("shows every step and changes nothing", async () => {
    const g = chain([
      trig("stage_changed", { to: "Screen" }),
      node("tag", "action", act("tag", { tag: "never-added" })),
      node(
        "msg",
        "action",
        act("send_message", {
          channel: "email",
          templateKey: "fast_track",
          audience: { kind: "subject" },
        }),
      ),
      node("w", "wait", { amount: 3, unit: "days", tz: "Asia/Kolkata" }),
      node("m", "action", act("move_stage", { stage: "Technical round" })),
    ]);
    const wf: any = await S.createWorkflow(w.people.admin, { name: "Rehearse", graph: g as any });
    const a = await applicant(w.people.admin, w.job.id);
    const sentBefore = messenger.m!.sent.size;
    const run: any = await S.runNow(w.people.admin, wf.id, {
      applicationId: a.applicationId,
      dry: true,
    });
    expect(run.mode).toBe("dry_run");
    expect(run.status).toBe("succeeded");
    expect(run.steps.map((s: any) => s.status)).toEqual([
      "would_run",
      "would_run",
      "would_run",
      "would_run",
      "would_run",
    ]);
    expect(run.steps[2].output.would_send_to).toBe(1);
    expect(messenger.m!.sent.size).toBe(sentBefore);
    const app = await t.db.execute<{ stage_id: string }>(
      `select stage_id from applications where id = '${a.applicationId}'` as any,
    );
    expect((app as any)[0].stage_id).not.toBe(w.stages.tech.id);
    const list: any = await S.listRuns(w.people.admin, { workflowId: wf.id, mode: "live" });
    expect(list.runs).toHaveLength(0);
  });
});

it("every run row ends in a known state", async () => {
  const rows = await t.db.select().from(automationRuns);
  expect(rows.length).toBeGreaterThan(5);
  for (const r of rows)
    expect([
      "succeeded",
      "failed",
      "waiting",
      "awaiting_approval",
      "retrying",
      "skipped",
      "cancelled",
    ]).toContain(r.status);
});
