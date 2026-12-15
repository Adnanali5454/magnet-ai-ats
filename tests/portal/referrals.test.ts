/* eslint-disable @typescript-eslint/no-explicit-any */
/** Referral portal: employees refer, track in plain words, see the bonus rules; HR sets the bonus state. */
import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import { makeKeys, mcp, mcpTools, v1, web } from "../helpers/p4-http";
import { applicantInOfferStage, makeActors } from "../verification/_kit";
import { applications, candidates, consents, referrals } from "../../src/server/db/schema";
import {
  allReferrals,
  getRules,
  myReferrals,
  openJobsForReferral,
  saveRules,
  setBonus,
  submitReferral,
} from "../../src/server/referrals/service";
import { sentCandidateMessages } from "../../src/server/messaging/candidate-message";
import { setBlindMode } from "../../src/server/screening/blind";
import * as A from "../../src/server/ats/applications";
import * as J from "../../src/server/ats/jobs";
import type { Actor } from "../../src/server/ats/ctx";

const t = setupTestDb("portal");
let P: Record<string, Actor>;
let K: Record<string, string>;
let jobId = "";
let n = 0;
const friend = (over: Record<string, unknown> = {}) => ({
  job_id: jobId,
  name: "Ravi Referred",
  email: `ravi${++n}-${Date.now()}@example.test`,
  relationship: "Worked together",
  note: "Great at running events",
  consent: true as const,
  ...over,
});

beforeAll(async () => {
  process.env.MAGNET_INTAKE_INLINE = "on";
  P = (await makeActors(t)) as never;
  K = await makeKeys(t, P);
  jobId = (await applicantInOfferStage(P, "Referral Role")).job.id;
});

describe("referring someone", () => {
  it("lists the open jobs and refers a person: candidate, application, consent and referral row", async () => {
    const jobs = await openJobsForReferral(P.interviewer);
    expect(jobs.jobs.map((j: any) => j.id)).toContain(jobId);
    const f = friend();
    const r: any = await submitReferral(P.interviewer, f);
    expect(r.message).toMatch(/Thank you/);
    const [row] = await t.db.select().from(referrals).where(eq(referrals.id, r.id));
    expect(row.referrerId).toBe(P.interviewer.userId);
    expect(row.consentConfirmed).toBe(true);
    expect(row.applicationId).toBeTruthy();
    const [app] = await t.db
      .select()
      .from(applications)
      .where(eq(applications.id, row.applicationId!));
    expect(app.jobId).toBe(jobId);
    const cs = await t.db.select().from(consents).where(eq(consents.candidateId, row.candidateId!));
    expect(cs.some((c) => c.purpose === "processing" && c.textVersion === "referral-v1")).toBe(
      true,
    );
    const [cand] = await t.db.select().from(candidates).where(eq(candidates.id, row.candidateId!));
    expect(cand.fullName).toBe("Ravi Referred");
  });

  it("tells the referred person by email and how to opt out", async () => {
    const f = friend({ name: "Sunita Told" });
    await submitReferral(P.coordinator, f);
    const mail = sentCandidateMessages.filter((m) => m.to === f.email).at(-1)!;
    expect(mail.template).toBe("referral_invite");
    expect(mail.body).toContain("suggested you");
    expect(mail.body).toContain("remove your details");
  });

  it("needs the referrer's confirmation that the person agreed", async () => {
    await expect(
      submitReferral(P.viewer, friend({ consent: false }) as never),
    ).rejects.toMatchObject({ status: 400 });
    const { consent: _drop, ...noConsent } = friend();
    void _drop;
    await expect(submitReferral(P.viewer, noConsent as never)).rejects.toMatchObject({
      status: 400,
    });
  });

  it("you cannot refer yourself, and only open public jobs take referrals", async () => {
    await expect(
      submitReferral(P.interviewer, friend({ email: P.interviewer.email })),
    ).rejects.toMatchObject({ status: 400 });
    const draft = await J.createJob(P.recruiter, {
      title: "Hidden Draft",
      team: "Eng",
      pipelineTemplate: "tech",
      description: "x",
    });
    await expect(submitReferral(P.interviewer, friend({ job_id: draft.id }))).rejects.toMatchObject(
      { status: 404 },
    );
    await expect(
      submitReferral(P.interviewer, friend({ job_id: "00000000-0000-4000-8000-000000000000" })),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("agencies are outside the company and cannot refer", async () => {
    await expect(submitReferral(P.agency, friend())).rejects.toMatchObject({ status: 403 });
    await expect(openJobsForReferral(P.agency)).rejects.toMatchObject({ status: 403 });
  });

  it("dry run records nothing", async () => {
    const before = (await t.db.select().from(referrals)).length;
    const d: any = await submitReferral(P.viewer, friend(), { dryRun: true });
    expect(d.dry_run).toBe(true);
    expect((await t.db.select().from(referrals)).length).toBe(before);
  });

  it("the same answer whether or not the person is already in Magnet", async () => {
    const f = friend({ name: "Known Person" });
    const first: any = await submitReferral(P.manager, f);
    const again: any = await submitReferral(P.interviewer, { ...f, name: "Known Person" });
    expect(again.message).toBe(first.message);
    expect(Object.keys(again).sort()).toEqual(Object.keys(first).sort());
    expect(again.status).toBe(first.status);
  });

  it("a referral for someone who already applied is kept as a duplicate and creates no second application", async () => {
    const f = friend({ name: "Dup Person" });
    await submitReferral(P.manager, f);
    const mine: any = await myReferrals(P.interviewer);
    const before = (await t.db.select().from(applications).where(eq(applications.jobId, jobId)))
      .length;
    const again: any = await submitReferral(P.interviewer, f);
    const [row] = await t.db.select().from(referrals).where(eq(referrals.id, again.id));
    expect(row.isDuplicate).toBe(true);
    expect(
      (await t.db.select().from(applications).where(eq(applications.jobId, jobId))).length,
    ).toBe(before);
    expect(mine).toBeTruthy();
  });
});

describe("tracking", () => {
  it("each employee sees only their own referrals, with a plain status", async () => {
    const f = friend({ name: "Tracked Person" });
    const r: any = await submitReferral(P.viewer, f);
    const mine: any = await myReferrals(P.viewer);
    const row = mine.referrals.find((x: any) => x.id === r.id);
    expect(row).toMatchObject({
      name: "Tracked Person",
      job_title: "Referral Role",
      status: "received",
    });
    expect(row.bonus_status).toBe("pending");
    const other: any = await myReferrals(P.recruiter);
    expect(other.referrals.find((x: any) => x.id === r.id)).toBeUndefined();
    // nothing internal in what the referrer gets
    expect(JSON.stringify(mine.referrals)).not.toMatch(/score|reject|stage_id|email|"note"/i);
  });

  it("follows the application: in review, offer stage, hired; closed without any reason", async () => {
    const f = friend({ name: "Moves Along" });
    const r: any = await submitReferral(P.viewer, f);
    const [ref] = await t.db.select().from(referrals).where(eq(referrals.id, r.id));
    const full = await J.getJob(P.recruiter, jobId);
    const stage = (k: string) => full.stages.find((s: any) => s.kind === k)!;
    const status = async () =>
      ((await myReferrals(P.viewer)) as any).referrals.find((x: any) => x.id === r.id);
    const screen = full.stages.find((s: any) => s.kind === "active")!;
    await A.moveApplication(P.recruiter, ref.applicationId!, screen.id);
    expect((await status()).status).toBe("in_review");
    await A.moveApplication(P.recruiter, ref.applicationId!, stage("offer").id);
    expect((await status()).status_label).toBe("Offer stage");
    await A.moveApplication(P.recruiter, ref.applicationId!, stage("hired").id);
    const done = await status();
    expect(done.status).toBe("hired");
    expect(done.bonus_status).toBe("eligible"); // becomes eligible by itself, HR marks it paid
    const g: any = await submitReferral(P.viewer, friend({ name: "Not Selected" }));
    const [gr] = await t.db.select().from(referrals).where(eq(referrals.id, g.id));
    await A.rejectApplication(P.recruiter, gr.applicationId!, {
      reasonId: (await A.listReasons(P.recruiter, "reject"))[0].id,
      note: "Too junior",
    } as never);
    const closed = ((await myReferrals(P.viewer)) as any).referrals.find((x: any) => x.id === g.id);
    expect(closed.status_label).toBe("Not moving forward");
    expect(JSON.stringify(closed)).not.toMatch(/junior/i);
  });
});

describe("bonus rules and HR", () => {
  it("everyone who can refer sees the rules; only Magnet Admin edits them", async () => {
    const r: any = await getRules(t.db, t.workspaceId);
    expect(r.rules[0].condition).toMatch(/90 days/);
    await expect(saveRules(P.recruiter, { rules: [] })).rejects.toMatchObject({ status: 403 });
    const saved: any = await saveRules(P.admin, {
      rules: [
        {
          label: "Engineering referral",
          amount: 25000,
          currency: "INR",
          condition: "Paid after 90 days",
        },
      ],
    });
    expect(saved.rules[0].amount).toBe(25000);
    expect(((await myReferrals(P.viewer)) as any).rules.rules[0].label).toBe(
      "Engineering referral",
    );
    await expect(
      saveRules(P.admin, { rules: [{ label: "x", amount: -5, condition: "no" }] } as never),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("Magnet Admin and Recruiter see every referral and set the bonus; others cannot", async () => {
    const r: any = await submitReferral(P.viewer, friend({ name: "Bonus Person" }));
    const all: any = await allReferrals(P.recruiter);
    expect(all.referrals.find((x: any) => x.id === r.id).referrer).toBe("Vera Viewer");
    await expect(allReferrals(P.viewer)).rejects.toMatchObject({ status: 403 });
    await expect(setBonus(P.viewer, r.id, { bonus_status: "paid" })).rejects.toMatchObject({
      status: 403,
    });
    const dry: any = await setBonus(P.recruiter, r.id, { bonus_status: "paid" }, { dryRun: true });
    expect(dry.dry_run).toBe(true);
    const set: any = await setBonus(
      P.recruiter,
      r.id,
      { bonus_status: "paid", note: "Paid with the November salary" },
      { human: true },
    );
    expect(set.bonus_status).toBe("paid");
    expect(
      ((await myReferrals(P.viewer)) as any).referrals.find((x: any) => x.id === r.id).bonus_status,
    ).toBe("paid");
  });

  it("referred names follow blind mode in the HR list", async () => {
    const b = await applicantInOfferStage(P, "Blind Referral Role");
    await setBlindMode(P.admin, b.job.id, true);
    const r: any = await submitReferral(
      P.viewer,
      friend({ job_id: b.job.id, name: "Secret Name" }),
    );
    const all: any = await allReferrals(P.recruiter);
    const row = all.referrals.find((x: any) => x.id === r.id);
    expect(row.name).toMatch(/^Candidate [A-Z0-9]{4}$/);
    expect(JSON.stringify(all.referrals.find((x: any) => x.id === r.id))).not.toContain(
      "Secret Name",
    );
  });
});

describe("REST and MCP", () => {
  it("REST: jobs, create, mine, list, bonus, rules", async () => {
    expect(
      (await v1(K.interviewer, "GET", "/referrals/jobs")).body.data.jobs.length,
    ).toBeGreaterThan(0);
    const c = await v1(K.interviewer, "POST", "/referrals", friend({ name: "Rest Person" }));
    expect(c.status).toBe(201);
    expect(
      (await v1(K.interviewer, "GET", "/referrals/mine")).body.data.referrals.some(
        (x: any) => x.name === "Rest Person",
      ),
    ).toBe(true);
    expect((await v1(K.interviewer, "GET", "/referrals")).status).toBe(403);
    expect((await v1(K.recruiter, "GET", "/referrals")).body.data.referrals.length).toBeGreaterThan(
      0,
    );
    expect(
      (
        await v1(K.recruiter, "POST", `/referrals/${c.body.data.id}/bonus`, {
          bonus_status: "eligible",
        })
      ).body.data.bonus_status,
    ).toBe("eligible");
    expect((await v1(K.agency, "POST", "/referrals", friend())).status).toBe(403);
    expect((await v1(K.interviewer, "PUT", "/referrals/rules", { rules: [] })).status).toBe(403);
    expect((await web("viewer", "GET", "/referrals/rules")).status).toBe(200);
    const noConsent = await v1(K.interviewer, "POST", "/referrals", friend({ consent: false }));
    expect(noConsent.status).toBe(400);
  });

  it("MCP: referral tools run as the person behind the key and default to dry run", async () => {
    expect(await mcpTools(K.interviewer)).toEqual(
      expect.arrayContaining(["referrals_jobs", "referrals_mine", "referral_create"]),
    );
    const dry = await mcp(K.interviewer, "referral_create", friend({ name: "Mcp Person" }));
    expect(dry.data.dry_run).toBe(true);
    const real = await mcp(K.interviewer, "referral_create", {
      ...friend({ name: "Mcp Person" }),
      dry_run: false,
    });
    expect(real.data.message).toMatch(/Thank you/);
    expect((await mcp(K.interviewer, "referrals_list")).isError).toBe(true);
    expect((await mcp(K.recruiter, "referrals_list")).isError).toBe(false);
    expect((await mcp(K.agency, "referrals_mine")).isError).toBe(true);
  });
});
