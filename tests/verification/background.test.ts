/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import { applicantInOfferStage, makeActors } from "./_kit";
import { setEnabled } from "../../src/server/connectors/instance";
import { backgroundChecks } from "../../src/server/db/schema";
import {
  activeVendor,
  cancelBackgroundCheck,
  listBackgroundChecks,
  orderBackgroundCheck,
  pollBackgroundChecks,
  receiveVendorWebhook,
  refreshBackgroundCheck,
  reviewBackgroundCheck,
} from "../../src/server/verification/background";
import { recordConsent } from "../../src/server/verification/consent";
import {
  SLOW_READS,
  linesFor,
  resetSandboxVendor,
  sandboxVendor,
  scenarioOf,
} from "../../src/server/verification/vendors/sandbox";
import {
  allBackgroundVendors,
  registerBackgroundVendor,
} from "../../src/server/verification/vendors/types";
import { newCandidate } from "../ats/_kit";
import * as A from "../../src/server/ats/applications";
import * as J from "../../src/server/ats/jobs";
import type { Actor } from "../../src/server/ats/ctx";

const t = setupTestDb("verification");
let P: Record<string, Actor>;
let jobId = "";
const sys = { userId: null, label: "test" };

beforeAll(async () => {
  P = (await makeActors(t)) as never;
  jobId = (await applicantInOfferStage(P, "Bgv Role")).job.id;
});

/** An application whose candidate e-mail carries the sandbox scenario tag. */
async function target(tag = "", consent = true) {
  // the scenario tag must sit right before the @
  const email = `dev${Math.random().toString(36).slice(2, 8)}${tag ? "+" + tag : ""}@example.test`;
  const c = await newCandidate(P.recruiter, { fullName: "Dev Check", email });
  const app = await A.addApplication(P.recruiter, { candidateId: c.id, jobId });
  const full = await J.getJob(P.recruiter, jobId);
  await A.moveApplication(
    P.recruiter,
    app.id,
    full.stages.find((s: any) => s.kind === "offer")!.id,
  );
  if (consent) await recordConsent(t.db, t.workspaceId, c.id, "background_check", "portal");
  return { appId: app.id as string, candidateId: c.id as string };
}

describe("the vendor must be switched on in the Connector Control Center", () => {
  it("with nothing switched on, ordering says what to do", async () => {
    const x = await target();
    expect(await activeVendor(t.db, t.workspaceId)).toBeNull();
    await expect(orderBackgroundCheck(P.recruiter, x.appId, {})).rejects.toMatchObject({
      status: 409,
    });
    const l: any = await listBackgroundChecks(P.recruiter, x.appId);
    expect(l.vendor).toBeNull();
  });

  it("switching the sandbox connector on makes it the active vendor; switching it off removes it", async () => {
    await setEnabled(t.db, t.workspaceId, "bgv_sandbox", true, sys);
    expect((await activeVendor(t.db, t.workspaceId))?.id).toBe("sandbox");
    const x = await target();
    const l: any = await listBackgroundChecks(P.recruiter, x.appId);
    expect(l.vendor.sandbox).toBe(true);
    expect(l.vendor.packages.map((p: any) => p.key)).toEqual(["basic", "standard", "full"]);
    await setEnabled(t.db, t.workspaceId, "bgv_sandbox", false, sys);
    expect(await activeVendor(t.db, t.workspaceId)).toBeNull();
    await setEnabled(t.db, t.workspaceId, "bgv_sandbox", true, sys);
  });

  it("the sandbox is refused in production unless allowed", async () => {
    const keep = process.env.NODE_ENV;
    (process.env as any).NODE_ENV = "production";
    try {
      expect(await activeVendor(t.db, t.workspaceId)).toBeNull();
      process.env.BGV_ALLOW_SANDBOX = "on";
      expect((await activeVendor(t.db, t.workspaceId))?.id).toBe("sandbox");
    } finally {
      (process.env as any).NODE_ENV = keep;
      delete process.env.BGV_ALLOW_SANDBOX;
    }
  });

  it("another vendor can be added behind the same interface", async () => {
    registerBackgroundVendor({
      ...sandboxVendor,
      id: "acme",
      label: "Acme Checks",
      sandbox: false,
    });
    expect(allBackgroundVendors().map((v) => v.id)).toContain("acme");
  });
});

describe("ordering and reading", () => {
  it("needs the candidate's agreement: the portal tick, or a person who holds it in writing", async () => {
    const x = await target("", false);
    await expect(orderBackgroundCheck(P.recruiter, x.appId, {})).rejects.toMatchObject({
      status: 409,
    });
    const dry: any = await orderBackgroundCheck(
      P.recruiter,
      x.appId,
      { consent_recorded_by_staff: true },
      { dryRun: true },
    );
    expect(dry.dry_run).toBe(true);
    const o: any = await orderBackgroundCheck(
      P.recruiter,
      x.appId,
      { consent_recorded_by_staff: true },
      { human: true },
    );
    expect(o.status).toBe("in_progress");
  });

  it("one running check per application, and an unknown package is refused", async () => {
    const x = await target();
    await expect(
      orderBackgroundCheck(P.recruiter, x.appId, { package: "platinum" }),
    ).rejects.toMatchObject({ status: 400 });
    await orderBackgroundCheck(P.recruiter, x.appId, { package: "basic" });
    await expect(orderBackgroundCheck(P.recruiter, x.appId, {})).rejects.toMatchObject({
      status: 409,
    });
  });

  it("a clean candidate comes back clear with a line per check", async () => {
    const x = await target();
    const o: any = await orderBackgroundCheck(P.recruiter, x.appId, { package: "standard" });
    const r: any = await refreshBackgroundCheck(P.recruiter, o.id);
    expect(r.status).toBe("complete");
    expect(r.result).toBe("clear");
    expect(r.lines.map((l: any) => l.check)).toEqual([
      "Identity",
      "Address",
      "Education",
      "Employment",
    ]);
  });

  it("review and adverse results are information: they flag a line and never reject anyone", async () => {
    const rev = await target("review");
    const o1: any = await orderBackgroundCheck(P.recruiter, rev.appId, {});
    const r1: any = await refreshBackgroundCheck(P.recruiter, o1.id);
    expect(r1.result).toBe("review");
    expect(r1.lines.find((l: any) => l.status === "review").note).toMatch(/Dates differ/);
    const adv = await target("adverse");
    const o2: any = await orderBackgroundCheck(P.recruiter, adv.appId, {});
    expect(((await refreshBackgroundCheck(P.recruiter, o2.id)) as any).result).toBe("adverse");
    const apps = await J.getJob(P.recruiter, jobId);
    expect(apps).toBeTruthy();
    const { applications } = await import("../../src/server/db/schema");
    expect(
      (await t.db.select().from(applications).where(eq(applications.id, adv.appId)))[0].status,
    ).toBe("active");
  });

  it("a slow check stays in progress until the vendor is ready; the timer reads it", async () => {
    resetSandboxVendor();
    const x = await target("slow");
    const o: any = await orderBackgroundCheck(P.recruiter, x.appId, {});
    for (let i = 0; i < SLOW_READS; i++)
      expect(((await refreshBackgroundCheck(P.recruiter, o.id)) as any).status).toBe("in_progress");
    const poll = await pollBackgroundChecks(t.db, t.workspaceId);
    expect(poll.checked).toBeGreaterThanOrEqual(1);
    const [row] = await t.db.select().from(backgroundChecks).where(eq(backgroundChecks.id, o.id));
    expect(row.status).toBe("complete");
  });

  it("a vendor that cannot take the order leaves a failed record and a plain message", async () => {
    const x = await target("fail");
    await expect(orderBackgroundCheck(P.recruiter, x.appId, {})).rejects.toMatchObject({
      status: 409,
    });
    const l: any = await listBackgroundChecks(P.recruiter, x.appId);
    expect(l.background_checks[0].status).toBe("failed");
    // a failed one does not block a new order
    const again = await target();
    expect(((await orderBackgroundCheck(P.recruiter, again.appId, {})) as any).status).toBe(
      "in_progress",
    );
  });

  it("cancel stops a running check", async () => {
    const x = await target();
    const o: any = await orderBackgroundCheck(P.recruiter, x.appId, {});
    expect(((await cancelBackgroundCheck(P.recruiter, o.id)) as any).status).toBe("cancelled");
    await expect(cancelBackgroundCheck(P.recruiter, o.id)).rejects.toMatchObject({ status: 409 });
  });

  it("scenarios come from the e-mail tag and fixtures are stable", () => {
    expect(scenarioOf("a+review@example.test")).toBe("review");
    expect(scenarioOf("a@example.test")).toBe("clear");
    expect(linesFor("basic", "clear")).toHaveLength(2);
    expect(linesFor("full", "adverse").filter((l) => l.status === "adverse")).toHaveLength(1);
  });
});

describe("a person reads the result", () => {
  it("only a person in the web app records the decision; a vendor answer is never final on its own", async () => {
    const x = await target("review");
    const o: any = await orderBackgroundCheck(P.recruiter, x.appId, {});
    await refreshBackgroundCheck(P.recruiter, o.id);
    await expect(
      reviewBackgroundCheck(P.recruiter, o.id, "cleared", "ok", { human: false }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      reviewBackgroundCheck(P.recruiter, o.id, "cleared", " ", { human: true }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      reviewBackgroundCheck(P.interviewer, o.id, "cleared", "x", { human: true }),
    ).rejects.toMatchObject({ status: 403 });
    const r: any = await reviewBackgroundCheck(
      P.recruiter,
      o.id,
      "cleared",
      "Dates were a typo in the CV",
      { human: true },
    );
    expect(r.reviewed).toBe(true);
  });

  it("a check that is not finished cannot be reviewed", async () => {
    const x = await target("slow");
    const o: any = await orderBackgroundCheck(P.recruiter, x.appId, {});
    await expect(
      reviewBackgroundCheck(P.recruiter, o.id, "cleared", "x", { human: true }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it("Hiring Manager sees the result but not the per check lines; Interviewer sees nothing", async () => {
    const x = await target("review");
    const o: any = await orderBackgroundCheck(P.recruiter, x.appId, {});
    await refreshBackgroundCheck(P.recruiter, o.id);
    const { jobTeam } = await import("../../src/server/db/schema");
    await t.db
      .insert(jobTeam)
      .values({ workspaceId: t.workspaceId, jobId, userId: P.manager.userId!, role: "panel" })
      .onConflictDoNothing();
    const hm: any = await listBackgroundChecks(P.manager, x.appId);
    expect(hm.background_checks[0].result).toBe("review");
    expect(hm.background_checks[0].lines).toEqual([]);
    const rec: any = await listBackgroundChecks(P.recruiter, x.appId);
    expect(rec.background_checks[0].lines.length).toBeGreaterThan(0);
    await expect(listBackgroundChecks(P.interviewer, x.appId)).rejects.toMatchObject({
      status: 403,
    });
    await expect(listBackgroundChecks(P.agency, x.appId)).rejects.toMatchObject({ status: 403 });
  });
});

describe("vendor callbacks", () => {
  it("a vendor that signs its callbacks can update a check; an unsigned call is refused; a redelivery changes nothing", async () => {
    const x = await target();
    const o: any = await orderBackgroundCheck(P.recruiter, x.appId, {});
    const [row] = await t.db.select().from(backgroundChecks).where(eq(backgroundChecks.id, o.id));
    registerBackgroundVendor({
      ...sandboxVendor,
      id: "hooked",
      parseWebhook: (raw, headers) =>
        headers.get("x-sig") === "ok"
          ? {
              vendorRef: JSON.parse(raw).ref,
              status: { status: "complete", result: "clear", eventId: "evt-1", lines: [] },
            }
          : null,
    });
    await t.db
      .update(backgroundChecks)
      .set({ vendor: "hooked" })
      .where(eq(backgroundChecks.id, row.id));
    expect(
      (
        await receiveVendorWebhook(
          t.db,
          t.workspaceId,
          "hooked",
          JSON.stringify({ ref: row.vendorRef }),
          new Headers(),
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await receiveVendorWebhook(
          t.db,
          t.workspaceId,
          "hooked",
          JSON.stringify({ ref: row.vendorRef }),
          new Headers({ "x-sig": "ok" }),
        )
      ).status,
    ).toBe(200);
    const [done] = await t.db
      .select()
      .from(backgroundChecks)
      .where(eq(backgroundChecks.id, row.id));
    expect(done.status).toBe("complete");
    await receiveVendorWebhook(
      t.db,
      t.workspaceId,
      "hooked",
      JSON.stringify({ ref: row.vendorRef }),
      new Headers({ "x-sig": "ok" }),
    );
    expect(
      (await receiveVendorWebhook(t.db, t.workspaceId, "nope", "{}", new Headers())).status,
    ).toBe(404);
    expect(
      (
        await receiveVendorWebhook(
          t.db,
          t.workspaceId,
          "hooked",
          JSON.stringify({ ref: "unknown" }),
          new Headers({ "x-sig": "ok" }),
        )
      ).ignored,
    ).toBe(true);
  });
});
