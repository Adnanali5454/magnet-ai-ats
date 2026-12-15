/* eslint-disable @typescript-eslint/no-explicit-any */
/** Regression tests for the Phase 5 part B review findings (docs/CAPTURE.md "Review fixes"). */
import { and, eq, sql } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { setupTestDb } from "../helpers/setup-test-db";
import {
  applications,
  captureDrafts,
  captureEvents,
  commsSuppressions,
  candidates,
  intakeItems,
  integrationLogs,
} from "../../src/server/db/schema";
import { buildContext, connectorDetail } from "../../src/server/connectors/instance";
import { LOG_RETENTION_DAYS, purgeIntegrationLogs } from "../../src/server/connectors/log-bodies";
import { integrationLogsPurge } from "../../src/server/queue/jobs/integrations";
import {
  handleMailEvent,
  pollMailbox,
  setMailboxAdapter,
} from "../../src/server/capture/mailbox/ingest";
import { senderAuthenticated } from "../../src/server/capture/mailbox/parse";
import type {
  MailAttachment,
  MailMessage,
  MailboxAdapter,
} from "../../src/server/capture/mailbox/types";
import { getState, setConfig } from "../../src/server/capture/settings";
import { receiveMetaWebhook } from "../../src/server/capture/meta";
import { handleCaptureHook } from "../../src/server/capture/http";
import { setMediaFetcher } from "../../src/server/capture/whatsapp";
import { overrideHandler, processEvent, sweepDue } from "../../src/server/capture/process";
import { recordEvent } from "../../src/server/capture/ledger";
import { channelSummaries } from "../../src/server/capture/health";
import { commitPaste, findEmails, parsePaste } from "../../src/server/capture/paste";
import { captureLinkedinComments } from "../../src/server/capture/linkedin";
import {
  createSync,
  resetSheetAdapters,
  runSync,
  setSheetAdapter,
} from "../../src/server/capture/sheets";
import { safeCell } from "../../src/server/capture/common";
import { createDraft, decideDraft } from "../../src/server/capture/drafts";
import { isSuppressed, suppress } from "../../src/server/capture/suppression";
import { detectIntent } from "../../src/server/comms/intent";
import { addressIdx } from "../../src/server/comms/common";
import { enablePush, eventDetail, listEvents } from "../../src/server/capture/service";
import { setBlindMode } from "../../src/server/screening/blind";
import { sentCandidateMessages } from "../../src/server/messaging/candidate-message";
import {
  enableConnector,
  fx,
  installFetch,
  promptSent,
  ready,
  RESUME,
  sign,
  type Ready,
} from "./_kit";

const t = setupTestDb("capture");
let R: Ready;
const AUTHED = { "authentication-results": "mx.example.test; spf=pass; dkim=pass; dmarc=pass" };
const CFG = {
  provider: "microsoft",
  mailbox: "jobs@careers.example.test",
  aliasPrefix: "jobs",
  aliasDomain: "careers.example.test",
  staffDomains: ["staff.example.test"],
  maxPerSenderPerHour: 50,
  maxPerHour: 5000,
  maxPerDomainPerHour: 500,
};

beforeAll(async () => {
  R = await ready(t);
  await enableConnector(t, "gupshup", {
    config: { appName: "MagnetApp" },
    credentials: {
      api_key: "gs-key-0123456789",
      inbound_token: "inbound-token-for-tests-0123456789",
    },
  });
  await setConfig(t.db, t.workspaceId, "mailbox", { ...CFG, defaultJobId: R.job.id });
});
afterEach(() => {
  setMailboxAdapter(null);
  setMediaFetcher(null);
  resetSheetAdapters();
  overrideHandler("meta", null);
  overrideHandler("paste", null);
  vi.unstubAllGlobals();
});

// ---- an in-memory mailbox ---------------------------------------------------------------------------------------------------------
let seq = 0;
type Mail = MailMessage & { atts: { att: MailAttachment; bytes: Buffer }[] };
function mail(over: Partial<MailMessage> & { cv?: [string, string, string?] } = {}): Mail {
  const n = ++seq;
  const { cv, ...rest } = over;
  const atts = cv
    ? [
        {
          att: {
            id: `a${n}`,
            name: "cv.txt",
            contentType: "text/plain",
            size: 400,
            inline: false,
          },
          bytes: RESUME(cv[0], cv[1], cv[2] ?? `v${n}`),
        },
      ]
    : [];
  return {
    id: `rf${n}`,
    messageId: `<rf${n}@mail.example.test>`,
    threadId: `rth${n}`,
    receivedAt: new Date(Date.now() - 1000),
    subject: "Application",
    from: { name: "Some Person", email: `some.person${n}@example.test` },
    to: [{ email: "jobs@careers.example.test" }],
    cc: [],
    headers: {},
    bodyText: "Hello, my CV is attached.",
    attachments: atts.map((a) => a.att),
    ...rest,
    atts,
  } as Mail;
}
const adapter = (ms: Mail[]): MailboxAdapter => ({
  provider: "microsoft",
  address: "jobs@careers.example.test",
  async list() {
    return ms.map((m) => ({
      id: m.id,
      messageId: m.messageId,
      threadId: m.threadId,
      receivedAt: m.receivedAt,
    }));
  },
  async get(id) {
    return ms.find((m) => m.id === id) ?? null;
  },
  async attachment(mid, aid) {
    return new Uint8Array(ms.find((m) => m.id === mid)!.atts.find((a) => a.att.id === aid)!.bytes);
  },
  async mark() {},
  async health() {
    return { ok: true, message: "ok" };
  },
});
const run = async (...ms: Mail[]) => {
  setMailboxAdapter(adapter(ms));
  await pollMailbox(t.db, t.workspaceId);
  const out = [];
  for (const m of ms)
    out.push(
      (
        await t.db
          .select()
          .from(captureEvents)
          .where(eq(captureEvents.externalId, `mid:${m.messageId}`))
      )[0],
    );
  return out;
};

// 1 -------------------------------------------------------------------------------------------------------------------------------
describe("1. integration logs keep no bodies of capture calls", () => {
  it("logs status and size only for capture connectors, and the explicit option wins both ways", async () => {
    installFetch([
      {
        test: /graph\.facebook\.com\/v21\.0\/lead-1/,
        respond: () => ({ field_data: [{ name: "email", values: ["lead.person@example.test"] }] }),
      },
    ]);
    const ctx = await buildContext(t.db, t.workspaceId, "meta");
    await ctx.fetch("https://graph.facebook.com/v21.0/lead-1", {}, { action: "lead_fetch" });
    await ctx.fetch(
      "https://graph.facebook.com/v21.0/lead-1",
      { method: "POST", body: JSON.stringify({ note: "visible-note-body" }) },
      { action: "lead_visible", noBody: false },
    );
    const rows = await t.db
      .select()
      .from(integrationLogs)
      .where(eq(integrationLogs.connectorType, "meta"));
    const hidden = rows.find((r) => r.action === "lead_fetch")!;
    expect(hidden.responseStatus).toBe(200);
    expect(hidden.responseBody).toMatch(/^\[body not logged, \d+ chars\]$/);
    expect(JSON.stringify(rows.filter((r) => r.action === "lead_fetch"))).not.toContain(
      "lead.person",
    );
    expect(rows.find((r) => r.action === "lead_visible")!.requestBody).toContain(
      "visible-note-body",
    );
  });
  it("the connector detail view redacts bodies written before the rule", async () => {
    await t.db.insert(integrationLogs).values({
      workspaceId: t.workspaceId,
      connectorType: "meta",
      action: "old_call",
      responseStatus: 200,
      responseBody: '{"field_data":[{"values":["old.person@example.test"]}]}',
      requestBody: "old.person@example.test",
    });
    const d = await connectorDetail(t.db, t.workspaceId, "meta");
    const old = d.logs.find((l: any) => l.action === "old_call")!;
    expect(old.responseBody).toMatch(/not logged/);
    expect(JSON.stringify(d.logs)).not.toContain("old.person");
  });
  it("a daily job deletes logs older than the retention window", async () => {
    await t.db.insert(integrationLogs).values([
      {
        workspaceId: t.workspaceId,
        connectorType: "meta",
        action: "ancient",
        createdAt: new Date(Date.now() - (LOG_RETENTION_DAYS + 5) * 86_400_000),
      },
      { workspaceId: t.workspaceId, connectorType: "meta", action: "fresh" },
    ]);
    expect(await purgeIntegrationLogs(t.db)).toBeGreaterThanOrEqual(1);
    const left = await t.db
      .select()
      .from(integrationLogs)
      .where(eq(integrationLogs.connectorType, "meta"));
    expect(left.some((r) => r.action === "ancient")).toBe(false);
    expect(left.some((r) => r.action === "fresh")).toBe(true);
    expect(integrationLogsPurge.schedule?.cron).toBeTruthy();
  });
});

// 2, 3 -----------------------------------------------------------------------------------------------------------------------------
describe("2 and 3. mail trust comes from authentication, not from the From header", () => {
  it("reads dmarc=pass or the provider's proof, nothing else", () => {
    const m = (headers: Record<string, string>, extra: Partial<MailMessage> = {}) =>
      mail({ headers, ...extra });
    expect(senderAuthenticated(m(AUTHED))).toBe(true);
    expect(senderAuthenticated(m({ "authentication-results": "dmarc=fail" }))).toBe(false);
    expect(senderAuthenticated(m({}))).toBe(false);
    expect(senderAuthenticated(m({}, { senderAuthenticated: true }))).toBe(true);
    expect(senderAuthenticated(m(AUTHED, { senderAuthenticated: false }))).toBe(false);
  });
  it("mail that claims a staff address without authentication is an outside candidate, not a forward", async () => {
    const fake = mail({
      from: { name: "Sam Staff", email: "sam@staff.example.test" },
      bodyText:
        "Hi\n\n---------- Forwarded message ----------\nFrom: Real Victim <real.victim@example.test>\n",
      cv: ["Forged Forward", "forged.forward@example.test"],
    });
    const [e] = await run(fake);
    expect(e.status).toBe("done");
    expect((e.result as any).forwarded_by).toBeNull();
    expect((e.result as any).authenticated).toBe(false);
    expect((e.result as any).note).toMatch(/claims to be staff/);
    const [c] = await t.db.select().from(candidates).where(eq(candidates.id, e.candidateId!));
    expect(c.submittedBy).toBeNull();
  });
  it("an unauthenticated mail never attaches to an existing person by e-mail: a person decides", async () => {
    const [first] = await run(
      mail({
        headers: AUTHED,
        cv: ["Dora Match", "dora.match@example.test"],
        from: { email: "dora@example.test" },
      }),
    );
    expect(first.status).toBe("done");
    const [dora] = await t.db
      .select()
      .from(candidates)
      .where(eq(candidates.fullName, "Dora Match"));
    const apps = async () =>
      (await t.db.select().from(applications).where(eq(applications.candidateId, dora.id))).length;
    const before = await apps();
    const [spoof] = await run(
      mail({
        cv: ["Dora Match", "dora.match@example.test", "attacker file"],
        from: { email: "attacker@evil.example.test" },
      }),
    );
    expect(spoof.status).toBe("skipped");
    expect((spoof.result as any).needs_review).toBe(true);
    expect(spoof.lastError ?? (spoof.result as any).reason).toMatch(/could not be verified/);
    expect(await apps()).toBe(before); // nothing was added to Dora
    const item = (
      await t.db
        .select()
        .from(intakeItems)
        .where(eq(intakeItems.id, (spoof.result as any).intake_item_ids[0]))
    )[0];
    expect(item.status).toBe("needs_review");
    expect(item.candidateId).toBeNull();
    // the same mail with proof of the sender attaches as before
    const [ok] = await run(
      mail({
        headers: AUTHED,
        cv: ["Dora Match", "dora.match@example.test", "genuine second file"],
        from: { email: "dora@example.test" },
      }),
    );
    expect(["done", "duplicate"]).toContain(ok.status);
    expect(ok.candidateId).toBe(dora.id);
  });
  it("a global hourly cap holds the flood back and alerts once", async () => {
    await setConfig(t.db, t.workspaceId, "mailbox", {
      ...CFG,
      maxPerHour: 10,
      defaultJobId: R.job.id,
    });
    const hourAgo = await t.db
      .select({ n: sql<number>`count(*)::int` })
      .from(captureEvents)
      .where(
        sql`${captureEvents.channel} = 'mailbox' and ${captureEvents.receivedAt} > now() - interval '1 hour' and ${captureEvents.result}->>'sender_hash' is not null`,
      );
    const room = Math.max(0, 10 - hourAgo[0].n);
    const flood = Array.from({ length: room + 3 }, (_, i) =>
      mail({
        headers: AUTHED,
        cv: [`Flood Person ${i}`, `flood.person${i}@d${i}.example.test`],
        from: { email: `f${i}@d${i}.example.test` },
      }),
    );
    const evs = await run(...flood);
    const held = evs.filter((e) => /reached the mailbox/.test(String((e.result as any)?.reason)));
    expect(held.length).toBeGreaterThanOrEqual(3);
    expect((await getState(t.db, t.workspaceId, "mailbox")).throttleAlertAt_global).toBeTruthy();
    await setConfig(t.db, t.workspaceId, "mailbox", { ...CFG, defaultJobId: R.job.id });
  });
  it("a per-domain cap holds a domain back, but free mail providers are exempt", async () => {
    await setConfig(t.db, t.workspaceId, "mailbox", {
      ...CFG,
      maxPerDomainPerHour: 2,
      defaultJobId: R.job.id,
    });
    const corp = Array.from({ length: 4 }, (_, i) =>
      mail({
        headers: AUTHED,
        cv: [`Corp Person ${i}`, `corp.person${i}@corp.example.test`],
        from: { email: `p${i}@corp.example.test` },
      }),
    );
    const evs = await run(...corp);
    expect(
      evs.filter((e) => /from corp\.example\.test/.test(String((e.result as any)?.reason))),
    ).toHaveLength(2);
    expect((await getState(t.db, t.workspaceId, "mailbox")).throttleAlertAt_domain).toBeTruthy();
    const free = Array.from({ length: 4 }, (_, i) =>
      mail({
        headers: AUTHED,
        cv: [`Free Person ${i}`, `free.person${i}@example.test`],
        from: { email: `free.p${i}@gmail.com` },
      }),
    );
    const f = await run(...free);
    expect(f.every((e) => e.status === "done")).toBe(true);
    await setConfig(t.db, t.workspaceId, "mailbox", { ...CFG, defaultJobId: R.job.id });
  });
});

// 4 -------------------------------------------------------------------------------------------------------------------------------
describe("4. the channel switch and the connector switch are honoured everywhere", () => {
  it("Meta: a switched-off channel refuses the webhook; events recorded earlier are parked, then run when it is on again", async () => {
    const raw = JSON.stringify(
      (() => {
        const b = fx("meta-webhook.json");
        b.entry[0].changes[0].value = {
          ...b.entry[0].changes[0].value,
          leadgen_id: "off-1",
          form_id: R.formId,
        };
        return b;
      })(),
    );
    const before = (
      await t.db.select().from(captureEvents).where(eq(captureEvents.channel, "meta"))
    ).length;
    await setConfig(t.db, t.workspaceId, "meta", { defaultJobId: R.job.id, forms: {} }, false);
    const r = await receiveMetaWebhook(
      t.db,
      t.workspaceId,
      raw,
      new Headers({ "x-hub-signature-256": sign(raw) }),
    );
    expect(r.status).toBe(503);
    expect(
      (await t.db.select().from(captureEvents).where(eq(captureEvents.channel, "meta"))).length,
    ).toBe(before);
    // an event recorded before the switch-off
    overrideHandler("meta", async () => ({ status: "done", result: {} }));
    const rec = await recordEvent(t.db, {
      workspaceId: t.workspaceId,
      channel: "meta",
      externalId: "parked-1",
      payload: {},
    });
    expect((await processEvent(t.db, rec.id)).status).toBe("parked");
    const row = async () =>
      (await t.db.select().from(captureEvents).where(eq(captureEvents.id, rec.id)))[0];
    expect((await row()).status).toBe("parked");
    // the dashboard says the same
    const s = (await channelSummaries(t.db, t.workspaceId)).find((c) => c.channel === "meta")!;
    expect(s).toMatchObject({ status: "off", accepting: false });
    expect(s.counts_24h.parked).toBeGreaterThanOrEqual(1);
    await sweepDue(t.db);
    expect((await row()).status).toBe("parked"); // still off
    await setConfig(t.db, t.workspaceId, "meta", { defaultJobId: R.job.id, forms: {} }, true);
    await sweepDue(t.db);
    expect((await row()).status).toBe("done");
  });
  it("Meta: a switched-off connector counts as off too", async () => {
    const { setEnabled } = await import("../../src/server/connectors/instance");
    await setEnabled(t.db, t.workspaceId, "meta", false, { userId: null, label: "test" });
    const rec = await recordEvent(t.db, {
      workspaceId: t.workspaceId,
      channel: "meta",
      externalId: "parked-2",
      payload: {},
    });
    overrideHandler("meta", async () => ({ status: "done", result: {} }));
    expect((await processEvent(t.db, rec.id)).status).toBe("parked");
    await setEnabled(t.db, t.workspaceId, "meta", true, { userId: null, label: "test" });
    await sweepDue(t.db);
    expect(
      (await t.db.select().from(captureEvents).where(eq(captureEvents.id, rec.id)))[0].status,
    ).toBe("done");
  });
  it("WhatsApp: a message that arrives while the channel is off is parked, not processed", async () => {
    await setConfig(t.db, t.workspaceId, "whatsapp", {}, false);
    const b = fx("gupshup-text.json");
    b.payload.id = "OFF-TXT";
    const res = await handleCaptureHook(
      new Request(
        "http://localhost/api/hooks/capture/whatsapp?token=inbound-token-for-tests-0123456789",
        {
          method: "POST",
          body: JSON.stringify(b),
        },
      ),
      "whatsapp",
    );
    expect(res.status).toBe(200);
    const e = (
      await t.db.select().from(captureEvents).where(eq(captureEvents.externalId, "OFF-TXT"))
    )[0];
    expect(e.status).toBe("parked");
    expect(
      await t.db.select().from(captureDrafts).where(eq(captureDrafts.eventId, e.id)),
    ).toHaveLength(0);
    await setConfig(t.db, t.workspaceId, "whatsapp", {}, true);
  });
  it("paste, LinkedIn paste, sheets and the mailbox poll all refuse while switched off", async () => {
    await setConfig(t.db, t.workspaceId, "paste", {}, false);
    await expect(
      commitPaste(
        R.P.recruiter,
        { text: "Off Person, off.person@example.test", source: "paste", consentConfirmed: true },
        false,
        { viaSession: true },
      ),
    ).rejects.toThrow(/switched off/);
    await setConfig(t.db, t.workspaceId, "paste", {}, true);

    await setConfig(t.db, t.workspaceId, "linkedin", {}, false);
    await expect(
      captureLinkedinComments(t.db, t.workspaceId, [{ id: "c1", text: "me@example.test" }], {
        jobId: null,
        via: "paste",
      }),
    ).rejects.toThrow(/switched off/);
    await setConfig(t.db, t.workspaceId, "linkedin", {}, true);

    setSheetAdapter("google_sheets", {
      provider: "google_sheets",
      read: async () => [["Name"]],
      write: async () => {},
    } as any);
    const sync = (await createSync(R.P.recruiter, {
      provider: "google_sheets",
      name: "Off sync",
      sheet_ref: "s-off",
      direction: "import",
      dry_run: false,
    })) as any;
    await setConfig(t.db, t.workspaceId, "sheets", {}, false);
    await expect(runSync(t.db, t.workspaceId, sync.id)).rejects.toThrow(/switched off/);
    await setConfig(t.db, t.workspaceId, "sheets", {}, true);

    await setConfig(t.db, t.workspaceId, "mailbox", { ...CFG, defaultJobId: R.job.id }, false);
    setMailboxAdapter(adapter([mail({ cv: ["Never Read", "never.read@example.test"] })]));
    expect(await pollMailbox(t.db, t.workspaceId)).toMatchObject({ listed: 0, recorded: 0 });
    await setConfig(t.db, t.workspaceId, "mailbox", { ...CFG, defaultJobId: R.job.id }, true);
  });
});

// 5 -------------------------------------------------------------------------------------------------------------------------------
describe("5. WhatsApp consent and opt-out", () => {
  const hook = (b: unknown) =>
    handleCaptureHook(
      new Request(
        "http://localhost/api/hooks/capture/whatsapp?token=inbound-token-for-tests-0123456789",
        {
          method: "POST",
          body: JSON.stringify(b),
        },
      ),
      "whatsapp",
    );
  const text = (id: string, phone: string, body: string) => {
    const b = fx("gupshup-text.json");
    b.payload.id = id;
    b.payload.source = phone;
    b.payload.sender = { ...b.payload.sender, phone };
    b.payload.payload = { text: body };
    return b;
  };
  const file = (id: string, phone: string, name: string) => {
    const b = fx("gupshup-file.json");
    b.payload.id = id;
    b.payload.source = phone;
    b.payload.sender = { ...b.payload.sender, phone, name };
    b.payload.payload.caption = "";
    return b;
  };
  const ev = async (id: string) =>
    (await t.db.select().from(captureEvents).where(eq(captureEvents.externalId, id)))[0];
  const draftsFor = async (eventId: string) =>
    t.db.select().from(captureDrafts).where(eq(captureDrafts.eventId, eventId));

  it("a CV before any consent prompt was sent is not read; after the prompt it is", async () => {
    let downloads = 0;
    setMediaFetcher(async () => {
      downloads++;
      return {
        status: 200,
        bytes: new Uint8Array(RESUME("Consent Cara", "consent.cara@example.test")),
      };
    });
    await hook(file("C1", "919876500201", "Consent Cara"));
    const e1 = await ev("C1");
    expect(e1.status).toBe("skipped");
    expect((e1.result as any).awaiting_consent).toBe(true);
    expect(downloads).toBe(0);
    expect(
      await t.db.select().from(candidates).where(eq(candidates.fullName, "Consent Cara")),
    ).toHaveLength(0);
    expect((await draftsFor(e1.id))[0].templateKey).toBe("whatsapp_cv_prompt");
    // a prompt that was only drafted, never sent, is no consent either
    await hook(file("C2", "919876500201", "Consent Cara"));
    expect((await ev("C2")).status).toBe("skipped");
    await promptSent(t, "919876500201");
    await hook(file("C3", "919876500201", "Consent Cara"));
    expect((await ev("C3")).status).toBe("done");
    expect(downloads).toBe(1);
  });
  it("STOP, UNSUBSCRIBE and the Hindi or Hinglish ways of saying it opt the number out, and no draft is made", async () => {
    for (const s of [
      "STOP",
      "Unsubscribe",
      "stop all",
      "mujhe message mat bhejo",
      "band karo",
      "नहीं चाहिए",
      "कृपया संदेश बंद करो",
      "do not contact me",
    ])
      expect(detectIntent(s)?.kind, s).toBe("stop");
    for (const s of [
      "Hi, are you hiring?",
      "I will start on Monday",
      "CV for JOB-0001",
      "Please send me the details of the stop at the office on Monday morning for the interview",
    ])
      expect(detectIntent(s)?.kind, s).not.toBe("stop");
    expect(detectIntent("START")?.kind).toBe("start");

    const phone = "919876500202";
    const before = (await t.db.select().from(captureDrafts)).length;
    await hook(text("S1", phone, "STOP"));
    const e = await ev("S1");
    expect(e.status).toBe("skipped");
    expect((e.result as any).opted_out).toBe(true);
    expect(await draftsFor(e.id)).toHaveLength(0);
    expect((await t.db.select().from(captureDrafts)).length).toBe(before); // no new CV request
    expect(await isSuppressed(t.db, t.workspaceId, "whatsapp", `+${phone}`)).toBe(true);
    // only a hash is stored
    const rows = await t.db
      .select()
      .from(commsSuppressions)
      .where(eq(commsSuppressions.workspaceId, t.workspaceId));
    expect(JSON.stringify(rows)).not.toContain(phone);
    expect(rows.some((r) => r.addressIdx === addressIdx("whatsapp", `+${phone}`))).toBe(true);
    // later messages and files from that number do nothing, and draft nothing
    await hook(text("S2", phone, "Hi, are you hiring?"));
    expect((await ev("S2")).status).toBe("skipped");
    expect((await ev("S2")).result).toMatchObject({ suppressed: true });
    await hook(file("S3", phone, "Stopped Person"));
    expect((await ev("S3")).result).toMatchObject({ suppressed: true });
    expect((await t.db.select().from(captureDrafts)).length).toBe(before);
    // START brings them back
    await hook(text("S4", phone, "START"));
    expect(await isSuppressed(t.db, t.workspaceId, "whatsapp", `+${phone}`)).toBe(false);
  });
  it("a draft that was waiting is refused at approval once the person opted out, and none is created after", async () => {
    const id = (await createDraft(t.db, {
      workspaceId: t.workspaceId,
      channel: "whatsapp",
      to: "+919876500203",
      template: "whatsapp_cv_prompt",
    }))!;
    await suppress(t.db, t.workspaceId, "whatsapp", "+919876500203");
    const sent = sentCandidateMessages.length;
    const r = await decideDraft(R.P.recruiter, id, "approve");
    expect(r.status).toBe("discarded");
    expect(sentCandidateMessages.length).toBe(sent);
    expect(
      await createDraft(t.db, {
        workspaceId: t.workspaceId,
        channel: "whatsapp",
        to: "+919876500203",
        template: "whatsapp_cv_prompt",
      }),
    ).toBeNull();
  });
});

// 6 -------------------------------------------------------------------------------------------------------------------------------
describe("6. blind jobs never put a real name in a capture note", () => {
  it("an application added to someone already known says the alias, in the item, the event view and the paste result", async () => {
    await setBlindMode(R.P.admin, R.job.id, true);
    const [first] = await run(
      mail({
        headers: AUTHED,
        cv: ["Blinded Bea", "blinded.bea@example.test"],
        from: { email: "bea@example.test" },
      }),
    );
    expect(first.status).toBe("done");
    const [again] = await run(
      mail({
        headers: AUTHED,
        cv: ["Blinded Bea", "blinded.bea@example.test", "second file"],
        from: { email: "bea@example.test" },
      }),
    );
    const item = (
      await t.db.select().from(intakeItems).where(eq(intakeItems.candidateId, again.candidateId!))
    )
      .map((i) => i.reason ?? "")
      .join(" | ");
    expect(item).toMatch(/Candidate [A-Z0-9]{4}/);
    expect(item).not.toContain("Blinded Bea");
    const views = JSON.stringify(
      (await listEvents(R.P.recruiter, { channel: "mailbox", limit: 200 })).events,
    );
    expect(views).not.toContain("Blinded Bea");
    expect(JSON.stringify(await eventDetail(R.P.recruiter, again.id))).not.toContain("Blinded Bea");
    // a name inside an event note is swapped too
    await t.db
      .update(captureEvents)
      .set({ result: { note: "Looked at Blinded Bea" }, lastError: "Blinded Bea failed" })
      .where(eq(captureEvents.id, again.id));
    const view = JSON.stringify(await eventDetail(R.P.recruiter, again.id));
    expect(view).not.toContain("Blinded Bea");
    expect(view).toMatch(/Candidate [A-Z0-9]{4}/);
    await setBlindMode(R.P.admin, R.job.id, false);
  });
});

// 7 -------------------------------------------------------------------------------------------------------------------------------
describe("7. spreadsheet exports neutralise formulas", () => {
  it("prefixes a quote to cells that start with = + - @ tab or CR, leaves the rest alone", () => {
    expect(["=1+1", "+cmd", "-2+3", "@SUM(A1)", "\tx", "\rx"].map((v) => safeCell(v))).toEqual([
      "'=1+1",
      "'+cmd",
      "'-2+3",
      "'@SUM(A1)",
      "'\tx",
      "'\rx",
    ]);
    expect(safeCell("Asha Rao")).toBe("Asha Rao");
    expect(safeCell(42)).toBe(42);
    expect(safeCell("")).toBe("");
  });
  it("the pipeline export writes a hostile name as text", async () => {
    await run(
      mail({
        headers: AUTHED,
        cv: ["Formula Fred", "formula.fred@example.test"],
        from: { email: "fred@example.test" },
      }),
    );
    await t.db
      .update(candidates)
      .set({ fullName: '=HYPERLINK("http://evil.example.test","x")' })
      .where(eq(candidates.fullName, "Formula Fred"));
    let written: string[][] = [];
    setSheetAdapter("google_sheets", {
      provider: "google_sheets",
      read: async () => [],
      write: async (_r: string, _t: string, v: string[][]) => void (written = v),
    } as any);
    const sync = (await createSync(R.P.recruiter, {
      provider: "google_sheets",
      name: "Export",
      sheet_ref: "s-exp",
      direction: "export",
      job_id: R.job.id,
      dry_run: false,
    })) as any;
    await runSync(t.db, t.workspaceId, sync.id);
    const cells = written.flat().map(String);
    expect(cells.some((c) => c.startsWith("'=HYPERLINK"))).toBe(true);
    expect(cells.some((c) => c.startsWith("="))).toBe(false);
  });
});

// 8 -------------------------------------------------------------------------------------------------------------------------------
describe("8. paste parsing is linear on hostile input", () => {
  it("500k characters of the patterns that made the e-mail regex backtrack finish well under a second", () => {
    const hostile: Record<string, string> = {
      letters: "a".repeat(500_000),
      dots: "a.".repeat(250_000),
      ats: "@".repeat(500_000),
      digits: "1 ".repeat(250_000),
      nearMiss: ("a".repeat(64) + "@" + "b".repeat(250) + " ").repeat(1500),
      lines: ("x".repeat(200) + "\n").repeat(2400),
    };
    for (const [k, v] of Object.entries(hostile)) {
      const t0 = Date.now();
      parsePaste(v);
      expect(Date.now() - t0, k).toBeLessThan(1000);
    }
  });
  it("still finds ordinary addresses", () => {
    expect(
      findEmails("write to Asha <asha.rao+jobs@mail.example.test>, or b@x.io.").map((m) => m.email),
    ).toEqual(["asha.rao+jobs@mail.example.test", "b@x.io"]);
    expect(findEmails("no at sign here")).toEqual([]);
    expect(findEmails("a@b")).toEqual([]);
  });
});

// 9 -------------------------------------------------------------------------------------------------------------------------------
describe("9. a draft can only be sent once", () => {
  it("two approvals at the same moment send one message", async () => {
    const id = (await createDraft(t.db, {
      workspaceId: t.workspaceId,
      channel: "whatsapp",
      to: "+919876500204",
      template: "whatsapp_cv_received",
    }))!;
    const sent = sentCandidateMessages.length;
    const r = await Promise.allSettled([
      decideDraft(R.P.recruiter, id, "approve"),
      decideDraft(R.P.admin, id, "approve"),
      decideDraft(R.P.recruiter, id, "approve"),
    ]);
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(r.filter((x) => x.status === "rejected")).toHaveLength(2);
    expect(sentCandidateMessages.length).toBe(sent + 1);
  });
});

// 10 ------------------------------------------------------------------------------------------------------------------------------
describe("10. consent and secrets belong to a person in the web app", () => {
  it("an agent cannot save a paste, with or without claiming consent, but can dry-run", async () => {
    const input = {
      text: "Agent Ann, agent.ann@example.test",
      source: "paste" as const,
      consentConfirmed: true,
    };
    await expect(commitPaste(R.P.recruiter, input, false)).rejects.toThrow(/web app/);
    await expect(commitPaste(R.P.recruiter, input, false, { viaSession: false })).rejects.toThrow(
      /web app/,
    );
    expect(
      await commitPaste(R.P.recruiter, { ...input, consentConfirmed: false }, true),
    ).toMatchObject({ dry_run: true, count: 1 });
    expect(
      await t.db.select().from(candidates).where(eq(candidates.fullName, "Agent Ann")),
    ).toHaveLength(0);
    // a person in the web app still needs to confirm consent
    await expect(
      commitPaste(R.P.recruiter, { ...input, consentConfirmed: false }, false, {
        viaSession: true,
      }),
    ).rejects.toThrow(/agreed/);
  });
  it("the Gmail push secret is shown once to the web app and never to an agent or an API key", async () => {
    await enableConnector(t, "google_workspace", {
      config: { clientId: "client-1" },
      credentials: { client_secret: "google-secret-0123456789", refresh_token: "rt-0123456789" },
    });
    await setConfig(t.db, t.workspaceId, "mailbox", {
      ...CFG,
      provider: "google",
      mailbox: undefined,
      defaultJobId: R.job.id,
    });
    installFetch([
      { test: /oauth2\.googleapis\.com\/token/, respond: () => ({ access_token: "g" }) },
      {
        test: /gmail\.googleapis\.com\/gmail\/v1\/users\/me\/watch/,
        respond: () => ({ historyId: "1", expiration: String(Date.now() + 6 * 86400_000) }),
      },
    ]);
    const agent = (await enablePush(R.P.admin, "projects/p/topics/t", false)) as any;
    expect(agent.enabled).toBe(true);
    expect(JSON.stringify(agent)).not.toMatch(/push_secret/);
    const web = (await enablePush(R.P.admin, "projects/p/topics/t", false, {
      showSecret: true,
    })) as any;
    expect(web.push_secret).toBeTruthy();
    await setConfig(t.db, t.workspaceId, "mailbox", { ...CFG, defaultJobId: R.job.id });
  });
});

void and;
void handleMailEvent;
