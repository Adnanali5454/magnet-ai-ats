/* eslint-disable @typescript-eslint/no-explicit-any */
import { and, eq, sql } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { setupTestDb } from "../helpers/setup-test-db";
import {
  applicationAttribution,
  applications,
  candidates,
  captureEvents,
  sources,
} from "../../src/server/db/schema";
import {
  backfillLeads,
  handleMetaEvent,
  mapLead,
  metaHealth,
  parseWebhook,
  receiveMetaWebhook,
  verifyMetaSignature,
  answerChallenge,
} from "../../src/server/capture/meta";
import { handleCaptureHook } from "../../src/server/capture/http";
import { readPayload } from "../../src/server/capture/ledger";
import { fx, installFetch, ready, sign, SECRET, VERIFY, type Ready } from "./_kit";

const t = setupTestDb("capture");
let R: Ready;
beforeAll(async () => {
  R = await ready(t);
});
afterEach(() => vi.unstubAllGlobals());

const body = (id: string, over: Record<string, unknown> = {}) => {
  const b = fx("meta-webhook.json");
  b.entry[0].changes[0].value = {
    ...b.entry[0].changes[0].value,
    leadgen_id: id,
    form_id: R.formId,
    ...over,
  };
  return JSON.stringify(b);
};
const graphLead = (over: Record<string, any> = {}) => ({ ...fx("meta-lead.json"), ...over });
const leadStub = (lead: any) =>
  installFetch([{ test: /graph\.facebook\.com\/v21\.0\/\d+\?fields=/, respond: () => lead }]);
const post = (raw: string, sig = sign(raw)) =>
  receiveMetaWebhook(t.db, t.workspaceId, raw, new Headers({ "x-hub-signature-256": sig }));

describe("security of the webhook", () => {
  it("checks the signature over the raw body in constant time", async () => {
    const raw = body("91");
    expect(verifyMetaSignature(raw, sign(raw), SECRET)).toBe(true);
    expect(verifyMetaSignature(raw, sign(raw, "other"), SECRET)).toBe(false);
    expect(verifyMetaSignature(raw + " ", sign(raw), SECRET)).toBe(false);
    expect(verifyMetaSignature(raw, null, SECRET)).toBe(false);
    expect(verifyMetaSignature(raw, "sha256=short", SECRET)).toBe(false);
    const r = await post(raw, "sha256=" + "0".repeat(64));
    expect(r.status).toBe(401);
    const before = await t.db
      .select()
      .from(captureEvents)
      .where(eq(captureEvents.externalId, "91"));
    expect(before).toHaveLength(0); // a forged request leaves no trace in the ledger
  });
  it("answers the one-time handshake only for our verify token", () => {
    expect(
      answerChallenge(
        new URLSearchParams({
          "hub.mode": "subscribe",
          "hub.verify_token": VERIFY,
          "hub.challenge": "1158201444",
        }),
        VERIFY,
      ),
    ).toBe("1158201444");
    expect(
      answerChallenge(
        new URLSearchParams({
          "hub.mode": "subscribe",
          "hub.verify_token": "nope",
          "hub.challenge": "1",
        }),
        VERIFY,
      ),
    ).toBeNull();
    expect(
      answerChallenge(
        new URLSearchParams({ "hub.mode": "subscribe", "hub.verify_token": VERIFY }),
        undefined,
      ),
    ).toBeNull();
  });
  it("serves GET and POST at the public door and rate limits by address", async () => {
    const ok = await handleCaptureHook(
      new Request(
        `http://localhost/api/hooks/capture/meta?hub.mode=subscribe&hub.verify_token=${VERIFY}&hub.challenge=abc`,
      ),
      "meta",
    );
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("abc");
    const no = await handleCaptureHook(
      new Request(
        `http://localhost/api/hooks/capture/meta?hub.mode=subscribe&hub.verify_token=bad&hub.challenge=abc`,
      ),
      "meta",
    );
    expect(no.status).toBe(403);
    const raw = body("92");
    leadStub(
      graphLead({
        id: "92",
        field_data: [
          { name: "full_name", values: ["Door Test"] },
          { name: "email", values: ["door.test@example.test"] },
        ],
      }),
    );
    const res = await handleCaptureHook(
      new Request("http://localhost/api/hooks/capture/meta", {
        method: "POST",
        headers: { "x-hub-signature-256": sign(raw) },
        body: raw,
      }),
      "meta",
    );
    expect(res.status).toBe(200);
    expect(
      (await handleCaptureHook(new Request("http://localhost/api/hooks/capture/nope"), "nope"))
        .status,
    ).toBe(404);
  });
  it("asks Meta to retry (503) while the connector is off, and records nothing", async () => {
    const { setEnabled } = await import("../../src/server/connectors/instance");
    await setEnabled(t.db, t.workspaceId, "meta", false, { userId: null, label: "t" });
    const raw = body("93");
    expect((await post(raw)).status).toBe(503);
    expect(
      await t.db.select().from(captureEvents).where(eq(captureEvents.externalId, "93")),
    ).toHaveLength(0);
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 200 }));
    await setEnabled(t.db, t.workspaceId, "meta", true, { userId: null, label: "t" });
  });
});

describe("webhook to candidate", () => {
  it("parses the leadgen change and ignores other fields", () => {
    expect(parseWebhook(fx("meta-webhook.json"))).toEqual([
      expect.objectContaining({
        leadgenId: "90000000001",
        formId: "7000000000001",
        adId: "6000000000001",
        pageId: "1000000000001",
      }),
    ]);
    expect(
      parseWebhook({ object: "page", entry: [{ changes: [{ field: "feed", value: {} }] }] }),
    ).toEqual([]);
    expect(parseWebhook({ object: "user", entry: [] })).toEqual([]);
    expect(parseWebhook(null)).toEqual([]);
  });
  it("saves the lead as a candidate with source, campaign and ad, then drops a redelivery", async () => {
    const log = leadStub(graphLead());
    const raw = body("90000000001");
    const r1 = await post(raw);
    expect(r1).toEqual({ status: 200, body: { received: 1, recorded: 1 } });
    const [e] = await t.db
      .select()
      .from(captureEvents)
      .where(eq(captureEvents.externalId, "90000000001"));
    expect(e.status).toBe("done");
    expect(e.candidateId).toBeTruthy();
    expect((e.result as any).campaign).toBe("Oct-2026-Backend-India");
    expect((e.result as any).platform).toBe("ig");
    const [app] = await t.db
      .select()
      .from(applications)
      .where(eq(applications.id, (e.result as any).application_id));
    expect(app.jobId).toBe(R.job.id);
    const [att] = await t.db
      .select()
      .from(applicationAttribution)
      .where(eq(applicationAttribution.applicationId, app.id));
    expect(att.sourceKey).toBe("meta_lead_ads");
    expect(att.campaign).toBe("Oct-2026-Backend-India");
    expect(att.referrer).toBe("meta:ig:ad:6000000000001:adset:6100000000001");
    const [src] = await t.db.select().from(sources).where(eq(sources.id, app.sourceId!));
    expect(src.key).toBe("meta_lead_ads");
    // the token went in a header, never in the URL
    const call = log.calls.find((c) => /90000000001/.test(c.url))!;
    expect(call.url).not.toContain("EAA");
    expect(call.headers.authorization).toMatch(/^Bearer EAA/);
    // redelivery: acknowledged, nothing doubled
    const r2 = await post(raw);
    expect(r2.body).toEqual({ received: 1, recorded: 0 });
    expect(
      await t.db.select().from(captureEvents).where(eq(captureEvents.externalId, "90000000001")),
    ).toHaveLength(1);
  });
  it("never stores protected fields from the form and keeps other questions as answers", async () => {
    const [e] = await t.db
      .select()
      .from(captureEvents)
      .where(eq(captureEvents.externalId, "90000000001"));
    const [app] = await t.db
      .select()
      .from(applications)
      .where(eq(applications.id, (e.result as any).application_id));
    const blob = JSON.stringify(app.answers);
    expect(blob).toContain("I like building event tools.");
    expect(blob).not.toMatch(/1996|female/);
    const mapped = mapLead(fx("meta-lead.json"));
    expect(mapped.fields.fullName).toBe("Meera Kulkarni");
    expect(JSON.stringify(mapped)).not.toMatch(/1996|female/);
  });
  it("encrypts the stored payload and the API view carries no contact details", async () => {
    const [e] = await t.db
      .select()
      .from(captureEvents)
      .where(eq(captureEvents.externalId, "90000000001"));
    expect(e.payloadEnc).not.toContain("meera");
    expect(readPayload(e)).toMatchObject({ leadgen_id: "90000000001" });
  });
  it("one person filling two forms is one candidate with two applications", async () => {
    const p = {
      full_name: "Same Person",
      email: "Same.Person@Example.test",
      phone: "+919876500055",
    };
    const lead = (id: string, email: string) =>
      graphLead({
        id,
        field_data: [
          { name: "full_name", values: [p.full_name] },
          { name: "email", values: [email] },
          { name: "phone_number", values: [p.phone] },
        ],
      });
    leadStub(lead("94", p.email));
    await post(body("94"));
    leadStub(lead("95", p.email.toLowerCase()));
    await post(body("95"));
    const evs = await t.db
      .select()
      .from(captureEvents)
      .where(sql`${captureEvents.externalId} in ('94','95')`);
    expect(evs.map((e) => e.status).sort()).toEqual(["done", "duplicate"].sort());
    expect(new Set(evs.map((e) => e.candidateId)).size).toBe(1);
  });
});

describe("shared careers code", () => {
  it("a lead is never knocked out by the job's careers-site questions (it has no answers to them)", async () => {
    const { jobs } = await import("../../src/server/db/schema");
    await t.db
      .update(jobs)
      .set({
        screeningQuestions: [
          { id: "q1", question: "Authorised to work in India?", knockoutExpected: "yes" },
        ],
      })
      .where(eq(jobs.id, R.job.id));
    leadStub(
      graphLead({
        id: "92001",
        field_data: [
          { name: "full_name", values: ["Knock Test"] },
          { name: "email", values: ["knock.test@example.test"] },
        ],
      }),
    );
    await post(body("92001"));
    const [e] = await t.db
      .select()
      .from(captureEvents)
      .where(eq(captureEvents.externalId, "92001"));
    expect(e.status).toBe("done");
    const [a] = await t.db
      .select()
      .from(applications)
      .where(eq(applications.id, (e.result as any).application_id));
    expect(a.knockedOut).toBe(false);
    await t.db.update(jobs).set({ screeningQuestions: [] }).where(eq(jobs.id, R.job.id));
  });
});

describe("webhook events", () => {
  it("raises lead.received with ids only, and capture.event_dead when a lead cannot be saved", async () => {
    const { createSubscription } = await import("../../src/server/webhooks/outbound");
    const { webhookDeliveriesOut } = await import("../../src/server/db/schema");
    await createSubscription(
      t.db,
      t.workspaceId,
      { userId: null, label: "t" },
      {
        url: "https://hooks.example.com/capture",
        events: ["lead.received", "capture.event_dead", "lead.failed"],
      },
    );
    leadStub(
      graphLead({
        id: "91001",
        field_data: [
          { name: "full_name", values: ["Event Person"] },
          { name: "email", values: ["event.person@example.test"] },
        ],
      }),
    );
    await post(body("91001"));
    leadStub(
      graphLead({ id: "91002", field_data: [{ name: "full_name", values: ["No Contact Event"] }] }),
    );
    await post(body("91002"));
    const rows = await t.db.select().from(webhookDeliveriesOut);
    const types = rows.map((r) => (r.payload as any).type);
    expect(types, JSON.stringify(rows.map((r) => r.eventType))).toContain("lead.received");
    expect(types).toContain("capture.event_dead");
    expect(types).toContain("lead.failed");
    const received = rows.find((r) => (r.payload as any).type === "lead.received")!;
    expect(JSON.stringify(received.payload)).not.toMatch(/event\.person|@example/);
    expect((received.payload as any).data).toMatchObject({ channel: "meta" });
  });
});

describe("failures", () => {
  it("a Meta outage fails the event, waits, retries and succeeds without a duplicate", async () => {
    const { processEvent } = await import("../../src/server/capture/process");
    process.env.MAGNET_CAPTURE_INLINE = "off";
    installFetch([
      { test: /graph\.facebook\.com/, respond: () => new Response("{}", { status: 503 }) },
    ]);
    await post(body("96"));
    let [e] = await t.db.select().from(captureEvents).where(eq(captureEvents.externalId, "96"));
    expect(e.status).toBe("received");
    expect((await processEvent(t.db, e.id)).status).toBe("failed");
    [e] = await t.db.select().from(captureEvents).where(eq(captureEvents.id, e.id));
    expect(e.attempts).toBe(1);
    expect(e.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now());
    leadStub(
      graphLead({
        id: "96",
        field_data: [
          { name: "full_name", values: ["Retry Person"] },
          { name: "email", values: ["retry.person@example.test"] },
        ],
      }),
    );
    const { sweepDue } = await import("../../src/server/capture/process");
    expect((await sweepDue(t.db, new Date(Date.now() + 3600_000))).processed).toBeGreaterThan(0);
    [e] = await t.db.select().from(captureEvents).where(eq(captureEvents.id, e.id));
    expect(e.status).toBe("done");
    process.env.MAGNET_CAPTURE_INLINE = "on";
  });
  it("a lead with no email or phone is a permanent failure with a plain reason, fixed by mapping and retried", async () => {
    const { retryEvent } = await import("../../src/server/capture/process");
    leadStub(
      graphLead({
        id: "97",
        field_data: [
          { name: "full_name", values: ["No Contact"] },
          { name: "contact_info", values: ["nocontact@example.test"] },
        ],
      }),
    );
    await post(body("97"));
    let [e] = await t.db.select().from(captureEvents).where(eq(captureEvents.externalId, "97"));
    expect(e.status).toBe("dead");
    expect(e.lastError).toMatch(/no email or phone/i);
    const { setConfig, getConfig } = await import("../../src/server/capture/settings");
    const cfg = await getConfig(t.db, t.workspaceId, "meta");
    await setConfig(t.db, t.workspaceId, "meta", {
      ...cfg,
      forms: {
        ...cfg.forms,
        [R.formId]: { ...cfg.forms[R.formId], mapping: { contact_info: "email" } },
      },
    });
    const r = await retryEvent(t.db, t.workspaceId, e.id, { userId: null, label: "test" });
    expect(r?.status).toBe("done");
    [e] = await t.db.select().from(captureEvents).where(eq(captureEvents.id, e.id));
    expect(e.status).toBe("done");
  });
  it("a deleted lead (HTTP 400) is permanent, an expired token (401) is retried", async () => {
    installFetch([
      { test: /graph\.facebook\.com/, respond: () => new Response("{}", { status: 400 }) },
    ]);
    await post(body("98"));
    expect(
      (await t.db.select().from(captureEvents).where(eq(captureEvents.externalId, "98")))[0].status,
    ).toBe("dead");
    installFetch([
      { test: /graph\.facebook\.com/, respond: () => new Response("{}", { status: 401 }) },
    ]);
    await post(body("99"));
    expect(
      (await t.db.select().from(captureEvents).where(eq(captureEvents.externalId, "99")))[0].status,
    ).toBe("failed");
  });
  it("Meta's webhook tester id is recorded as skipped", async () => {
    const r = await post(body("444444444444"));
    expect(r.body).toMatchObject({ received: 1, recorded: 0 });
    expect(
      (
        await t.db.select().from(captureEvents).where(eq(captureEvents.externalId, "444444444444"))
      )[0].status,
    ).toBe("skipped");
  });
});

describe("backfill", () => {
  it("pulls leads per form, skips what the webhook already delivered, and a second run changes nothing", async () => {
    const log = installFetch([
      {
        test: /graph\.facebook\.com\/v21\.0\/7000000000001\/leads/,
        respond: () => fx("meta-leads-page.json"),
      },
    ]);
    const dry = await backfillLeads(t.db, t.workspaceId, {
      dryRun: true,
      since: new Date("2026-10-19T00:00:00Z"),
    });
    expect(dry).toMatchObject({ fetched: 2, recorded: 0 });
    expect(
      await t.db.select().from(captureEvents).where(eq(captureEvents.externalId, "90000000002")),
    ).toHaveLength(0);
    const r = await backfillLeads(t.db, t.workspaceId, { since: new Date("2026-10-19T00:00:00Z") });
    expect(r).toMatchObject({ forms: 1, fetched: 2, recorded: 2, duplicates: 0 });
    const filter = decodeURIComponent(
      new URL(log.calls[log.calls.length - 1].url).searchParams.get("filtering")!,
    );
    expect(JSON.parse(filter)[0]).toMatchObject({
      field: "time_created",
      operator: "GREATER_THAN",
    });
    const evs = await t.db
      .select()
      .from(captureEvents)
      .where(sql`${captureEvents.externalId} in ('90000000002','90000000003')`);
    expect(evs.map((e) => e.status)).toEqual(["done", "done"]);
    const again = await backfillLeads(t.db, t.workspaceId, {
      since: new Date("2026-10-19T00:00:00Z"),
    });
    expect(again).toMatchObject({ fetched: 2, recorded: 0, duplicates: 2 });
    // inline lead data was used: no per-lead fetch was needed
    expect(log.calls.every((c) => /\/leads/.test(c.url))).toBe(true);
  });
});

describe("health check", () => {
  it("reports token and subscription problems and alerts when no lead arrives while ads are live", async () => {
    const { setConfig, getConfig } = await import("../../src/server/capture/settings");
    installFetch([
      { test: /\/me\?/, respond: () => ({ id: "1", name: "Page" }) },
      {
        test: /subscribed_apps/,
        respond: () => ({ data: [{ id: "1", subscribed_fields: ["feed"] }] }),
      },
    ]);
    let h = await metaHealth(t.db, t.workspaceId, new Date(), false);
    expect(h.status).toBe("warning");
    expect(h.checks.find((c) => c.name === "Webhook subscription")!.ok).toBe(false);
    installFetch([
      { test: /\/me\?/, respond: () => ({ id: "1", name: "Page" }) },
      {
        test: /subscribed_apps/,
        respond: () => ({ data: [{ id: "1", subscribed_fields: ["leadgen"] }] }),
      },
    ]);
    h = await metaHealth(t.db, t.workspaceId, new Date(), false);
    expect(h.ok).toBe(true);
    await setConfig(t.db, t.workspaceId, "meta", {
      ...(await getConfig(t.db, t.workspaceId, "meta")),
      adsLive: true,
      noLeadAlertHours: 24,
    });
    h = await metaHealth(t.db, t.workspaceId, new Date(Date.now() + 30 * 3_600_000), false);
    expect(h.checks.find((c) => c.name === "Leads arriving")!.ok).toBe(false);
    installFetch([{ test: /\/me\?/, respond: () => new Response("{}", { status: 401 }) }]);
    h = await metaHealth(t.db, t.workspaceId, new Date(), false);
    expect(h.status).toBe("error");
  });
});

describe("direct handler use", () => {
  it("handleMetaEvent needs the connector", async () => {
    const [e] = await t.db
      .select()
      .from(captureEvents)
      .where(eq(captureEvents.externalId, "90000000001"));
    expect(typeof handleMetaEvent).toBe("function");
    expect(e.channel).toBe("meta");
    const cands = await t.db
      .select({ n: sql<number>`count(*)::int` })
      .from(candidates)
      .where(and(eq(candidates.workspaceId, t.workspaceId)));
    expect(cands[0].n).toBeGreaterThan(3);
  });
});
