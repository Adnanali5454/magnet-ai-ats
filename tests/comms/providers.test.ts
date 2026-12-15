/* eslint-disable @typescript-eslint/no-explicit-any */
/** Provider adapters against recorded fixtures (no real provider is ever called), and the connectors that wire them into the sender. */
import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import { commsMessages, commsTemplates, integrationLogs } from "../../src/server/db/schema";
import {
  buildGupshupSend,
  parseGupshupWebhook,
  readGupshupSend,
} from "../../src/server/comms/providers/gupshup";
import {
  buildMsg91Send,
  parseMsg91Webhook,
  readMsg91Send,
} from "../../src/server/comms/providers/msg91";
import {
  buildGenericSend,
  parseGenericWebhook,
  readGenericSend,
} from "../../src/server/comms/providers/generic";
import {
  buildGraphSend,
  parseInboundEmail,
  readGraphSend,
  stripQuoted,
} from "../../src/server/comms/providers/email";
import { ProviderError } from "../../src/server/comms/providers/types";
import { enqueueMessage } from "../../src/server/comms/queue";
import { dispatchBatch } from "../../src/server/comms/dispatch";
import { saveSettings } from "../../src/server/comms/settings";
import { createTemplate } from "../../src/server/comms/templates";
import { connect, fixture, giveConsent, makeActors, person, stubFetch } from "./_kit";
import type { Actor } from "../../src/server/ats/ctx";

const t = setupTestDb("comms");
let P: Record<string, Actor>;
beforeAll(async () => {
  P = (await makeActors(t)) as never;
});

describe("Gupshup", () => {
  const cfg = { appName: "MagnetDemo", senderNumber: "919800000000" };
  it("builds a template message and a session message", () => {
    const tpl = buildGupshupSend(cfg, "KEY", "+919700000001", "ignored", {
      clientRef: "r1",
      providerTemplateId: "tpl-1",
      vars: ["Asha", "Backend Engineer"],
    });
    expect(tpl.url).toBe("https://api.gupshup.io/wa/api/v1/template/msg");
    expect((tpl.init.headers as any).apikey).toBe("KEY");
    const f = new URLSearchParams(tpl.init.body as string);
    expect(f.get("destination")).toBe("919700000001");
    expect(f.get("source")).toBe("919800000000");
    expect(JSON.parse(f.get("template")!)).toEqual({
      id: "tpl-1",
      params: ["Asha", "Backend Engineer"],
    });
    const ses = buildGupshupSend(cfg, "KEY", "+919700000001", "Hello", { clientRef: "r1" });
    expect(ses.url).toBe("https://api.gupshup.io/wa/api/v1/msg");
    expect(JSON.parse(new URLSearchParams(ses.init.body as string).get("message")!)).toEqual({
      type: "text",
      text: "Hello",
    });
  });
  it("needs the app name and sender number", () => {
    expect(() => buildGupshupSend({}, "KEY", "1", "x", { clientRef: "r" })).toThrow(ProviderError);
  });
  it("reads the answers: accepted, refused, and server errors that are worth another try", () => {
    expect(
      readGupshupSend(200, JSON.stringify(fixture("gupshup/send-template.response.json"))),
    ).toEqual({ providerMessageId: "gs-0001-aaaa" });
    expect(() =>
      readGupshupSend(200, JSON.stringify(fixture("gupshup/send-error.response.json"))),
    ).toThrowError(/Template not approved/);
    try {
      readGupshupSend(503, "busy");
    } catch (e: any) {
      expect(e.permanent).toBe(false);
    }
    try {
      readGupshupSend(401, "{}");
    } catch (e: any) {
      expect(e.permanent).toBe(true);
    }
  });
  it("reads every kind of callback", () => {
    const e = (n: string) => parseGupshupWebhook(fixture(`gupshup/${n}.json`)).events[0];
    expect(e("event-enqueued")).toMatchObject({
      status: "queued",
      providerMessageId: "gs-0001-aaaa",
    });
    expect(e("event-sent").status).toBe("sent");
    expect(e("event-delivered").status).toBe("delivered");
    expect(e("event-read").status).toBe("read");
    expect(e("event-failed")).toMatchObject({ status: "failed", code: "470" });
    expect(
      new Set(
        ["enqueued", "sent", "delivered", "read", "failed"].map((n) => e(`event-${n}`).eventId),
      ).size,
    ).toBe(5);
    const inb = parseGupshupWebhook(fixture("gupshup/inbound-text.json")).inbound[0];
    expect(inb).toMatchObject({
      channel: "whatsapp",
      from: "919700000001",
      text: "Hi, can we move the interview to Friday?",
    });
    expect(parseGupshupWebhook(fixture("gupshup/template-approved.json")).templates[0]).toEqual({
      providerTemplateId: "tpl-gs-100",
      status: "approved",
      reason: null,
    });
    expect(parseGupshupWebhook({ type: "something-else" })).toEqual({
      events: [],
      inbound: [],
      templates: [],
    });
  });
});

describe("MSG91", () => {
  it("builds a DLT flow SMS and a WhatsApp template message", () => {
    const sms = buildMsg91Send({ senderId: "MAGNET" }, "AK", "sms", "+919700000002", "x", {
      clientRef: "r",
      providerTemplateId: "dlt-1",
      vars: ["Asha", "3 pm"],
    });
    expect(sms.url).toBe("https://control.msg91.com/api/v5/flow/");
    expect((sms.init.headers as any).authkey).toBe("AK");
    expect(JSON.parse(sms.init.body as string)).toMatchObject({
      template_id: "dlt-1",
      sender: "MAGNET",
      recipients: [{ mobiles: "919700000002", VAR1: "Asha", VAR2: "3 pm" }],
    });
    expect(() => buildMsg91Send({}, "AK", "sms", "1", "x", { clientRef: "r" })).toThrowError(/DLT/);
    const wa = buildMsg91Send(
      { whatsappNumber: "919800000001", whatsappNamespace: "ns" },
      "AK",
      "whatsapp",
      "+919700000002",
      "x",
      {
        clientRef: "r",
        providerTemplateId: "tpl",
        templateName: "interview_invite",
        language: "hi",
        vars: ["Asha"],
      },
    );
    expect(JSON.parse(wa.init.body as string).payload.template).toMatchObject({
      name: "interview_invite",
      language: { code: "hi" },
      namespace: "ns",
      to_and_components: [
        { to: ["919700000002"], components: { body_1: { type: "text", value: "Asha" } } },
      ],
    });
  });
  it("reads answers and delivery reports", () => {
    expect(readMsg91Send(200, JSON.stringify(fixture("msg91/sms-flow.response.json")))).toEqual({
      providerMessageId: "3a4b5c6d7e8f9a0b1c2d3e4f",
    });
    expect(readMsg91Send(200, JSON.stringify(fixture("msg91/wa-send.response.json")))).toEqual({
      providerMessageId: "wa-req-0001",
    });
    expect(() =>
      readMsg91Send(200, JSON.stringify(fixture("msg91/sms-error.response.json"))),
    ).toThrowError(/Template ID is invalid/);
    expect(parseMsg91Webhook(fixture("msg91/dlr-delivered.json")).events[0]).toMatchObject({
      status: "delivered",
      providerMessageId: "3a4b5c6d7e8f9a0b1c2d3e4f",
    });
    expect(parseMsg91Webhook(fixture("msg91/dlr-failed.json")).events[0]).toMatchObject({
      status: "failed",
      code: "2",
    });
    expect(parseMsg91Webhook(fixture("msg91/wa-inbound.json")).inbound[0]).toMatchObject({
      from: "919700000002",
      text: "Thanks, I will be there",
    });
  });
});

describe("Spur and Sigmo (plain JSON envelope until their real shapes are known)", () => {
  it("builds, reads and parses", () => {
    const b = buildGenericSend(
      "https://api.spur.example.test/",
      "/v1/send",
      "K",
      "whatsapp",
      "+919700000003",
      "Hi",
      { clientRef: "r9" },
    );
    expect(b.url).toBe("https://api.spur.example.test/v1/send");
    expect(JSON.parse(b.init.body as string)).toMatchObject({
      to: "+919700000003",
      reference: "r9",
      channel: "whatsapp",
    });
    expect(() =>
      buildGenericSend(undefined, undefined, "K", "sms", "1", "x", { clientRef: "r" }),
    ).toThrow(ProviderError);
    expect(readGenericSend(200, JSON.stringify(fixture("generic/send.response.json")))).toEqual({
      providerMessageId: "gen-0001",
    });
    const w = parseGenericWebhook(fixture("generic/webhook.json"));
    expect(w.events.map((e) => e.status)).toEqual(["delivered", "read"]);
    expect(w.inbound[0]).toMatchObject({ from: "919700000003", text: "Yes please" });
  });
});

describe("email", () => {
  it("builds a Graph sendMail call that carries our reference", () => {
    const b = buildGraphSend(
      "jobs@example.test",
      "TOKEN",
      "invented.person@example.test",
      "Hello",
      "Body",
      "ref-1",
    );
    expect(b.url).toBe("https://graph.microsoft.com/v1.0/users/jobs%40example.test/sendMail");
    expect(JSON.parse(b.init.body as string).message.internetMessageHeaders).toEqual([
      { name: "X-Magnet-Ref", value: "ref-1" },
    ]);
    expect(readGraphSend(202, "", "ref-1")).toEqual({ providerMessageId: "ref-1" });
    expect(() =>
      readGraphSend(
        403,
        JSON.stringify({ error: { code: "ErrorAccessDenied", message: "Access is denied" } }),
        "x",
      ),
    ).toThrowError(/Access is denied/);
  });
  it("keeps what the person typed and drops quoted history and signatures", () => {
    const r = parseInboundEmail(fixture("email/reply.json")).inbound[0];
    expect(r.text).toBe("Friday 3 pm works for me.\n\nThanks,\nInvented");
    expect(r).toMatchObject({
      channel: "email",
      from: "invented.person@example.test",
      kind: "message",
    });
    expect(parseInboundEmail(fixture("email/reply-signature.json")).inbound[0].text).toBe(
      "Sounds good.",
    );
    expect(stripQuoted("Yes\n\n-----Original Message-----\nFrom: x\nNo")).toBe("Yes");
    expect(stripQuoted("Line one\n> quoted\nline two")).toBe("Line one");
  });
  it("tells auto replies and bounces from answers", () => {
    expect(parseInboundEmail(fixture("email/auto-reply.json")).inbound[0].kind).toBe("auto_reply");
    expect(parseInboundEmail(fixture("email/bounce.json")).inbound[0].kind).toBe("bounce");
  });
});

describe("the connectors in the sender", () => {
  it("Gupshup: an approved template goes out through the real adapter, the key is in the header and never in the logs", async () => {
    const s = stubFetch((url) =>
      url.includes("template/list")
        ? { body: { status: "success", templates: [] } }
        : { body: fixture("gupshup/send-template.response.json") },
    );
    try {
      await connect(
        t,
        P.admin,
        "gupshup",
        { appName: "MagnetDemo", senderNumber: "919800000000" },
        { api_key: "sk_gupshup_secret_123" },
      );
      await saveSettings(P.admin, {
        failover: { whatsapp: ["gupshup"] },
        quiet_hours: { enabled: false },
      });
      const tpl = (await createTemplate(P.recruiter, {
        key: "invite",
        name: "Invite",
        channel: "whatsapp",
        language: "en",
        category: "utility",
        body: "Hi {{candidate.first_name}}, we would like to talk about {{job.title}}.",
      } as any)) as any;
      await t.db
        .update(commsTemplates)
        .set({ status: "approved", providerTemplateId: "tpl-gs-100", provider: "gupshup" })
        .where(eq(commsTemplates.id, tpl.id));
      const c = await person(t, P);
      await giveConsent(t, c.id, "whatsapp");
      const m = (await enqueueMessage(t.db, t.workspaceId, {
        candidateId: c.id,
        channel: "whatsapp",
        purpose: "outreach",
        body: "Hi Hub, we would like to talk about the role.",
        templateId: tpl.id,
        vars: ["Hub", "the role"],
      })) as any;
      s.calls.length = 0;
      await dispatchBatch(t.db);
      const [r] = await t.db.select().from(commsMessages).where(eq(commsMessages.id, m.id));
      expect(r).toMatchObject({
        status: "sent",
        provider: "gupshup",
        providerMessageId: "gs-0001-aaaa",
      });
      const call = s.calls.find((x) => x.url.includes("/template/msg"))!;
      expect((call.init.headers as any).apikey).toBe("sk_gupshup_secret_123");
      expect(JSON.parse(new URLSearchParams(call.init.body as string).get("template")!)).toEqual({
        id: "tpl-gs-100",
        params: ["Hub", "the role"],
      });
      const logs = await t.db
        .select()
        .from(integrationLogs)
        .where(eq(integrationLogs.connectorType, "gupshup"));
      expect(logs.length).toBeGreaterThan(0);
      expect(JSON.stringify(logs)).not.toContain("sk_gupshup_secret_123");
    } finally {
      s.restore();
    }
  });
  it("a refused template is a permanent failure on that provider and the next provider is tried", async () => {
    const s = stubFetch((url) => {
      if (url.includes("gupshup")) return { body: fixture("gupshup/send-error.response.json") };
      if (url.includes("msg91")) return { body: fixture("msg91/wa-send.response.json") };
      return { body: {} };
    });
    try {
      await connect(
        t,
        P.admin,
        "msg91",
        { whatsappNumber: "919800000001" },
        { authkey: "msg91_key_secret_9" },
      );
      await saveSettings(P.admin, {
        failover: { whatsapp: ["gupshup", "msg91"] },
        quiet_hours: { enabled: false },
      });
      const c = await person(t, P);
      await giveConsent(t, c.id, "whatsapp");
      const m = (await enqueueMessage(t.db, t.workspaceId, {
        candidateId: c.id,
        channel: "whatsapp",
        purpose: "outreach",
        body: "Hello",
      })) as any;
      await dispatchBatch(t.db);
      const [r] = await t.db.select().from(commsMessages).where(eq(commsMessages.id, m.id));
      expect(r).toMatchObject({
        status: "sent",
        provider: "msg91",
        providerMessageId: "wa-req-0001",
      });
    } finally {
      s.restore();
    }
  });
});
