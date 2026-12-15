/* eslint-disable @typescript-eslint/no-explicit-any */
/** Phase 4 review fixes for referrals: duplicates are parked not attached, self-referral by any spelling, bonus rules for who may set what. */
import { beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import { makeKeys, mcp, v1, web } from "../helpers/p4-http";
import { applicantInOfferStage, makeActors } from "../verification/_kit";
import { applications, referrals } from "../../src/server/db/schema";
import {
  allReferrals,
  myReferrals,
  setBonus,
  submitReferral,
} from "../../src/server/referrals/service";
import { sentCandidateMessages } from "../../src/server/messaging/candidate-message";
import { canonicalEmail } from "../../src/server/ats/pii";
import { newCandidate } from "../ats/_kit";
import * as A from "../../src/server/ats/applications";
import * as J from "../../src/server/ats/jobs";
import type { Actor } from "../../src/server/ats/ctx";

const t = setupTestDb("referrals");
let P: Record<string, Actor>;
let K: Record<string, string>;
let jobId = "";
let n = 0;
const friend = (over: Record<string, unknown> = {}) => ({
  job_id: jobId,
  name: "Ravi Referred",
  email: `ravi${++n}-${Date.now()}@example.test`,
  relationship: "Worked together",
  consent: true as const,
  ...over,
});
const rowOf = async (id: string) =>
  (await t.db.select().from(referrals).where(eq(referrals.id, id)))[0];
const appsOfJob = async () =>
  (await t.db.select().from(applications).where(eq(applications.jobId, jobId))).length;

beforeAll(async () => {
  process.env.MAGNET_INTAKE_INLINE = "on";
  P = (await makeActors(t)) as never;
  K = await makeKeys(t, P);
  jobId = (await applicantInOfferStage(P, "Referral Fix Role")).job.id;
});

describe("a duplicate referral is parked, never attached (finding 1)", () => {
  it("someone who already applied: no attach, no bonus, no status, and the same neutral answer", async () => {
    const email = `applied-${Date.now()}@example.test`;
    const cand = await newCandidate(P.recruiter, { fullName: "Already Applied", email });
    const existing: any = await A.addApplication(P.recruiter, { candidateId: cand.id, jobId });
    const mails = sentCandidateMessages.length;
    const before = await appsOfJob();
    const fresh: any = await submitReferral(P.interviewer, friend());
    const out: any = await submitReferral(
      P.interviewer,
      friend({ email, name: "Already Applied" }),
    );
    // same shape and wording as a normal referral: the referrer learns nothing
    expect(Object.keys(out).sort()).toEqual(Object.keys(fresh).sort());
    expect(out.message).toBe(fresh.message);
    expect(out.status).toBe(fresh.status);
    const r = await rowOf(out.id);
    expect(r.isDuplicate).toBe(true);
    expect(r.applicationId).toBeNull();
    expect(r.candidateId).toBeNull();
    // the applicant's application is untouched and no second one exists
    expect(
      (await t.db.select().from(applications).where(eq(applications.id, existing.id)))[0],
    ).toBeTruthy();
    expect(await appsOfJob()).toBe(before + 1); // only the fresh referral made an application
    // the person who applied is not emailed "you were referred"
    expect(sentCandidateMessages.slice(mails).filter((m) => m.to === email)).toHaveLength(0);
    // the referrer sees "Received", never "already known"
    const mine: any = await myReferrals(P.interviewer);
    const line = mine.referrals.find((x: any) => x.id === out.id);
    expect(line.status).toBe("received");
    expect(line.status_label).toBe("Received");
    expect(JSON.stringify({ ...line, name: "" })).not.toMatch(/duplicate|already known|applied/i);
    // HR sees that it was parked
    const all: any = await allReferrals(P.recruiter);
    expect(all.referrals.find((x: any) => x.id === out.id)).toMatchObject({
      duplicate: true,
      status: "duplicate",
      application_id: null,
    });
  });

  it("their later progress and hire never show up in the parked referral and never make a bonus eligible", async () => {
    const email = `hired-${Date.now()}@example.test`;
    const cand = await newCandidate(P.recruiter, { fullName: "Hired Later", email });
    const app: any = await A.addApplication(P.recruiter, { candidateId: cand.id, jobId });
    const out: any = await submitReferral(P.viewer, friend({ email, name: "Hired Later" }));
    const full = await J.getJob(P.recruiter, jobId);
    await A.moveApplication(
      P.recruiter,
      app.id,
      full.stages.find((s: any) => s.kind === "hired")!.id,
    );
    const line = ((await myReferrals(P.viewer)) as any).referrals.find((x: any) => x.id === out.id);
    expect(line.status).toBe("received");
    expect(line.bonus_status).toBe("pending");
    await expect(
      setBonus(P.recruiter, out.id, { bonus_status: "eligible" }, { human: true }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      setBonus(P.recruiter, out.id, { bonus_status: "paid" }, { human: true }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it("already referred by another employee: the first referrer keeps it, the second is parked", async () => {
    const f = friend({ name: "Two Referrers" });
    const first: any = await submitReferral(P.manager, f);
    const second: any = await submitReferral(P.interviewer, f);
    expect((await rowOf(first.id)).isDuplicate).toBe(false);
    const dup = await rowOf(second.id);
    expect(dup.isDuplicate).toBe(true);
    expect(dup.applicationId).toBeNull();
    expect(second.message).toBe(first.message);
    // spelled differently (plus tag, upper case) it is the same person
    const third: any = await submitReferral(P.coordinator, {
      ...f,
      email: f.email.replace("@", "+hr@").toUpperCase(),
    });
    expect((await rowOf(third.id)).isDuplicate).toBe(true);
    const mine: any = await myReferrals(P.interviewer);
    expect(mine.referrals.find((x: any) => x.id === second.id).status).toBe("received");
  });

  it("the same employee asking twice gets their first referral back, not a second row", async () => {
    const f = friend({ name: "Asked Twice" });
    const a: any = await submitReferral(P.viewer, f);
    const b: any = await submitReferral(P.viewer, f);
    expect(b.id).toBe(a.id);
  });

  it("the database refuses two bonus-bearing referrals for one application or one person and job", async () => {
    const out: any = await submitReferral(P.manager, friend({ name: "Index Check" }));
    const r = await rowOf(out.id);
    const base = {
      workspaceId: t.workspaceId,
      referrerId: P.viewer.userId!,
      jobId,
      referredName: "Clone",
      consentConfirmed: true,
    };
    await expect(
      t.db.insert(referrals).values({ ...base, applicationId: r.applicationId }),
    ).rejects.toThrow();
    await expect(
      t.db.insert(referrals).values({ ...base, referredEmailIdx: r.referredEmailIdx }),
    ).rejects.toThrow();
    // a parked duplicate may share both
    await t.db
      .insert(referrals)
      .values({ ...base, isDuplicate: true, referredEmailIdx: r.referredEmailIdx });
    expect(
      (
        await t.db
          .select()
          .from(referrals)
          .where(
            and(eq(referrals.jobId, jobId), eq(referrals.referredEmailIdx, r.referredEmailIdx!)),
          )
      ).length,
    ).toBe(2);
  });
});

describe("self referral by any spelling (finding 2)", () => {
  it("canonicalEmail drops plus tags, gmail dots and googlemail", () => {
    expect(canonicalEmail(" Asha.Rao+jobs@Gmail.com ")).toBe("asharao@gmail.com");
    expect(canonicalEmail("asha.rao@googlemail.com")).toBe("asharao@gmail.com");
    expect(canonicalEmail("asha.rao@example.test")).toBe("asha.rao@example.test");
    expect(canonicalEmail("nobody")).toBe("nobody");
  });

  it("refuses the referrer's own address with a plus tag, other case, or gmail dots", async () => {
    const own = P.interviewer.email.split("@");
    await expect(
      submitReferral(P.interviewer, friend({ email: `${own[0]}+friend@${own[1]}` })),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      submitReferral(P.interviewer, friend({ email: P.interviewer.email.toUpperCase() })),
    ).rejects.toMatchObject({ status: 400 });
    const g: Actor = { ...P.interviewer, email: "Ravi.Kumar+work@gmail.com" };
    await expect(
      submitReferral(g, friend({ email: "ravikumar@googlemail.com" })),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      submitReferral(g, friend({ email: "r.a.v.i.kumar@gmail.com" })),
    ).rejects.toMatchObject({
      status: 400,
    });
  });
});

describe("who may set a bonus (finding 3)", () => {
  it("nobody changes the bonus of their own referral", async () => {
    const out: any = await submitReferral(P.recruiter, friend({ name: "Mine Alone" }));
    await expect(
      setBonus(P.recruiter, out.id, { bonus_status: "eligible" }, { human: true }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      setBonus(P.recruiter, out.id, { bonus_status: "eligible" }, { dryRun: true }),
    ).rejects.toMatchObject({ status: 403 });
    // another HR person can
    const ok: any = await setBonus(P.admin, out.id, { bonus_status: "eligible" }, { human: true });
    expect(ok.bonus_status).toBe("eligible");
  });

  it("paid needs a web session: an API key and an MCP connection get 403, the web app works", async () => {
    const out: any = await submitReferral(P.viewer, friend({ name: "To Be Paid" }));
    expect(
      (await v1(K.recruiter, "POST", `/referrals/${out.id}/bonus`, { bonus_status: "paid" }))
        .status,
    ).toBe(403);
    const dry = await v1(K.recruiter, "POST", `/referrals/${out.id}/bonus`, {
      bonus_status: "paid",
      dry_run: true,
    });
    expect(dry.status).toBe(200);
    expect(dry.body.data.requires_web_session).toBe(true);
    const viaMcp: any = await mcp(K.recruiter, "referral_bonus_set", {
      referral_id: out.id,
      bonus_status: "paid",
      dry_run: false,
    });
    expect(viaMcp.isError).toBe(true);
    expect(JSON.stringify(viaMcp.data)).toMatch(/web app/i);
    expect((await rowOf(out.id)).bonusStatus).toBe("pending");
    // eligible is fine over a key
    expect(
      (await v1(K.recruiter, "POST", `/referrals/${out.id}/bonus`, { bonus_status: "eligible" }))
        .status,
    ).toBe(200);
    const w = await web("recruiter", "POST", `/referrals/${out.id}/bonus`, {
      bonus_status: "paid",
    });
    expect(w.status).toBe(200);
    expect((await rowOf(out.id)).bonusStatus).toBe("paid");
  });
});
