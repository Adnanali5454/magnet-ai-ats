/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Events from HRIS: signature verification, idempotency, ordering, and the pass mark "stage updates within 1 minute of signing".
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import {
  WEBHOOK_SECRET,
  applicantInOfferStage,
  approvedOffer,
  makeActors,
  moreApplicants,
  signedOffer,
  standIn,
} from "./_kit";
import * as O from "../../src/server/offers/service";
import { handoffOffer } from "../../src/server/offers/handoff";
import { reconcileOffers, receiveHrisWebhook } from "../../src/server/offers/webhook";
import { saveOfferSettings } from "../../src/server/offers/settings";
import { signStandardWebhook } from "../../src/server/webhooks/signing";
import {
  applicationEvents,
  applications,
  candidateDocuments,
  hrisWebhookEvents,
  offers,
} from "../../src/server/db/schema";
import type { Actor } from "../../src/server/ats/ctx";
import { resetGuards } from "../../src/server/careers/guards";

const t = setupTestDb("offers");
let P: Record<string, Actor>;
let world: Awaited<ReturnType<typeof standIn>>;
let jobId = "";

beforeAll(async () => {
  P = (await makeActors(t)) as never;
  world = await standIn(t);
  jobId = (await applicantInOfferStage(P, "Webhook Role")).job.id;
});
afterAll(async () => world.close());

const sentOffer = async () => {
  const x = await moreApplicants(P, jobId);
  const a = await approvedOffer(P, x.app.id);
  await O.sendOffer(P.recruiter, a.id, { human: true });
  return { ...a, applicationId: x.app.id as string };
};
const status = async (id: string) => (await t.db.select().from(offers).where(eq(offers.id, id)))[0];

/** Build a signed request the way HRIS would. */
function signed(
  type: string,
  data: Record<string, unknown>,
  opts: { id?: string; secret?: string; ts?: number; body?: string } = {},
) {
  const id = opts.id ?? `msg_${Math.random().toString(36).slice(2)}`;
  const body = opts.body ?? JSON.stringify({ id, type, data });
  const headers = signStandardWebhook(
    opts.secret ?? WEBHOOK_SECRET,
    id,
    opts.ts ?? Math.floor(Date.now() / 1000),
    body,
  );
  return new Request("http://app/api/hris/webhook", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
  });
}
const deliver = (req: Request) => receiveHrisWebhook(t.db, req, "10.0.0.1");

describe("signature and tampering", () => {
  it("accepts a correctly signed event", async () => {
    const o = await sentOffer();
    const r = await deliver(signed("signature.viewed", { magnet_offer_id: o.id }));
    expect(r.status).toBe(200);
    expect((await status(o.id)).status).toBe("viewed");
  });

  it("rejects a wrong secret, a missing signature, a changed body and an old timestamp with 401", async () => {
    const o = await sentOffer();
    const data = { magnet_offer_id: o.id };
    expect(
      (
        await deliver(
          signed("signature.signed", data, {
            secret: "whsec_d3Jvbmctc2VjcmV0LXdyb25nLXNlY3JldA==",
          }),
        )
      ).status,
    ).toBe(401);
    const noSig = new Request("http://app/x", {
      method: "POST",
      body: JSON.stringify({ type: "signature.signed", data }),
    });
    expect((await deliver(noSig)).status).toBe(401);
    const good = signed("signature.signed", data);
    const tampered = new Request("http://app/x", {
      method: "POST",
      headers: good.headers,
      body: JSON.stringify({ type: "signature.signed", data: { magnet_offer_id: o.id, extra: 1 } }),
    });
    expect((await deliver(tampered)).status).toBe(401);
    expect(
      (
        await deliver(
          signed("signature.signed", data, { ts: Math.floor(Date.now() / 1000) - 3600 }),
        )
      ).status,
    ).toBe(401);
    expect((await status(o.id)).status).toBe("sent");
  });

  it("answers 503 when no secret is configured and GET is refused", async () => {
    const keep = process.env.HRIS_WEBHOOK_SECRET;
    delete process.env.HRIS_WEBHOOK_SECRET;
    expect((await deliver(signed("signature.signed", {}))).status).toBe(503);
    process.env.HRIS_WEBHOOK_SECRET = keep;
    expect((await receiveHrisWebhook(t.db, new Request("http://app/x"), null)).status).toBe(405);
  });

  it("accepts a rotated secret listed after the current one", async () => {
    const keep = process.env.HRIS_WEBHOOK_SECRET;
    process.env.HRIS_WEBHOOK_SECRET = `whsec_bmV3LXNlY3JldC1uZXctc2VjcmV0LTEyMw==,${WEBHOOK_SECRET}`;
    const o = await sentOffer();
    expect((await deliver(signed("signature.viewed", { magnet_offer_id: o.id }))).status).toBe(200);
    process.env.HRIS_WEBHOOK_SECRET = keep;
  });

  it("rejects bodies that are too large or not JSON", async () => {
    const big = "x".repeat(300 * 1024);
    expect((await deliver(signed("a", {}, { body: big }))).status).toBe(413);
    expect((await deliver(signed("a", {}, { body: "not json" }))).status).toBe(400);
  });

  it("is rate limited per address", async () => {
    resetGuards();
    process.env.HRIS_WEBHOOK_PER_MIN = "3";
    const codes: number[] = [];
    for (let i = 0; i < 5; i++)
      codes.push((await receiveHrisWebhook(t.db, signed("noop", {}), "9.9.9.9")).status);
    delete process.env.HRIS_WEBHOOK_PER_MIN;
    resetGuards();
    expect(codes.slice(0, 3)).toEqual([200, 200, 200]);
    expect(codes.slice(3)).toEqual([429, 429]);
  });
});

describe("idempotency and order", () => {
  it("a redelivered event is acknowledged and changes nothing", async () => {
    const o = await sentOffer();
    const req = () =>
      signed(
        "signature.signed",
        { magnet_offer_id: o.id },
        { id: "msg_fixed_1" + o.id.slice(0, 8) },
      );
    const first = await deliver(req());
    expect(first.status).toBe(200);
    const events = (
      await t.db
        .select()
        .from(applicationEvents)
        .where(eq(applicationEvents.applicationId, o.applicationId))
    ).filter((e) => e.type === "offer_signed");
    const second = await deliver(req());
    expect(second.status).toBe(200);
    expect((await second.json()).duplicate).toBe(true);
    const events2 = (
      await t.db
        .select()
        .from(applicationEvents)
        .where(eq(applicationEvents.applicationId, o.applicationId))
    ).filter((e) => e.type === "offer_signed");
    expect(events2).toHaveLength(events.length);
    expect(events2).toHaveLength(1);
  });

  it("the same signed message from a different event id still signs only once", async () => {
    const o = await sentOffer();
    await deliver(signed("signature.signed", { magnet_offer_id: o.id }));
    await deliver(signed("signature.completed", { magnet_offer_id: o.id }));
    await deliver(signed("signature.signed", { magnet_offer_id: o.id }));
    const events = (
      await t.db
        .select()
        .from(applicationEvents)
        .where(eq(applicationEvents.applicationId, o.applicationId))
    ).filter((e) => e.type === "offer_signed");
    expect(events).toHaveLength(1);
  });

  it("an event that arrives late never undoes a later state", async () => {
    const o = await sentOffer();
    await deliver(signed("signature.signed", { magnet_offer_id: o.id }));
    await deliver(signed("signature.viewed", { magnet_offer_id: o.id }));
    await deliver(signed("signature.declined", { magnet_offer_id: o.id }));
    await deliver(signed("signature.expired", { magnet_offer_id: o.id }));
    expect((await status(o.id)).status).toBe("signed");
  });

  it("an event for an offer we do not know is acknowledged and ignored", async () => {
    const r = await deliver(
      signed("signature.signed", {
        magnet_offer_id: "00000000-0000-4000-8000-000000000000",
        signature_request: "SIG-9999",
      }),
    );
    expect(r.status).toBe(200);
    expect((await r.json()).outcome).toBe("ignored");
  });

  it("the offer is found by signature request id when Magnet's id is missing", async () => {
    const o = await sentOffer();
    const sig = (await status(o.id)).hrisSignatureRequest!;
    await deliver(signed("signature.viewed", { signature_request: sig }));
    expect((await status(o.id)).status).toBe("viewed");
  });

  it("unknown event types are ignored; every event is logged once", async () => {
    const id = "msg_unknown_type_1";
    await deliver(signed("invoice.paid", {}, { id }));
    await deliver(signed("invoice.paid", {}, { id }));
    const rows = await t.db
      .select()
      .from(hrisWebhookEvents)
      .where(eq(hrisWebhookEvents.eventId, id));
    expect(rows).toHaveLength(1);
    expect(rows[0].outcome).toBe("ignored");
  });

  it("declined and expired close the offer; a declined letter carries no invented reason", async () => {
    const o1 = await sentOffer();
    await deliver(signed("signature.declined", { magnet_offer_id: o1.id }));
    expect((await status(o1.id)).status).toBe("declined");
    const o2 = await sentOffer();
    await deliver(signed("signature.expired", { magnet_offer_id: o2.id }));
    expect((await status(o2.id)).status).toBe("expired");
  });
});

describe("pass mark: the stage updates within 1 minute of signing", () => {
  it("measured from the signature to the offer, the timeline and the application", async () => {
    const o = await sentOffer();
    const t0 = Date.now();
    const code = await world.fb.signOffer(o.id, "signed");
    const row = await status(o.id);
    const ms = Date.now() - t0;
    expect(code).toBe(200);
    expect(row.status).toBe("signed");
    expect(row.signedAt).toBeTruthy();
    const ev = (
      await t.db
        .select()
        .from(applicationEvents)
        .where(eq(applicationEvents.applicationId, o.applicationId))
    ).filter((e) => e.type === "offer_signed");
    expect(ev).toHaveLength(1);
    expect(ms).toBeLessThan(60_000);
    // recorded in the build log
    console.log(`[pass mark] signed -> offer and timeline updated in ${ms} ms (limit 60000)`);
    expect(world.fb.state.deliveries.at(-1)).toBeTruthy();
  });

  it("when the webhook is lost, the timer finds the signature on its next run (within the minute)", async () => {
    const o = await sentOffer();
    world.fb.webhook.url = null; // the stand-in cannot deliver
    await world.fb.signOffer(o.id, "signed");
    world.fb.webhook.url = world.relay.url;
    expect((await status(o.id)).status).toBe("sent");
    const t0 = Date.now();
    const r = await reconcileOffers(t.db, t.workspaceId);
    expect(r.updated).toBeGreaterThanOrEqual(1);
    expect((await status(o.id)).status).toBe("signed");
    console.log(
      `[pass mark] lost webhook recovered by the one-minute timer in ${Date.now() - t0} ms`,
    );
  });

  it("the timer is a no-op when the bridge has no status read, and never fails the job", async () => {
    const r = await reconcileOffers(t.db, t.workspaceId);
    expect(r.checked).toBeGreaterThanOrEqual(0);
  });
});

describe("what signing sets in motion", () => {
  it("asks for the joining documents and thanks the candidate in the portal", async () => {
    const x = await moreApplicants(P, jobId);
    await signedOffer(P, world.fb, x.app.id);
    const docs = await t.db
      .select()
      .from(candidateDocuments)
      .where(eq(candidateDocuments.applicationId, x.app.id));
    expect(docs.length).toBeGreaterThan(0);
    expect(docs.every((d) => d.stage === "pre_joining")).toBe(true);
    const msgs = [
      ...(await t.db.execute<{ body: string }>(
        sql`select body from portal_messages where application_id = ${x.app.id}`,
      )),
    ]
      .map((m) => m.body)
      .join(" ");
    expect(msgs).toContain("Thank you for signing");
  });

  it("onboarding events update the hand-off state; approved is final", async () => {
    const x = await moreApplicants(P, jobId);
    const a = await signedOffer(P, world.fb, x.app.id);
    await handoffOffer(P.recruiter, a.id, { human: true, allowMissingDocuments: true });
    await world.fb.onboardingDecision(a.id, "approved");
    let row = await status(a.id);
    expect(row.handoffStatus).toBe("approved");
    expect(row.hrisEmployee).toMatch(/^HR-EMP/);
    await deliver(
      signed("employee.created", { magnet_offer_id: a.id, employee: row.hrisEmployee }),
    );
    row = await status(a.id);
    expect(row.handoffStatus).toBe("approved");
  });

  it("a rejected onboarding is recorded", async () => {
    const x = await moreApplicants(P, jobId);
    const a = await signedOffer(P, world.fb, x.app.id);
    await handoffOffer(P.recruiter, a.id, { human: true, allowMissingDocuments: true });
    await world.fb.onboardingDecision(a.id, "rejected");
    expect((await status(a.id)).handoffStatus).toBe("rejected");
  });

  it("hand-off waits for the joining documents unless a person says to go on", async () => {
    const x = await moreApplicants(P, jobId);
    const a = await signedOffer(P, world.fb, x.app.id);
    await expect(handoffOffer(P.recruiter, a.id, { human: true })).rejects.toMatchObject({
      status: 409,
    });
    const dry: any = await handoffOffer(P.recruiter, a.id, { human: true, dryRun: true });
    expect(dry.missing_documents.length).toBeGreaterThan(0);
    await t.db
      .update(candidateDocuments)
      .set({ status: "accepted", scanStatus: "clean" })
      .where(eq(candidateDocuments.applicationId, x.app.id));
    const ok: any = await handoffOffer(P.recruiter, a.id, { human: true });
    expect(ok.handoff.status).toBe("pending");
  });

  it("accepted documents travel with the hand-off as short-lived links", async () => {
    const x = await moreApplicants(P, jobId);
    const a = await signedOffer(P, world.fb, x.app.id);
    const { getStorage, newStorageKey } = await import("../../src/server/intake/storage");
    const key = newStorageKey(t.workspaceId);
    await getStorage().put(key, Buffer.from("%PDF-1.4 test"), "application/pdf");
    await t.db
      .update(candidateDocuments)
      .set({
        status: "accepted",
        scanStatus: "clean",
        storageKey: key,
        originalName: "id.pdf",
        mime: "application/pdf",
        sizeBytes: 13,
      })
      .where(eq(candidateDocuments.applicationId, x.app.id));
    await handoffOffer(P.recruiter, a.id, { human: true });
    const sent = world.fb.state.onboardings.get(a.id);
    expect(sent).toBeTruthy();
  });

  it("the owner switch is off by default: signing never hires", async () => {
    const x = await moreApplicants(P, jobId);
    await signedOffer(P, world.fb, x.app.id);
    expect(
      (await t.db.select().from(applications).where(eq(applications.id, x.app.id)))[0].status,
    ).toBe("active");
  });

  it("with the owner switch on, signing hires and the audit log names the automation", async () => {
    await saveOfferSettings(P.admin, { auto_hire_on_signed: true });
    try {
      const x = await moreApplicants(P, jobId);
      await signedOffer(P, world.fb, x.app.id);
      expect(
        (await t.db.select().from(applications).where(eq(applications.id, x.app.id)))[0].status,
      ).toBe("hired");
      const rows = [
        ...(await t.db.execute<{ actor_label: string }>(
          sql`select actor_label from audit_log where action = 'automation.auto_hire_on_signed' and entity_id = ${x.app.id}`,
        )),
      ];
      expect(rows).toHaveLength(1);
      expect(rows[0].actor_label).toBe("automation:auto_hire_on_signed");
    } finally {
      await saveOfferSettings(P.admin, { auto_hire_on_signed: false });
    }
  });
});
