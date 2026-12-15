/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import {
  COMP,
  NEW_OFFER,
  applicantInOfferStage,
  approvedOffer,
  futureDate,
  makeActors,
  moreApplicants,
  standIn,
} from "./_kit";
import * as O from "../../src/server/offers/service";
import { getOfferSettings, saveOfferSettings } from "../../src/server/offers/settings";
import { applications, jobTeam, offerApprovals, offers } from "../../src/server/db/schema";
import { listTemplates, createTemplate } from "../../src/server/offers/templates";
import { setBlindMode } from "../../src/server/screening/blind";
import * as A from "../../src/server/ats/applications";
import * as J from "../../src/server/ats/jobs";
import type { Actor } from "../../src/server/ats/ctx";

const t = setupTestDb("offers");
let P: Record<string, Actor>;
let world: Awaited<ReturnType<typeof standIn>>;
let jobId = "";

beforeAll(async () => {
  P = (await makeActors(t)) as never;
  world = await standIn(t);
  const first = await applicantInOfferStage(P, "Service Test Role");
  jobId = first.job.id;
  // the hiring manager sits on this job
  await t.db
    .insert(jobTeam)
    .values({ workspaceId: t.workspaceId, jobId, userId: P.manager.userId!, role: "panel" });
});
afterAll(async () => world.close());

const fresh = async () => (await moreApplicants(P, jobId)).app.id as string;

describe("building an offer", () => {
  it("creates a draft with a code, an encrypted pay column and a letter", async () => {
    const d: any = await O.createOffer(P.recruiter, NEW_OFFER(await fresh()) as never);
    expect(d.status).toBe("draft");
    expect(d.code).toMatch(/^OFR-\d{4}$/);
    expect(d.compensation.annual_ctc).toBe(1200000);
    expect(d.letter).toContain("Dear");
    expect(d.letter).toContain("Mumbai");
    const [row] = await t.db.select().from(offers).where(eq(offers.id, d.id));
    expect(row.compEnc).toMatch(/^enc:/);
    expect(row.compEnc).not.toContain("1200000");
    expect(row.letterEnc).toMatch(/^enc:/);
  });

  it("rejects pay lines that do not add up to the CTC", async () => {
    await expect(
      O.createOffer(
        P.recruiter,
        NEW_OFFER(await fresh(), { compensation: { ...COMP, annual_ctc: 999999 } }) as never,
      ),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("dry run saves nothing and reports missing letter fields", async () => {
    const id = await fresh();
    const r: any = await O.createOffer(
      P.recruiter,
      NEW_OFFER(id, { location: undefined, joining_date: undefined }) as never,
      { dryRun: true },
    );
    expect(r.dry_run).toBe(true);
    expect(r.missing_letter_fields).toContain("joining_date");
    const rows = await t.db.select().from(offers).where(eq(offers.applicationId, id));
    expect(rows).toHaveLength(0);
  });

  it("allows only one open offer per application", async () => {
    const id = await fresh();
    await O.createOffer(P.recruiter, NEW_OFFER(id) as never);
    await expect(O.createOffer(P.recruiter, NEW_OFFER(id) as never)).rejects.toMatchObject({
      status: 409,
    });
  });

  it("refuses closed applications and blinded ones", async () => {
    const x = await moreApplicants(P, jobId);
    await A.rejectApplication(P.recruiter, x.app.id, {
      reasonId: (await A.listReasons(P.recruiter, "reject"))[0].id,
    } as never);
    await expect(O.createOffer(P.recruiter, NEW_OFFER(x.app.id) as never)).rejects.toMatchObject({
      status: 409,
    });
    const blindJob = await applicantInOfferStage(P, "Blind Role");
    await setBlindMode(P.admin, blindJob.job.id, true);
    await expect(
      O.createOffer(P.recruiter, NEW_OFFER(blindJob.app.id) as never),
    ).rejects.toMatchObject({ status: 409 });
  });

  it("only Magnet Admin and Recruiter make offers", async () => {
    const id = await fresh();
    for (const who of ["manager", "interviewer", "coordinator", "agency", "viewer"])
      await expect(O.createOffer(P[who], NEW_OFFER(id) as never)).rejects.toMatchObject({
        status: 403,
      });
  });

  it("editing a draft rewrites the letter; an approved offer cannot be edited", async () => {
    const id = await fresh();
    const d: any = await O.createOffer(P.recruiter, NEW_OFFER(id) as never);
    const e: any = await O.updateOffer(P.recruiter, d.id, { location: "Pune" });
    expect(e.letter).toContain("Pune");
    await O.submitOffer(P.recruiter, d.id);
    await expect(O.updateOffer(P.recruiter, d.id, { location: "Delhi" })).rejects.toMatchObject({
      status: 409,
    });
  });

  it("ships with a default template that points at the HRIS Offer letter", async () => {
    const list = await listTemplates(P.recruiter);
    expect(list.find((x: any) => x.is_default)?.hris_template).toBe("Offer letter");
    await expect(createTemplate(P.recruiter, { name: "Mine" })).rejects.toMatchObject({
      status: 403,
    });
    const c: any = await createTemplate(P.admin, {
      name: "Intern letter",
      body: "Hi {{candidate_name}}, welcome to {{company}}.",
    });
    expect(c.name).toBe("Intern letter");
    const d: any = await O.createOffer(
      P.recruiter,
      NEW_OFFER(await fresh(), { template_id: c.id }) as never,
    );
    expect(d.letter).toMatch(/^Hi Extra Person \d+, welcome to the company\./);
  });
});

describe("approval: HR approves every offer", () => {
  it("submit creates the HR step and moves to pending", async () => {
    const d: any = await O.createOffer(P.recruiter, NEW_OFFER(await fresh()) as never);
    const s: any = await O.submitOffer(P.recruiter, d.id);
    expect(s.status).toBe("pending_approval");
    expect(s.approvals).toHaveLength(1);
    expect(s.approvals[0]).toMatchObject({ role: "magnet_admin", status: "pending" });
  });

  it("submit reports what is missing and refuses a past joining date", async () => {
    const d: any = await O.createOffer(
      P.recruiter,
      NEW_OFFER(await fresh(), { joining_date: null }) as never,
    );
    const r: any = await O.submitOffer(P.recruiter, d.id, { dryRun: true });
    expect(r.ok).toBe(false);
    expect(r.problems).toContain("Set the joining date");
    await O.updateOffer(P.recruiter, d.id, { joining_date: "2020-01-01" });
    await expect(O.submitOffer(P.recruiter, d.id)).rejects.toMatchObject({ status: 400 });
  });

  it("the person who asked cannot approve, and only the HR role can", async () => {
    const d: any = await O.createOffer(P.admin, NEW_OFFER(await fresh()) as never);
    await O.submitOffer(P.admin, d.id);
    await expect(
      O.decideOffer(P.admin, d.id, "approve", "", { human: true, via: "web" }),
    ).rejects.toMatchObject({ status: 403 });
    const e: any = await O.createOffer(P.recruiter, NEW_OFFER(await fresh()) as never);
    await O.submitOffer(P.recruiter, e.id);
    await expect(
      O.decideOffer(P.manager, e.id, "approve", "", { human: true, via: "web" }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      O.decideOffer(P.recruiter, e.id, "approve", "", { human: true, via: "web" }),
    ).rejects.toMatchObject({ status: 403 });
    const ok: any = await O.decideOffer(P.admin, e.id, "approve", "fine", {
      human: true,
      via: "web",
    });
    expect(ok.status).toBe("approved");
  });

  it("an agent or API key cannot approve (needs a person in the web app)", async () => {
    const d: any = await O.createOffer(P.recruiter, NEW_OFFER(await fresh()) as never);
    await O.submitOffer(P.recruiter, d.id);
    await expect(
      O.decideOffer(P.admin, d.id, "approve", "", { human: false, via: "web" }),
    ).rejects.toMatchObject({ status: 403 });
  });

  it("sending back needs a reason, then an edit starts a new version that can be approved", async () => {
    const d: any = await O.createOffer(P.recruiter, NEW_OFFER(await fresh()) as never);
    await O.submitOffer(P.recruiter, d.id);
    await expect(
      O.decideOffer(P.admin, d.id, "reject", " ", { human: true, via: "web" }),
    ).rejects.toMatchObject({ status: 400 });
    const r: any = await O.decideOffer(P.admin, d.id, "reject", "CTC too high", {
      human: true,
      via: "web",
    });
    expect(r.status).toBe("rejected");
    const e: any = await O.updateOffer(P.recruiter, d.id, {
      compensation: {
        ...COMP,
        annual_ctc: 1100000,
        components: [{ name: "Basic", kind: "earning", annual: 1100000 }],
      },
    });
    expect(e.status).toBe("draft");
    expect([e].map((x) => x.compensation.annual_ctc)).toEqual([1100000]);
    const [row] = await t.db.select().from(offers).where(eq(offers.id, d.id));
    expect(row.version).toBe(2);
    await O.submitOffer(P.recruiter, d.id);
    const ok: any = await O.decideOffer(P.admin, d.id, "approve", "", { human: true, via: "web" });
    expect(ok.status).toBe("approved");
  });

  it("a second decision on the same step loses cleanly", async () => {
    const d: any = await O.createOffer(P.recruiter, NEW_OFFER(await fresh()) as never);
    await O.submitOffer(P.recruiter, d.id);
    await O.decideOffer(P.admin, d.id, "approve", "", { human: true, via: "web" });
    await expect(
      O.decideOffer(P.admin, d.id, "approve", "", { human: true, via: "web" }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it("a longer chain asks each step in order", async () => {
    await saveOfferSettings(P.admin, {
      chain: [
        { key: "manager", label: "Hiring manager", role: "hiring_manager" },
        { key: "hr", label: "HR approval", role: "magnet_admin" },
      ],
    });
    try {
      const d: any = await O.createOffer(P.recruiter, NEW_OFFER(await fresh()) as never);
      const s: any = await O.submitOffer(P.recruiter, d.id);
      expect(s.approvals.map((a: any) => a.key)).toEqual(["manager", "hr"]);
      await expect(
        O.decideOffer(P.recruiter, d.id, "approve", "", { human: true, via: "web" }),
      ).rejects.toMatchObject({ status: 403 });
      const mid: any = await O.decideOffer(P.manager, d.id, "approve", "", {
        human: true,
        via: "web",
      });
      expect(mid.status).toBe("pending_approval");
      expect(mid.current_step).toBe(1);
      await expect(
        O.decideOffer(P.manager, d.id, "approve", "", { human: true, via: "web" }),
      ).rejects.toMatchObject({ status: 403 });
      const done: any = await O.decideOffer(P.admin, d.id, "approve", "", {
        human: true,
        via: "web",
      });
      expect(done.status).toBe("approved");
    } finally {
      await saveOfferSettings(P.admin, {
        chain: [{ key: "hr", label: "HR approval", role: "magnet_admin" }],
      });
    }
  });

  it("settings keep HR in the chain and only Magnet Admin changes them", async () => {
    await expect(
      saveOfferSettings(P.admin, {
        chain: [{ key: "m", label: "Manager", role: "hiring_manager" }],
      }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(saveOfferSettings(P.recruiter, { expiry_days: 3 })).rejects.toMatchObject({
      status: 403,
    });
    const s = await getOfferSettings(t.db, t.workspaceId);
    expect(s.auto_hire_on_signed).toBe(false);
    expect(s.chain[0].role).toBe("magnet_admin");
  });
});

describe("sending", () => {
  it("only an approved offer is sent, by a person, and only once", async () => {
    const x = await fresh();
    const d: any = await O.createOffer(P.recruiter, NEW_OFFER(x) as never);
    await expect(O.sendOffer(P.recruiter, d.id, { human: true })).rejects.toMatchObject({
      status: 409,
    });
    await O.submitOffer(P.recruiter, d.id);
    await O.decideOffer(P.admin, d.id, "approve", "", { human: true, via: "web" });
    await expect(O.sendOffer(P.recruiter, d.id, { human: false })).rejects.toMatchObject({
      status: 403,
    });
    await expect(O.sendOffer(P.coordinator, d.id, { human: true })).rejects.toMatchObject({
      status: 403,
    });
    const dry: any = await O.sendOffer(P.recruiter, d.id, { human: true, dryRun: true });
    expect(dry.ok).toBe(true);
    const sent: any = await O.sendOffer(P.recruiter, d.id, { human: true });
    expect(sent.status).toBe("sent");
    expect(sent.hris.offer).toMatch(/^HR-OFFER/);
    await expect(O.sendOffer(P.recruiter, d.id, { human: true })).rejects.toMatchObject({
      status: 409,
    });
  });

  it("when HRIS is down the offer stays approved and a retry works", async () => {
    const a = await approvedOffer(P, await fresh());
    world.fb.mode = "down";
    await expect(O.sendOffer(P.recruiter, a.id, { human: true })).rejects.toMatchObject({
      status: 502,
      code: "hris_unavailable",
    });
    const [mid] = await t.db.select().from(offers).where(eq(offers.id, a.id));
    expect(mid.status).toBe("approved");
    world.fb.mode = "ok";
    const sent: any = await O.sendOffer(P.recruiter, a.id, { human: true });
    expect(sent.status).toBe("sent");
  });

  it("a validity date in the past blocks sending", async () => {
    const a = await approvedOffer(P, await fresh());
    await t.db
      .update(offers)
      .set({ validUntil: new Date(Date.now() - 1000) })
      .where(eq(offers.id, a.id));
    await expect(O.sendOffer(P.recruiter, a.id, { human: true })).rejects.toMatchObject({
      status: 409,
    });
  });

  it("tells the candidate in the portal without any pay in the message", async () => {
    const a = await approvedOffer(P, await fresh());
    await O.sendOffer(P.recruiter, a.id, { human: true });
    const rows = await t.db.execute<{ body: string }>(
      (await import("drizzle-orm"))
        .sql`select body from portal_messages where application_id = ${a.application_id}`,
    );
    const bodies = [...rows].map((r) => r.body).join(" ");
    expect(bodies).toContain("offer letter is ready");
    expect(bodies).not.toMatch(/1200000|12,00,000/);
  });
});

describe("withdrawing and expiring", () => {
  it("withdraw cancels the signature request in HRIS and needs a reason", async () => {
    const a = await approvedOffer(P, await fresh());
    await O.sendOffer(P.recruiter, a.id, { human: true });
    await expect(O.withdrawOffer(P.recruiter, a.id, " ")).rejects.toMatchObject({ status: 400 });
    const w: any = await O.withdrawOffer(P.recruiter, a.id, "Role on hold");
    expect(w.status).toBe("withdrawn");
    expect(world.fb.state.offers.get(a.id)?.status).toBe("voided");
    // the application can have a new offer afterwards
    const again: any = await O.createOffer(P.recruiter, NEW_OFFER(a.application_id) as never);
    expect(again.status).toBe("draft");
  });

  it("a signed offer cannot be withdrawn", async () => {
    const a = await approvedOffer(P, await fresh());
    await O.sendOffer(P.recruiter, a.id, { human: true });
    await world.fb.signOffer(a.id, "signed");
    await expect(O.withdrawOffer(P.recruiter, a.id, "oops")).rejects.toMatchObject({ status: 409 });
  });

  it("an offer past its validity date is closed by the timer and voided in HRIS", async () => {
    const { reconcileOffers } = await import("../../src/server/offers/webhook");
    const a = await approvedOffer(P, await fresh());
    await O.sendOffer(P.recruiter, a.id, { human: true });
    await t.db
      .update(offers)
      .set({ validUntil: new Date(Date.now() - 60_000) })
      .where(eq(offers.id, a.id));
    const r = await reconcileOffers(t.db, t.workspaceId);
    expect(r.expired).toBeGreaterThanOrEqual(1);
    const [row] = await t.db.select().from(offers).where(eq(offers.id, a.id));
    expect(row.status).toBe("expired");
    expect(world.fb.state.offers.get(a.id)?.status).toBe("voided");
  });

  it("the application never moves to Hired by itself", async () => {
    const x = await moreApplicants(P, jobId);
    const a = await approvedOffer(P, x.app.id);
    await O.sendOffer(P.recruiter, a.id, { human: true });
    await world.fb.signOffer(a.id, "signed");
    const [ap] = await t.db.select().from(applications).where(eq(applications.id, x.app.id));
    expect(ap.status).toBe("active");
    const rows = await t.db
      .select()
      .from(offerApprovals)
      .where(and(eq(offerApprovals.offerId, a.id)));
    expect(rows).toHaveLength(1);
    const full = await J.getJob(P.recruiter, jobId);
    expect(full.stages.some((s: any) => s.kind === "hired")).toBe(true);
    expect(futureDate(1)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});
