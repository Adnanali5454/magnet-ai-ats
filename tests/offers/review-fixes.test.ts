/* eslint-disable @typescript-eslint/no-explicit-any */
/** Phase 4 review fixes: letter fingerprint, one answer per offer, counter offer cap, hand-off that never repeats or goes backwards. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import {
  applicantInOfferStage,
  approvedOffer,
  makeActors,
  moreApplicants,
  signedOffer,
  standIn,
} from "./_kit";
import * as O from "../../src/server/offers/service";
import { handoffOffer } from "../../src/server/offers/handoff";
import { decryptLetter, letterDigest, letterHashMatches } from "../../src/server/offers/comp";
import { offerEvents, offers } from "../../src/server/db/schema";
import type { Actor } from "../../src/server/ats/ctx";

const t = setupTestDb("offers");
let P: Record<string, Actor>;
let world: Awaited<ReturnType<typeof standIn>>;
let jobId = "";

beforeAll(async () => {
  P = (await makeActors(t)) as never;
  world = await standIn(t);
  jobId = (await applicantInOfferStage(P, "Review Fix Role")).job.id;
});
afterAll(async () => world.close());

const row = async (id: string) => (await t.db.select().from(offers).where(eq(offers.id, id)))[0];
const events = async (id: string, type: string) =>
  (await t.db.select().from(offerEvents).where(eq(offerEvents.offerId, id))).filter(
    (e) => e.type === type,
  );
const sentOffer = async () => {
  const x = await moreApplicants(P, jobId);
  const a = await approvedOffer(P, x.app.id);
  await O.sendOffer(P.recruiter, a.id, { human: true });
  return a;
};

describe("letter fingerprint (finding 9)", () => {
  it("is a keyed, versioned HMAC bound to the offer, not the plain SHA-256 of the text", async () => {
    const x = await moreApplicants(P, jobId);
    const a = await approvedOffer(P, x.app.id);
    const r = await row(a.id);
    const text = decryptLetter(r.id, r.letterEnc)!;
    expect(r.letterHash).toMatch(/^hm1:[0-9a-f]{64}$/);
    expect(r.letterHash).not.toContain(createHash("sha256").update(text).digest("hex"));
    expect(r.letterHash).toBe(letterDigest(r.id, text));
    // another offer with the same text gets another value
    expect(letterDigest("00000000-0000-4000-8000-000000000001", text)).not.toBe(r.letterHash);
  });

  it("verifies the new form, still verifies a hash written before, and rejects a changed letter", () => {
    const id = "00000000-0000-4000-8000-000000000002";
    const text = "Dear Asha, we are pleased to offer you the role.";
    expect(letterHashMatches(id, text, letterDigest(id, text))).toBe(true);
    expect(letterHashMatches(id, text, createHash("sha256").update(text).digest("hex"))).toBe(true);
    expect(letterHashMatches(id, text + "!", letterDigest(id, text))).toBe(false);
    expect(letterHashMatches(id, text, null)).toBe(false);
  });

  it("changes when the letter is edited", async () => {
    const x = await moreApplicants(P, jobId);
    const d: any = await O.createOffer(P.recruiter, {
      application_id: x.app.id,
      joining_date: new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 10),
      location: "Pune",
      compensation: {
        currency: "INR",
        annual_ctc: 900000,
        components: [{ name: "Basic", kind: "earning", annual: 900000 }],
      },
    } as never);
    const before = (await row(d.id)).letterHash;
    await O.updateOffer(P.recruiter, d.id, { location: "Delhi" });
    const after = (await row(d.id)).letterHash;
    expect(after).toMatch(/^hm1:/);
    expect(after).not.toBe(before);
  });
});

describe("candidate answers (findings 10 and 12)", () => {
  it("two declines at once record one decline, and a signed offer can no longer be declined", async () => {
    const a = await sentOffer();
    const res = await Promise.allSettled([
      O.candidateRespond(t.db, t.workspaceId, a.id, "decline", "Took another job"),
      O.candidateRespond(t.db, t.workspaceId, a.id, "decline", "Took another job"),
    ]);
    expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const lost = res.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(lost.reason).toMatchObject({ status: 409 });
    expect(await events(a.id, "declined")).toHaveLength(1);

    const b = await sentOffer();
    await world.fb.signOffer(b.id, "signed");
    await expect(
      O.candidateRespond(t.db, t.workspaceId, b.id, "decline", "Changed my mind"),
    ).rejects.toMatchObject({ status: 409 });
    expect((await row(b.id)).status).toBe("signed");
  });

  it("caps the change requests a candidate can send at 5, with a clear message", async () => {
    const a = await sentOffer();
    for (let i = 1; i <= O.MAX_CANDIDATE_COUNTERS; i++)
      await O.candidateRespond(t.db, t.workspaceId, a.id, "counter", `Request number ${i}`);
    await expect(
      O.candidateRespond(t.db, t.workspaceId, a.id, "counter", "One more"),
    ).rejects.toMatchObject({
      status: 409,
      message: expect.stringMatching(/already sent 5 change requests/),
    });
    expect(await events(a.id, "counter_received")).toHaveLength(5);
    // the candidate can still accept or decline
    await O.candidateRespond(t.db, t.workspaceId, a.id, "accept", "");
  });

  it("two change requests at once cannot overwrite each other", async () => {
    const a = await sentOffer();
    const res = await Promise.allSettled([
      O.candidateRespond(t.db, t.workspaceId, a.id, "counter", "First idea"),
      O.candidateRespond(t.db, t.workspaceId, a.id, "counter", "Second idea"),
    ]);
    const ok = res.filter((r) => r.status === "fulfilled").length;
    expect(await events(a.id, "counter_received")).toHaveLength(ok);
    expect(ok).toBeGreaterThanOrEqual(1);
  });
});

describe("hand-off (finding 11)", () => {
  it("a second call in another mode does not push a second onboarding", async () => {
    const x = await moreApplicants(P, jobId);
    const a = await signedOffer(P, world.fb, x.app.id);
    const first: any = await handoffOffer(P.recruiter, a.id, {
      human: true,
      mode: "form_request",
      allowMissingDocuments: true,
    });
    expect(first.handoff.status).toBe("pending");
    const before = await row(a.id);
    const again: any = await handoffOffer(P.recruiter, a.id, {
      human: true,
      mode: "direct_employee",
      allowMissingDocuments: true,
    });
    expect(again.already_done).toBe(true);
    expect(again.handoff.status).toBe("pending");
    const after = await row(a.id);
    expect(after.hrisOnboarding).toBe(before.hrisOnboarding);
    expect(after.hrisEmployee).toBe(before.hrisEmployee);
    expect(after.handoffAt?.getTime()).toBe(before.handoffAt?.getTime());
    expect(await events(a.id, "handoff")).toHaveLength(1);
  });

  it("a replay never lowers a hand-off that moved on", async () => {
    const x = await moreApplicants(P, jobId);
    const a = await signedOffer(P, world.fb, x.app.id);
    await handoffOffer(P.recruiter, a.id, { human: true, allowMissingDocuments: true });
    await t.db.update(offers).set({ handoffStatus: "approved" }).where(eq(offers.id, a.id));
    const again: any = await handoffOffer(P.recruiter, a.id, {
      human: true,
      allowMissingDocuments: true,
    });
    expect(again.handoff.status).toBe("approved");
    expect((await row(a.id)).handoffStatus).toBe("approved");
  });
});
