import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import { auditLog, orgCache, webhookDeliveriesOut } from "../../src/server/db/schema";
import * as R from "../../src/server/ats/requisitions";
import { createSubscription } from "../../src/server/webhooks/outbound";
import { makeActors } from "./_kit";
import type { Actor } from "../../src/server/ats/ctx";

const t = setupTestDb("ats");
let P: Record<string, Actor>;
const form = {
  title: "Senior Designer",
  department: "Design",
  designation: "Designer",
  headcount: 2,
  budgetMin: 1500000,
  budgetMax: 2200000,
  reason: "new_role" as const,
  urgency: "high" as const,
};

beforeAll(async () => {
  P = await makeActors(t);
  await createSubscription(
    t.db,
    t.workspaceId,
    { userId: P.admin.userId, label: "t" },
    { url: "https://hooks.example.com/x", events: ["requisition.created", "requisition.approved"] },
  );
});

describe("requisitions", () => {
  it("raises, submits and walks the default chain manager -> department head -> HR", async () => {
    const r = await R.createRequisition(P.recruiter, form, { submit: true });
    expect(r.status).toBe("pending_approval");
    expect(r.code).toMatch(/^REQ-\d{4}$/);
    expect(r.approvals?.map((a) => a.key)).toEqual(["manager", "department_head", "hr"]);
    await expect(R.decideRequisition(P.recruiter, r.id, "approve")).rejects.toThrow(
      /not allowed|cannot/i,
    ); // recruiters do not approve
    await expect(R.decideRequisition(P.interviewer, r.id, "approve")).rejects.toThrow(); // no capability
    let x = await R.decideRequisition(P.manager, r.id, "approve", "ok");
    expect(x.current_step).toBe(1);
    x = await R.decideRequisition(P.manager2, r.id, "approve");
    expect(x.status).toBe("pending_approval");
    await expect(R.decideRequisition(P.manager, r.id, "approve")).rejects.toThrow(
      /waiting for someone else/,
    ); // HR step
    x = await R.decideRequisition(P.admin, r.id, "approve");
    expect(x.status).toBe("approved");
    const events = await t.db.select().from(webhookDeliveriesOut);
    expect(events.map((e) => e.eventType).sort()).toEqual(
      expect.arrayContaining(["requisition.approved", "requisition.created"]),
    );
    const a = await t.db.select().from(auditLog).where(eq(auditLog.entityId, r.id));
    expect(a.map((x) => x.action)).toEqual(
      expect.arrayContaining([
        "requisition.created",
        "requisition.submitted",
        "requisition.step_approved",
      ]),
    );
  });

  it("cannot approve your own requisition and needs a reason to reject", async () => {
    const r = await R.createRequisition(
      P.manager,
      { ...form, title: "Ops Lead" },
      { submit: true },
    );
    await expect(R.decideRequisition(P.manager, r.id, "approve")).rejects.toThrow(/your own/);
    await expect(R.decideRequisition(P.manager2, r.id, "reject")).rejects.toThrow(/why/);
    const x = await R.decideRequisition(P.manager2, r.id, "reject", "No budget");
    expect(x.status).toBe("rejected");
    const again = await R.submitRequisition(P.manager, r.id); // can fix and resubmit
    expect(again.status).toBe("pending_approval");
  });

  it("named approvers and a configured chain", async () => {
    await expect(
      R.setApprovalChain(P.recruiter, [{ key: "hr", label: "HR", role: "magnet_admin" }]),
    ).rejects.toThrow();
    await R.setApprovalChain(P.admin, [{ key: "hr", label: "HR only", role: "magnet_admin" }]);
    const r = await R.createRequisition(
      P.recruiter,
      { ...form, title: "Intern" },
      { submit: true },
    );
    expect(r.approvals).toHaveLength(1);
    expect((await R.decideRequisition(P.admin, r.id, "approve")).status).toBe("approved");
    await R.setApprovalChain(P.admin, [
      { key: "manager", label: "Manager", role: "hiring_manager", userId: P.manager2.userId! },
    ]);
    const r2 = await R.createRequisition(
      P.recruiter,
      { ...form, title: "Named" },
      { submit: true },
    );
    await expect(R.decideRequisition(P.manager, r2.id, "approve")).rejects.toThrow(
      /someone else|No such/,
    );
    expect((await R.decideRequisition(P.manager2, r2.id, "approve")).status).toBe("approved");
  });

  it("visibility: manager sees own and assigned; interviewer and agency see none; waiting counts", async () => {
    await expect(R.listRequisitions(P.interviewer)).rejects.toThrow();
    await expect(R.listRequisitions(P.agency)).rejects.toThrow();
    const all = await R.listRequisitions(P.recruiter);
    expect(all.length).toBeGreaterThanOrEqual(4);
    const mine = await R.listRequisitions(P.manager, { mine: true });
    expect(mine.every((x) => x.requested_by === P.manager.userId)).toBe(true);
    await R.setApprovalChain(P.admin, [
      { key: "manager", label: "Manager", role: "hiring_manager" },
    ]);
    const w = await R.createRequisition(
      P.recruiter,
      { ...form, title: "Waiting" },
      { submit: true },
    );
    expect(
      (await R.listRequisitions(P.manager2, { waiting_for_me: true })).some((x) => x.id === w.id),
    ).toBe(true);
    expect(await R.approvalsWaitingCount(P.manager2)).toBeGreaterThan(0);
    expect(await R.approvalsWaitingCount(P.recruiter)).toBe(0);
  });

  it("validates budget and reads org lists from the HRIS copy", async () => {
    await expect(
      R.createRequisition(P.recruiter, { ...form, budgetMin: 10, budgetMax: 5 }),
    ).rejects.toThrow(/Budget/);
    await t.db.insert(orgCache).values({
      workspaceId: t.workspaceId,
      kind: "departments",
      data: [{ name: "People" }, { name: "Design" }],
      fetchedAt: new Date(),
    });
    const o = await R.orgOptions(P.recruiter);
    expect(o.departments).toEqual(["Design", "People"]);
  });
});
