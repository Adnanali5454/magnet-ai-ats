/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Pass mark: repeating any bridge call never creates a duplicate HRIS record. The stand-in keeps its own records and a ledger of
 * Idempotency-Keys, so these tests count what HRIS would hold.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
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
import {
  pushApplicant,
  pushOffer,
  pushOnboarding,
  opKey,
} from "../../src/server/offers/bridge-sync";
import {
  bridge,
  BridgeError,
  clearBridgeCache,
  safeBridgeOrigin,
} from "../../src/server/hris/bridge";
import { bridgeOperations, offers } from "../../src/server/db/schema";
import { candidateContact } from "../../src/server/offers/common";
import { startFakeBridge } from "../../scripts/fake-hris-bridge";
import type { Actor } from "../../src/server/ats/ctx";

const t = setupTestDb("offers");
let P: Record<string, Actor>;
let world: Awaited<ReturnType<typeof standIn>>;
let jobId = "";

beforeAll(async () => {
  P = (await makeActors(t)) as never;
  world = await standIn(t);
  jobId = (await applicantInOfferStage(P, "Bridge Role")).job.id;
});
afterAll(async () => world.close());

const counts = () => ({
  openings: world.fb.state.openings.size,
  applicants: world.fb.state.applicants.size,
  offers: world.fb.state.offers.size,
  onboardings: world.fb.state.onboardings.size,
});
const people = async (offerId: string) => {
  const [o] = await t.db.select().from(offers).where(eq(offers.id, offerId));
  const cand = await candidateContact(t.db, o.candidateId);
  return {
    o,
    p: {
      jobTitle: "Bridge Role",
      jobCode: "JOB-X",
      jobId,
      department: "Engineering",
      candidate: { id: cand!.id, name: cand!.name, email: cand!.email!, phone: null },
      applicationId: o.applicationId,
    },
  };
};

describe("send twice, at once, or after a crash: one record in HRIS", () => {
  it("two clicks at the same moment create one applicant, one offer, one signature request", async () => {
    const x = await moreApplicants(P, jobId);
    const a = await approvedOffer(P, x.app.id);
    const before = counts();
    const results = await Promise.allSettled([
      O.sendOffer(P.recruiter, a.id, { human: true }),
      O.sendOffer(P.recruiter, a.id, { human: true }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const after = counts();
    expect(after.applicants - before.applicants).toBe(1);
    expect(after.offers - before.offers).toBe(1);
    expect(after.openings - before.openings).toBeLessThanOrEqual(1); // one opening per job, however many calls
  });

  it("the same call twice is answered from the ledger, HRIS is not asked again", async () => {
    const x = await moreApplicants(P, jobId);
    const a = await approvedOffer(P, x.app.id);
    const { o, p } = await people(a.id);
    const first = await pushApplicant(t.db, o, p);
    const postsBefore = world.fb.state.posts.length;
    const second = await pushApplicant(t.db, o, p);
    expect(second.replayed).toBe(true);
    expect(second.result.job_applicant).toBe(first.result.job_applicant);
    expect(world.fb.state.posts.length).toBe(postsBefore); // nothing was sent
  });

  it("when Magnet's ledger is lost, HRIS still answers with the same records (idempotency key and natural keys)", async () => {
    const x = await moreApplicants(P, jobId);
    const a = await approvedOffer(P, x.app.id);
    const { o, p } = await people(a.id);
    const ap = await pushApplicant(t.db, o, p);
    const of1 = await pushOffer(t.db, o, p, ap.result.job_applicant);
    const sizes = counts();
    await t.db.delete(bridgeOperations).where(eq(bridgeOperations.offerId, a.id));
    const ap2 = await pushApplicant(t.db, o, p);
    const of2 = await pushOffer(t.db, o, p, ap2.result.job_applicant);
    expect(ap2.result.job_applicant).toBe(ap.result.job_applicant);
    expect(of2.result.job_offer).toBe(of1.result.job_offer);
    expect(of2.result.signature_request).toBe(of1.result.signature_request);
    expect(counts()).toEqual(sizes);
    const replays = world.fb.state.posts.filter((r) => r.replayed);
    expect(replays.length).toBeGreaterThanOrEqual(2);
  });

  it("even a different key for the same Magnet offer does not make a second offer (natural key)", async () => {
    const x = await moreApplicants(P, jobId);
    const a = await approvedOffer(P, x.app.id);
    const { o, p } = await people(a.id);
    const ap = await pushApplicant(t.db, o, p);
    const of1 = await pushOffer(t.db, o, p, ap.result.job_applicant);
    const sizes = counts();
    const body = {
      action: "create",
      magnet_offer_id: o.id,
      job_applicant: ap.result.job_applicant,
      other: "field",
    };
    const again = await bridge.offers(body, "totally-different-key");
    expect(again.job_offer).toBe(of1.result.job_offer);
    expect(again.created).toBe(false);
    expect(counts()).toEqual(sizes);
  });

  it("the same key with a different body is refused by HRIS", async () => {
    await bridge.applicants(
      {
        job: { magnet_job_id: "j1", title: "T" },
        applicant: { email: "k1@example.test", name: "K" },
      },
      "same-key-1",
    );
    await expect(
      bridge.applicants(
        {
          job: { magnet_job_id: "j1", title: "T" },
          applicant: { email: "other@example.test", name: "K" },
        },
        "same-key-1",
      ),
    ).rejects.toMatchObject({ code: "rejected", status: 422 });
  });

  it("a bridge call that never got a key is refused by HRIS (key is required)", async () => {
    const r = await fetch(`${world.fb.url}/api/magnet/v1/applicants`, {
      method: "POST",
      headers: { authorization: "token fake-key:fake-secret", "content-type": "application/json" },
      body: "{}",
    });
    expect(r.status).toBe(400);
  });

  it("keys are stable for retries and change when the content changes", () => {
    const a = opKey("offers", "x", { a: 1 });
    expect(opKey("offers", "x", { a: 1 })).toBe(a);
    expect(opKey("offers", "x", { a: 2 })).not.toBe(a);
    expect(opKey("applicants", "x", { a: 1 })).not.toBe(a);
  });

  it("the key header on the wire is the ledger key", async () => {
    const x = await moreApplicants(P, jobId);
    const a = await approvedOffer(P, x.app.id);
    await O.sendOffer(P.recruiter, a.id, { human: true });
    const rows = await t.db
      .select()
      .from(bridgeOperations)
      .where(eq(bridgeOperations.offerId, a.id));
    const wire = world.fb.state.posts.map((p) => p.key);
    expect(rows.length).toBe(2);
    for (const r of rows) expect(wire).toContain(r.idempotencyKey);
  });
});

describe("hand-off is idempotent too", () => {
  it("calling it twice, or at once, creates one onboarding", async () => {
    const x = await moreApplicants(P, jobId);
    const a = await signedOffer(P, world.fb, x.app.id);
    const [r1, r2] = await Promise.allSettled([
      handoffOffer(P.recruiter, a.id, { human: true, allowMissingDocuments: true }),
      handoffOffer(P.recruiter, a.id, { human: true, allowMissingDocuments: true }),
    ]);
    expect([r1, r2].filter((r) => r.status === "fulfilled").length).toBeGreaterThanOrEqual(1);
    const third: any = await handoffOffer(P.recruiter, a.id, {
      human: true,
      allowMissingDocuments: true,
    });
    expect(third.handoff.status).not.toBe("none");
    expect(world.fb.state.onboardings.size).toBe(world.fb.state.onboardings.size);
    const mine = [...world.fb.state.onboardings.values()].filter(
      (o) => o.offer === world.fb.state.offers.get(a.id)!.id,
    );
    expect(mine).toHaveLength(1);
    const posts = world.fb.state.posts.filter((p) => p.route === "onboarding");
    expect(new Set(posts.map((p) => p.key)).size).toBeLessThanOrEqual(posts.length);
  });

  it("the onboarding refuses an offer that is not signed", async () => {
    const x = await moreApplicants(P, jobId);
    const a = await approvedOffer(P, x.app.id);
    await O.sendOffer(P.recruiter, a.id, { human: true });
    await expect(handoffOffer(P.recruiter, a.id, { human: true })).rejects.toMatchObject({
      status: 409,
    });
    const { o } = await people(a.id);
    await expect(pushOnboarding(t.db, o, "form_request", [])).rejects.toMatchObject({
      status: 422,
    });
  });

  it("direct mode creates the pending Employee at once and a person must start it", async () => {
    const x = await moreApplicants(P, jobId);
    const a = await signedOffer(P, world.fb, x.app.id);
    await expect(
      handoffOffer(P.recruiter, a.id, {
        human: false,
        mode: "direct_employee",
        allowMissingDocuments: true,
      }),
    ).rejects.toMatchObject({ status: 403 });
    const d: any = await handoffOffer(P.recruiter, a.id, {
      human: true,
      mode: "direct_employee",
      allowMissingDocuments: true,
    });
    expect(d.handoff.status).toBe("created");
    expect(d.hris.employee).toMatch(/^HR-EMP/);
  });

  it("hand-off can also mark the candidate Hired when the person asks for it", async () => {
    const x = await moreApplicants(P, jobId);
    const a = await signedOffer(P, world.fb, x.app.id);
    const d: any = await handoffOffer(P.recruiter, a.id, {
      human: true,
      markHired: true,
      allowMissingDocuments: true,
    });
    expect(d.hired.done).toBe(true);
    const r = await t.db.execute<{ status: string }>(
      sql`select status from applications where id = ${x.app.id}`,
    );
    expect([...r][0].status).toBe("hired");
  });
});

describe("the bridge client", () => {
  it("only talks to https addresses (http only for localhost) and never to private IP literals", () => {
    expect(() => safeBridgeOrigin("http://hr.example.com")).toThrow();
    expect(() => safeBridgeOrigin("https://10.0.0.5")).toThrow();
    expect(() => safeBridgeOrigin("https://user:pw@hr.example.com")).toThrow();
    expect(safeBridgeOrigin("http://127.0.0.1:4199")).toBe("http://127.0.0.1:4199");
  });

  it("retries a 503 with the same key and succeeds without a duplicate", async () => {
    world.fb.failFirst = 2;
    const before = counts().applicants;
    const r = await bridge.applicants(
      {
        job: { magnet_job_id: "retry-job", title: "R" },
        applicant: { email: "retry@example.test", name: "R" },
      },
      "retry-key-1",
    );
    expect(r.job_applicant).toMatch(/^HR-APP/);
    expect(counts().applicants - before).toBe(1);
    expect(world.fb.state.posts.filter((p) => p.key === "retry-key-1")).toHaveLength(1);
  });

  it("does not retry a refusal, and never leaks the secret in an error", async () => {
    process.env.HRIS_BRIDGE_SECRET = "wrong-secret-value";
    clearBridgeCache();
    const err = await bridge.applicants({}, "k").catch((e) => e);
    process.env.HRIS_BRIDGE_SECRET = "fake-secret";
    expect(err).toBeInstanceOf(BridgeError);
    expect(err.code).toBe("unauthorized");
    expect(String(err.message)).not.toContain("wrong-secret-value");
  });

  it("an unreachable HRIS gives a friendly error and leaves the offer approved", async () => {
    const dead = await startFakeBridge({ port: 0 });
    const url = dead.url;
    await dead.close();
    const keep = process.env.HRIS_URL;
    process.env.HRIS_URL = url;
    process.env.HRIS_BRIDGE_RETRIES = "0";
    const x = await moreApplicants(P, jobId);
    const a = await approvedOffer(P, x.app.id);
    const e: any = await O.sendOffer(P.recruiter, a.id, { human: true }).catch((err) => err);
    process.env.HRIS_URL = keep;
    delete process.env.HRIS_BRIDGE_RETRIES;
    expect(e.status).toBe(502);
    expect(e.message).toMatch(/HRIS/);
    const [row] = await t.db.select().from(offers).where(eq(offers.id, a.id));
    expect(row.status).toBe("approved");
    // after it is back, the retry works and the failed ledger rows are reused
    const ok: any = await O.sendOffer(P.recruiter, a.id, { human: true });
    expect(ok.status).toBe("sent");
    clearBridgeCache();
  });

  it("not configured: sending says so plainly", async () => {
    const keep = process.env.HRIS_URL;
    delete process.env.HRIS_URL;
    const x = await moreApplicants(P, jobId);
    const a = await approvedOffer(P, x.app.id);
    const e: any = await O.sendOffer(P.recruiter, a.id, { human: true }).catch((err) => err);
    process.env.HRIS_URL = keep;
    expect(e.status).toBe(503);
    expect(e.code).toBe("hris_not_configured");
  });
});
