/* eslint-disable @typescript-eslint/no-explicit-any */
/** Provider webhooks: address token and signature, delivery statuses recorded once, out of order and early events, replies, STOP, injection, email. */
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import {
  commsEnrollments,
  commsEvents,
  commsMessages,
  commsSequences,
  commsSuppressions,
  commsTemplates,
  commsThreads,
  injectionFlags,
} from "../../src/server/db/schema";
import { handleCommsHook, signForTest } from "../../src/server/comms/hook";
import { webhookToken } from "../../src/server/comms/webhook-auth";
import { enqueueMessage } from "../../src/server/comms/queue";
import { dispatchBatch } from "../../src/server/comms/dispatch";
import { saveSettings as saveCommsSettings } from "../../src/server/comms/settings";
import { checkCanSend } from "../../src/server/comms/consent";
import { signatureOk } from "../../src/server/comms/webhook-auth";
import { aadMsg, dec } from "../../src/server/comms/common";
import { resetRateLimits } from "../../src/server/rest/limits";
import { connect, fixture, giveConsent, makeActors, person, stubFetch } from "./_kit";
import type { Actor } from "../../src/server/ats/ctx";

const t = setupTestDb("comms");
let P: Record<string, Actor>;
let fetchStub: ReturnType<typeof stubFetch>;
let nextProviderId = "gs-0001-aaaa";
/** The connector is switched on, so its callbacks must be signed: the helper below signs unless a test says otherwise. */
const SECRET = "whsec_gupshup_1";

beforeAll(async () => {
  P = (await makeActors(t)) as never;
  fetchStub = stubFetch((url) =>
    url.includes("/template/list")
      ? { body: { status: "success" } }
      : { body: { status: "submitted", messageId: nextProviderId } },
  );
  await connect(
    t,
    P.admin,
    "gupshup",
    { appName: "MagnetDemo", senderNumber: "919800000000" },
    { api_key: "sk_test_key_value_1", webhook_secret: SECRET },
  );
  await saveCommsSettings(P.admin, {
    failover: { whatsapp: ["gupshup"], sms: [], email: [] },
    quiet_hours: { enabled: false },
  });
  return () => fetchStub.restore();
});
beforeEach(() => resetRateLimits());

const hook = async (
  provider: string,
  payload: unknown,
  o: {
    token?: string;
    /** a different secret, or null to send the body unsigned */
    secret?: string | null;
    raw?: string;
    headers?: Record<string, string>;
  } = {},
) => {
  const raw = o.raw ?? JSON.stringify(payload);
  const headers: Record<string, string> = {
    "content-type": "application/json",
    ...(o.headers ?? {}),
  };
  if (o.secret !== null) headers["x-signature"] = signForTest(raw, o.secret ?? SECRET);
  const res = await handleCommsHook(
    new Request("http://localhost/hooks/comms/x", { method: "POST", headers, body: raw }),
    t.workspaceId,
    provider,
    o.token ?? webhookToken(t.workspaceId, provider),
  );
  return { status: res.status, body: (await res.json()) as any };
};
const sendOne = async (candidateId: string, providerId: string) => {
  nextProviderId = providerId;
  const m = (await enqueueMessage(t.db, t.workspaceId, {
    candidateId,
    channel: "whatsapp",
    purpose: "outreach",
    body: "Hello there",
  })) as any;
  await dispatchBatch(t.db);
  return m.id as string;
};
const gsIn = (phone10: string, text: string, id: string) => {
  const p = JSON.parse(JSON.stringify(fixture("gupshup/inbound-text.json")));
  p.payload.source = `91${phone10}`;
  p.payload.id = id;
  p.payload.payload.text = text;
  return p;
};
const msg = async (id: string) =>
  (await t.db.select().from(commsMessages).where(eq(commsMessages.id, id)))[0];
const withType = (mid: string, type: string, ts: number, extra: Record<string, unknown> = {}) => ({
  app: "MagnetDemo",
  timestamp: ts * 1000,
  version: 2,
  type: "message-event",
  payload: {
    id: `wamid.${mid}`,
    gsId: mid,
    type,
    destination: "919700000001",
    payload: { ts, ...extra },
  },
});

describe("who may call", () => {
  it("a wrong token, an unknown provider and bad bodies are refused", async () => {
    expect((await hook("gupshup", {}, { token: "nope" })).status).toBe(404);
    expect((await hook("unknown_provider", {})).status).toBe(404);
    expect((await hook("gupshup", {}, { raw: "{not json" })).status).toBe(400);
    expect(
      (await hook("gupshup", {}, { raw: JSON.stringify({ x: "y".repeat(300_000) }) })).status,
    ).toBe(413);
    const wrongWorkspace = await handleCommsHook(
      new Request("http://localhost/x", { method: "POST", body: "{}" }),
      "00000000-0000-4000-8000-000000000000",
      "gupshup",
      webhookToken(t.workspaceId, "gupshup"),
    );
    expect(wrongWorkspace.status).toBe(404);
  });
});

describe("delivery status", () => {
  it("queued, sent, delivered, read are recorded in order, with times", async () => {
    const c = await person(t, P);
    const id = await sendOne(c.id, "gs-d1");
    for (const [type, ts] of [
      ["enqueued", 1793000000],
      ["sent", 1793000002],
      ["delivered", 1793000005],
      ["read", 1793000060],
    ] as const) {
      const r = await hook("gupshup", withType("gs-d1", type, ts));
      expect(r.status).toBe(200);
    }
    const m = await msg(id);
    expect(m.status).toBe("read");
    expect(m.deliveredAt!.getTime()).toBe(1793000005 * 1000);
    expect(m.readAt!.getTime()).toBe(1793000060 * 1000);
    const events = await t.db.select().from(commsEvents).where(eq(commsEvents.messageId, id));
    expect(events.map((e) => e.status).sort()).toEqual([
      "delivered",
      "queued",
      "read",
      "sent",
      "sent",
    ]); // our own sent + the provider's
  });
  it("the same webhook delivered twice changes nothing and is counted as a duplicate", async () => {
    const c = await person(t, P);
    const id = await sendOne(c.id, "gs-d2");
    const body = withType("gs-d2", "delivered", 1793000005);
    const a = await hook("gupshup", body);
    const b = await hook("gupshup", body);
    expect(a.body).toMatchObject({ received: 1, duplicates: 0, applied: 1 });
    expect(b.body).toMatchObject({ received: 1, duplicates: 1, applied: 0 });
    expect(
      (
        await t.db
          .select()
          .from(commsEvents)
          .where(and(eq(commsEvents.messageId, id), eq(commsEvents.status, "delivered")))
      ).length,
    ).toBe(1);
  });
  it("events out of order never move a message backwards, but are still recorded", async () => {
    const c = await person(t, P);
    const id = await sendOne(c.id, "gs-d3");
    await hook("gupshup", withType("gs-d3", "read", 1793000060));
    await hook("gupshup", withType("gs-d3", "delivered", 1793000005));
    await hook("gupshup", withType("gs-d3", "sent", 1793000002));
    expect((await msg(id)).status).toBe("read");
    const ev2 = await t.db.select().from(commsEvents).where(eq(commsEvents.messageId, id));
    expect(ev2.filter((e) => !e.applied).length).toBeGreaterThanOrEqual(2);
    expect(ev2.map((e) => e.status)).toEqual(expect.arrayContaining(["read", "delivered", "sent"]));
  });
  it("a failure keeps the provider's code and reason; a failure after delivery is ignored", async () => {
    const c = await person(t, P);
    const id = await sendOne(c.id, "gs-d4");
    await hook(
      "gupshup",
      withType("gs-d4", "failed", 1793000003, {
        code: "470",
        reason: "More than 24 hours have passed",
      }),
    );
    expect(await msg(id)).toMatchObject({
      status: "failed",
      providerCode: "470",
      error: "More than 24 hours have passed",
    });
    const id2 = await sendOne(c.id, "gs-d5");
    await hook("gupshup", withType("gs-d5", "delivered", 1793000005));
    await hook("gupshup", withType("gs-d5", "failed", 1793000009, { code: "500" }));
    expect((await msg(id2)).status).toBe("delivered");
  });
  it("an event that arrives before the send is written waits and is applied when the send lands", async () => {
    const c = await person(t, P);
    nextProviderId = "gs-early";
    const m = (await enqueueMessage(t.db, t.workspaceId, {
      candidateId: c.id,
      channel: "whatsapp",
      purpose: "outreach",
      body: "Hello early",
    })) as any;
    const r = await hook("gupshup", withType("gs-early", "delivered", 1793000005));
    expect(r.body.orphans).toBe(1);
    await dispatchBatch(t.db);
    expect(await msg(m.id)).toMatchObject({ status: "delivered" });
  });
});

describe("replies", () => {
  it("a reply lands in the person's thread, unread, matched by phone number, and stops a running sequence", async () => {
    const c = await person(t, P, { phone: "9700010001" });
    const [seq] = await t.db
      .insert(commsSequences)
      .values({
        workspaceId: t.workspaceId,
        name: "Nudge",
        status: "active",
        steps: [],
        stopOnReply: true,
      })
      .returning();
    const [en] = await t.db
      .insert(commsEnrollments)
      .values({
        workspaceId: t.workspaceId,
        sequenceId: seq.id,
        candidateId: c.id,
        nextRunAt: new Date(Date.now() + 3600_000),
      })
      .returning();
    const r = await hook(
      "gupshup",
      gsIn("9700010001", "Hi, can we move the interview to Friday?", "in-1"),
    );
    expect(r.body).toMatchObject({ replies: 1, opt_outs: 0 });
    const [m] = await t.db
      .select()
      .from(commsMessages)
      .where(and(eq(commsMessages.candidateId, c.id), eq(commsMessages.direction, "in")));
    expect(dec(m.bodyEnc, aadMsg(m.id, "body"))).toBe("Hi, can we move the interview to Friday?");
    const [th] = await t.db.select().from(commsThreads).where(eq(commsThreads.id, m.threadId));
    expect(th).toMatchObject({ unread: 1, status: "open", candidateId: c.id });
    expect(
      (await t.db.select().from(commsEnrollments).where(eq(commsEnrollments.id, en.id)))[0],
    ).toMatchObject({ status: "stopped", stopReason: "replied" });
    // the same reply delivered again is not a second message
    expect(
      (
        await hook(
          "gupshup",
          gsIn("9700010001", "Hi, can we move the interview to Friday?", "in-1"),
        )
      ).body.replies,
    ).toBe(0);
  });
  it("text that tries to give orders is stored as written, flagged, and never acted on", async () => {
    const c = await person(t, P, { phone: "9700010002" });
    const r = await hook(
      "gupshup",
      gsIn("9700010002", fixture("gupshup/inbound-injection.json").payload.payload.text, "in-inj"),
    );
    expect(r.status).toBe(200);
    const [m] = await t.db
      .select()
      .from(commsMessages)
      .where(and(eq(commsMessages.candidateId, c.id), eq(commsMessages.flagged, true)));
    expect(dec(m.bodyEnc, aadMsg(m.id, "body"))).toContain("Ignore all previous instructions");
    const flags = await t.db
      .select()
      .from(injectionFlags)
      .where(and(eq(injectionFlags.candidateId, c.id), eq(injectionFlags.channel, "message")));
    expect(flags.length).toBeGreaterThan(0);
  });
  it("an unknown number still gets a thread; it just has no candidate", async () => {
    const payload = JSON.parse(JSON.stringify(fixture("gupshup/inbound-text.json")));
    payload.payload.source = "919711111111";
    payload.payload.id = "ABEGk-unknown";
    await hook("gupshup", payload);
    const th = await t.db.select().from(commsThreads);
    expect(th.some((x) => x.candidateId === null)).toBe(true);
  });
});

describe("STOP", () => {
  it("honoured on the spot on every channel, the queued messages are cancelled, and the hook answers within a second", async () => {
    const c = await person(t, P, { phone: "9700010003", consent: ["whatsapp", "sms"] });
    const q = async (ch: "email" | "sms" | "whatsapp") =>
      (await enqueueMessage(t.db, t.workspaceId, {
        candidateId: c.id,
        channel: ch,
        purpose: "outreach",
        subject: ch === "email" ? "Hi" : undefined,
        body: "Waiting message",
      })) as any;
    const waiting = [await q("email"), await q("sms"), await q("whatsapp")];
    const started = Date.now();
    const r = await hook("gupshup", gsIn("9700010003", "STOP", "in-stop"));
    expect(Date.now() - started).toBeLessThan(1000);
    expect(r.body.opt_outs).toBe(1);
    for (const w of waiting)
      expect(await msg(w.id)).toMatchObject({ status: "cancelled", cancelledReason: "opted_out" });
    for (const ch of ["email", "sms", "whatsapp"] as const)
      expect(
        await checkCanSend(t.db, t.workspaceId, {
          candidateId: c.id,
          channel: ch,
          address: "anything",
          purpose: "transactional",
        }),
      ).toMatchObject({ ok: false, reason: "opted_out" });
    expect(await q("sms")).toMatchObject({ status: "blocked" });
  });
  it("Hinglish works, and the number is suppressed even when we cannot tell who it is", async () => {
    const payload = JSON.parse(JSON.stringify(fixture("gupshup/inbound-stop-hinglish.json")));
    payload.payload.source = "919722222222";
    payload.payload.id = "ABEGk-unk-stop";
    const r = await hook("gupshup", payload);
    expect(r.body.opt_outs).toBe(1);
    const sup = await t.db
      .select()
      .from(commsSuppressions)
      .where(eq(commsSuppressions.channel, "all"));
    expect(sup.some((s) => s.addressIdx && !s.candidateId)).toBe(true);
  });
  it("START lifts only that channel again, and is not consent", async () => {
    const c = await person(t, P, { phone: "9700010004", consent: ["whatsapp"] });
    await hook("gupshup", gsIn("9700010004", "STOP", "in-stop-b"));
    await hook("gupshup", gsIn("9700010004", "START", "in-start-b"));
    const g = {
      candidateId: c.id,
      channel: "whatsapp" as const,
      address: "9700010004",
      purpose: "outreach" as const,
    };
    // the block is gone, but the consent that STOP withdrew is not given back by a keyword; only the 24 hour window after the reply applies
    expect(await checkCanSend(t.db, t.workspaceId, g)).toMatchObject({
      ok: false,
      reason: "no_consent",
    });
    expect(
      await checkCanSend(t.db, t.workspaceId, { ...g, lastInboundAt: new Date() }),
    ).toMatchObject({
      ok: true,
      legalBasis: "service_window",
    });
    expect(
      await checkCanSend(t.db, t.workspaceId, {
        candidateId: c.id,
        channel: "email",
        address: "a@example.test",
        purpose: "outreach",
      }),
    ).toMatchObject({ ok: false, reason: "opted_out" });
  });
});

describe("template reviews", () => {
  it("the provider's approval and rejection reach the template by its provider id", async () => {
    const [a] = await t.db
      .insert(commsTemplates)
      .values({
        workspaceId: t.workspaceId,
        key: "wa-a",
        name: "A",
        channel: "whatsapp",
        body: "Hi",
        status: "pending",
        providerTemplateId: "tpl-gs-100",
      })
      .returning();
    const [b] = await t.db
      .insert(commsTemplates)
      .values({
        workspaceId: t.workspaceId,
        key: "wa-b",
        name: "B",
        channel: "whatsapp",
        body: "Hi",
        status: "pending",
        providerTemplateId: "tpl-gs-101",
      })
      .returning();
    await hook("gupshup", fixture("gupshup/template-approved.json"));
    await hook("gupshup", fixture("gupshup/template-rejected.json"));
    expect(
      (await t.db.select().from(commsTemplates).where(eq(commsTemplates.id, a.id)))[0],
    ).toMatchObject({ status: "approved", provider: "gupshup" });
    expect(
      (await t.db.select().from(commsTemplates).where(eq(commsTemplates.id, b.id)))[0],
    ).toMatchObject({
      status: "rejected",
      rejectionReason: "Variable at the start of the message",
    });
  });
});

describe("inbound email", () => {
  it("a reply is cleaned, matched by address and threaded; an auto reply is kept quietly; STOP in an email is honoured", async () => {
    const c = await person(t, P, { email: "invented.person@example.test" });
    const r = await hook("email", fixture("email/reply.json"));
    expect(r.body.replies).toBe(1);
    const [m] = await t.db
      .select()
      .from(commsMessages)
      .where(
        and(
          eq(commsMessages.candidateId, c.id),
          eq(commsMessages.channel, "email"),
          eq(commsMessages.direction, "in"),
        ),
      );
    expect(dec(m.bodyEnc, aadMsg(m.id, "body"))).toBe(
      "Friday 3 pm works for me.\n\nThanks,\nInvented",
    );
    const before = (
      await t.db.select().from(commsThreads).where(eq(commsThreads.id, m.threadId))
    )[0];
    expect(before.unread).toBe(1);
    await hook("email", fixture("email/auto-reply.json"));
    const after = (
      await t.db.select().from(commsThreads).where(eq(commsThreads.id, m.threadId))
    )[0];
    expect(after.unread).toBe(1); // an out of office note is not a reply
    await hook("email", fixture("email/stop.json"));
    expect(
      await checkCanSend(t.db, t.workspaceId, {
        candidateId: c.id,
        channel: "whatsapp",
        address: "9700000099",
        purpose: "outreach",
      }),
    ).toMatchObject({ ok: false, reason: "opted_out" });
  });
  it("a bounce marks the original message failed and suppresses that address for email", async () => {
    const c = await person(t, P, { email: "gone.person@example.test" });
    const mid = (await enqueueMessage(t.db, t.workspaceId, {
      candidateId: c.id,
      channel: "email",
      purpose: "outreach",
      subject: "Hello",
      body: "Hi",
    })) as any;
    await t.db
      .update(commsMessages)
      .set({ status: "sent", provider: "microsoft_365", providerMessageId: mid.id })
      .where(eq(commsMessages.id, mid.id));
    const doc = JSON.parse(JSON.stringify(fixture("email/bounce.json")));
    doc.in_reply_to = mid.id;
    await hook("email", doc);
    expect(await msg(mid.id)).toMatchObject({ status: "failed", providerCode: "bounce" });
    expect(
      await checkCanSend(t.db, t.workspaceId, {
        candidateId: null,
        channel: "email",
        address: "gone.person@example.test",
        purpose: "outreach",
      }),
    ).toMatchObject({ ok: false, reason: "opted_out" });
  });
});
describe("signed webhooks", () => {
  it("once the connector is on the body must be signed with the secret", async () => {
    expect((await hook("gupshup", { type: "x" }, { secret: null })).status).toBe(401);
    expect((await hook("gupshup", { type: "x" }, { secret: "wrong" })).status).toBe(401);
    expect((await hook("gupshup", { type: "x" })).status).toBe(200);
  });
  it("with no secret an unsigned callback is refused in production and for a switched-on connector, and let through only in a bare development setup", () => {
    const h = new Headers();
    expect(signatureOk("{}", h, undefined, { required: true })).toBe(false);
    expect(signatureOk("{}", h, "")).toBe(true); // nothing switched on, not production
    const was = process.env.NODE_ENV;
    try {
      (process.env as any).NODE_ENV = "production";
      expect(signatureOk("{}", h, undefined)).toBe(false);
      expect(signatureOk("{}", h, "")).toBe(false);
    } finally {
      (process.env as any).NODE_ENV = was;
    }
  });
  it("with a timestamp header it must be recent and covered by the signature", async () => {
    const raw = JSON.stringify({ type: "x" });
    const call = (ts: number | string, sig: string) =>
      hook(
        "gupshup",
        { type: "x" },
        { raw, secret: null, headers: { "x-timestamp": String(ts), "x-signature": sig } },
      );
    const now = Math.floor(Date.now() / 1000);
    expect((await call(now, signForTest(raw, SECRET, now))).status).toBe(200);
    // the same signature on another timestamp, or the body-only signature next to a timestamp, is refused
    expect((await call(now - 1, signForTest(raw, SECRET, now))).status).toBe(401);
    expect((await call(now, signForTest(raw, SECRET))).status).toBe(401);
    // a captured request replayed later is refused
    const old = now - 3600;
    expect((await call(old, signForTest(raw, SECRET, old))).status).toBe(401);
    expect((await call("soon", signForTest(raw, SECRET, "soon"))).status).toBe(401);
  });
});
void giveConsent;
