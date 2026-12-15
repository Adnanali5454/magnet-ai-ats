/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Review fixes for the communication hub (p6f): the opt-out list is read by every sender, START is never consent, marketing needs its own consent,
 * a test send goes to its author only, provider caps and leases hold under concurrency, STOP is read strictly, blind mode masks the whole
 * person, webhooks fail closed with a timestamp, and nothing is sent from a key or MCP.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import {
  commsConsentLedger,
  commsMessages,
  commsSuppressions,
  consents,
} from "../../src/server/db/schema";
import {
  checkCanSend,
  checkMany,
  consentStateFor,
  legacyHash,
  recordOptIn,
  recordOptOut,
} from "../../src/server/comms/consent";
import { CONFIRM_STOP_TEXT, detectIntent, stripReply } from "../../src/server/comms/intent";
import { receiveInbound } from "../../src/server/comms/inbound";
import { dispatchBatch, reapExpired } from "../../src/server/comms/dispatch";
import { enqueueMessage } from "../../src/server/comms/queue";
import { signatureOk, HOOK_TOLERANCE_SECONDS } from "../../src/server/comms/webhook-auth";
import { handleCommsHook, signForTest } from "../../src/server/comms/hook";
import { webhookToken } from "../../src/server/comms/webhook-auth";
import * as B from "../../src/server/comms/bulk";
import * as I from "../../src/server/comms/inbox";
import * as T from "../../src/server/comms/templates";
import { addressIdx, aadMsg, dec } from "../../src/server/comms/common";
import {
  sendCandidateMessage,
  sentCandidateMessages,
} from "../../src/server/messaging/candidate-message";
import { maskPersonInText, setBlindMode } from "../../src/server/screening/blind";
import { resetRateLimits } from "../../src/server/rest/limits";
import * as A from "../../src/server/ats/applications";
import { giveConsent, makeActors, openJob, person, stub, useProviders } from "./_kit";
import type { Actor } from "../../src/server/ats/ctx";

const t = setupTestDb("comms");
let P: Record<string, Actor>;
beforeAll(async () => {
  P = (await makeActors(t)) as never;
});
beforeEach(async () => {
  stub.reset();
  sentCandidateMessages.length = 0;
  await t.db.execute(sql`update comms_messages set status = 'cancelled' where status = 'queued'`);
  await t.db.execute(sql`delete from comms_rate_counters`);
  await useProviders(t, P.admin, { whatsapp: ["stub_a"], sms: ["stub_a"], email: ["stub_a"] });
});

const inboundWa = (c: { phone?: string | null }, text: string, id: string) =>
  receiveInbound(t.db, t.workspaceId, "gupshup", {
    eventId: id,
    channel: "whatsapp",
    from: `91${c.phone}`,
    text,
  });
const row = async (id: string) =>
  (await t.db.select().from(commsMessages).where(eq(commsMessages.id, id)))[0];
const contactOf = async (c: any) => ({
  email: c.email as string,
  phone: `91${c.phone}`,
});

describe("1. every sender reads the opt-out list", () => {
  it("sendCandidateMessage sends nothing to an opted-out candidate or address, on any caller path", async () => {
    const c = await person(t, P);
    const { email } = await contactOf(c);
    const base = {
      channel: "email" as const,
      to: email,
      subject: "Hi",
      body: "Hello",
      template: "interview_invite",
    };
    // not opted out yet: it goes
    expect(
      (await sendCandidateMessage({ ...base, workspaceId: t.workspaceId, candidateId: c.id }))
        .blocked,
    ).toBeUndefined();
    expect(sentCandidateMessages).toHaveLength(1);
    await recordOptOut(t.db, {
      workspaceId: t.workspaceId,
      candidateId: c.id,
      channel: "all",
      address: { channel: "email", value: email },
      source: "recruiter",
      recordedBy: P.recruiter.userId,
    });
    for (const extra of [
      { workspaceId: t.workspaceId, candidateId: c.id },
      { workspaceId: t.workspaceId }, // the address alone
      {}, // no workspace known: the address is checked everywhere
    ]) {
      const r = await sendCandidateMessage({ ...base, ...extra });
      expect(r).toMatchObject({ sent: false, blocked: "opted_out" });
    }
    expect(sentCandidateMessages).toHaveLength(1);
    // WhatsApp too (the number is on the list for every channel)
    const w = await sendCandidateMessage({
      channel: "whatsapp",
      to: `91${c.phone}`,
      body: "x",
      template: "interview_invite",
      candidateId: c.id,
      workspaceId: t.workspaceId,
    });
    expect(w.blocked).toBe("opted_out");
  });
  it("a marketing-only opt-out does not stop mail about the person's own application", async () => {
    const c = await person(t, P, { consent: ["marketing"] });
    await recordOptOut(t.db, {
      workspaceId: t.workspaceId,
      candidateId: c.id,
      channel: "marketing",
      address: { channel: "email", value: c.email! },
      source: "recruiter",
      recordedBy: P.recruiter.userId,
    });
    const g = { candidateId: c.id, channel: "email" as const, address: c.email! };
    expect(
      await checkCanSend(t.db, t.workspaceId, { ...g, purpose: "transactional" }),
    ).toMatchObject({ ok: true });
    expect(await checkCanSend(t.db, t.workspaceId, { ...g, purpose: "outreach" })).toMatchObject({
      ok: true,
    });
    expect(await checkCanSend(t.db, t.workspaceId, { ...g, purpose: "marketing" })).toMatchObject({
      ok: false,
      reason: "opted_out",
    });
    const sent = await sendCandidateMessage({
      channel: "email",
      to: c.email!,
      body: "Your interview",
      subject: "Interview",
      template: "interview_invite",
      candidateId: c.id,
      workspaceId: t.workspaceId,
    });
    expect(sent.blocked).toBeUndefined();
    const many = await checkMany(
      t.db,
      t.workspaceId,
      [{ candidateId: c.id, status: "active", address: c.email! }],
      "email",
      "marketing",
    );
    expect(many.get(c.id)).toMatchObject({ ok: false, reason: "opted_out" });
    expect((await consentStateFor(t.db, t.workspaceId, c.id)).marketing.opted_out).toBe(true);
  });
  it("a queued marketing message is cancelled by a marketing opt-out, a transactional one is not", async () => {
    const c = await person(t, P, { consent: ["whatsapp", "marketing"] });
    const q = async (purpose: any) =>
      (await enqueueMessage(t.db, t.workspaceId, {
        candidateId: c.id,
        channel: "whatsapp",
        purpose,
        body: purpose,
      })) as any;
    const mk = await q("marketing");
    const tr = await q("transactional");
    await recordOptOut(t.db, {
      workspaceId: t.workspaceId,
      candidateId: c.id,
      channel: "marketing",
      source: "recruiter",
      recordedBy: P.recruiter.userId,
    });
    expect((await row(mk.id)).status).toBe("cancelled");
    expect((await row(tr.id)).status).toBe("queued");
  });
  it("the capture list rows adopted by the migration keep blocking, and a START lifts them", async () => {
    const phone = "+919876543210";
    const cid = randomUUID();
    await t.db.insert(commsSuppressions).values({
      workspaceId: t.workspaceId,
      channel: "whatsapp",
      legacyHash: legacyHash(t.workspaceId, "whatsapp", phone),
      reason: "opt_out",
    });
    const g = {
      candidateId: null,
      channel: "whatsapp" as const,
      address: phone,
      purpose: "transactional" as const,
    };
    expect(await checkCanSend(t.db, t.workspaceId, g)).toMatchObject({
      ok: false,
      reason: "opted_out",
    });
    expect(await checkCanSend(t.db, t.workspaceId, { ...g, address: "9876543210" })).toMatchObject({
      ok: false,
      reason: "opted_out",
    });
    expect(
      (
        await checkMany(
          t.db,
          t.workspaceId,
          [{ candidateId: cid, status: "active", address: phone }],
          "whatsapp",
          "transactional",
        )
      ).get(cid),
    ).toMatchObject({ ok: false, reason: "opted_out" });
    await recordOptIn(t.db, {
      workspaceId: t.workspaceId,
      channel: "whatsapp",
      address: { channel: "whatsapp", value: phone },
      source: "inbound_keyword",
    });
    expect((await checkCanSend(t.db, t.workspaceId, { ...g, lastInboundAt: new Date() })).ok).toBe(
      true,
    );
  });
  it("the migration copies every capture row into the comms list and ledger and drops the old table", async () => {
    const file = readFileSync(
      new URL("../../drizzle/0021_p6f_review_fixes.sql", import.meta.url),
      "utf8",
    );
    const statements = file.split("--> statement-breakpoint").map((s) => s.trim());
    const copy = statements.filter((s) => /INSERT INTO "comms_/.test(s));
    expect(copy).toHaveLength(2);
    expect(statements.some((s) => /DROP TABLE "capture_suppressions"/.test(s))).toBe(true);
    // the old table is gone in the migrated database: recreate it for the copy
    await t.db
      .execute(sql`create table capture_suppressions (id uuid primary key default gen_random_uuid(), workspace_id uuid not null, channel text not null,
      address_hash text not null, reason text not null default 'opt_out', source_event_id uuid, created_at timestamptz not null default now(), updated_at timestamptz not null default now())`);
    const h = "f".repeat(64);
    await t.db.execute(
      sql`insert into capture_suppressions (workspace_id, channel, address_hash) values (${t.workspaceId}, 'email', ${h})`,
    );
    for (const s of copy) await t.db.execute(sql.raw(s));
    await t.db.execute(sql`drop table capture_suppressions`);
    const sup = await t.db
      .select()
      .from(commsSuppressions)
      .where(eq(commsSuppressions.legacyHash, h));
    expect(sup).toHaveLength(1);
    expect(sup[0]).toMatchObject({ channel: "email", workspaceId: t.workspaceId });
    const led = await t.db
      .select()
      .from(commsConsentLedger)
      .where(and(eq(commsConsentLedger.source, "import"), eq(commsConsentLedger.channel, "email")));
    expect(led.length).toBeGreaterThanOrEqual(1);
    expect(led[0]).toMatchObject({ kind: "opt_out", legalBasis: "withdrawal" });
  });
});

describe("2. START is exact and is never consent", () => {
  it("only START or UNSTOP is a start", () => {
    for (const s of ["START", "start", "Unstop", "  Start. "])
      expect(detectIntent(s)?.kind, s).toBe("start");
    for (const s of [
      "yes",
      "Yes please",
      "haan",
      "subscribe",
      "Start date?",
      "What is the start date",
      "I can start on Monday",
    ])
      expect(detectIntent(s)?.kind, s).not.toBe("start");
  });
  it("a START from someone who never opted out changes nothing: no ledger entry, no consent", async () => {
    const c = await person(t, P, { consent: [] });
    const before = await t.db
      .select()
      .from(commsConsentLedger)
      .where(eq(commsConsentLedger.candidateId, c.id));
    const r = await inboundWa(c, "START", "p6f-start-1");
    expect(r.intent).toBeNull();
    const r2 = await inboundWa(c, "Start date?", "p6f-start-2");
    expect(r2.intent).toBeNull();
    const r3 = await inboundWa(c, "yes", "p6f-start-3");
    expect(r3.intent).toBeNull();
    expect(
      await t.db.select().from(commsConsentLedger).where(eq(commsConsentLedger.candidateId, c.id)),
    ).toHaveLength(before.length);
    expect(await t.db.select().from(consents).where(eq(consents.candidateId, c.id))).toHaveLength(
      0,
    );
    expect(
      await checkCanSend(t.db, t.workspaceId, {
        candidateId: c.id,
        channel: "whatsapp",
        address: `91${c.phone}`,
        purpose: "outreach",
      }),
    ).toMatchObject({ ok: false, reason: "no_consent" });
  });
  it("after a STOP, only START lifts the block and still writes no consent", async () => {
    const c = await person(t, P, { consent: ["whatsapp"] });
    await inboundWa(c, "STOP", "p6f-stop-1");
    expect(
      (
        await checkCanSend(t.db, t.workspaceId, {
          candidateId: c.id,
          channel: "whatsapp",
          address: `91${c.phone}`,
          purpose: "outreach",
        })
      ).ok,
    ).toBe(false);
    for (const [i, s] of ["yes", "Start date?", "subscribe"].entries()) {
      const r = await inboundWa(c, s, `p6f-stop-y${i}`);
      expect(r.intent).toBeNull();
    }
    const stillBlocked = await checkCanSend(t.db, t.workspaceId, {
      candidateId: c.id,
      channel: "whatsapp",
      address: `91${c.phone}`,
      purpose: "transactional",
      lastInboundAt: new Date(),
    });
    expect(stillBlocked).toMatchObject({ ok: false, reason: "opted_out" });
    const given = await t.db
      .select()
      .from(consents)
      .where(and(eq(consents.candidateId, c.id), eq(consents.given, true)));
    const n0 = given.length;
    expect((await inboundWa(c, "START", "p6f-stop-start")).intent).toBe("start");
    // no new consent row was written by the keyword
    expect(
      (
        await t.db
          .select()
          .from(consents)
          .where(and(eq(consents.candidateId, c.id), eq(consents.given, true)))
      ).length,
    ).toBe(n0);
    expect(
      await checkCanSend(t.db, t.workspaceId, {
        candidateId: c.id,
        channel: "whatsapp",
        address: `91${c.phone}`,
        purpose: "outreach",
      }),
    ).toMatchObject({ ok: false, reason: "no_consent" });
  });
});

describe("3. marketing consent", () => {
  it("a channel consent never covers marketing; the marketing row is needed (and the channel's on WhatsApp)", async () => {
    const c = await person(t, P, { consent: ["whatsapp", "email"] });
    const g = {
      candidateId: c.id,
      channel: "whatsapp" as const,
      address: `91${c.phone}`,
      purpose: "marketing" as const,
    };
    expect(await checkCanSend(t.db, t.workspaceId, g)).toMatchObject({
      ok: false,
      reason: "no_consent",
    });
    const em = {
      candidateId: c.id,
      channel: "email" as const,
      address: c.email!,
      purpose: "marketing" as const,
    };
    expect(await checkCanSend(t.db, t.workspaceId, em)).toMatchObject({
      ok: false,
      reason: "no_consent",
    });
    await giveConsent(t, c.id, "marketing");
    expect((await checkCanSend(t.db, t.workspaceId, g)).ok).toBe(true);
    expect((await checkCanSend(t.db, t.workspaceId, em)).ok).toBe(true);
    // withdrawing marketing takes both away again
    await t.db.insert(consents).values({
      workspaceId: t.workspaceId,
      candidateId: c.id,
      purpose: "marketing",
      given: false,
      withdrawnAt: new Date(),
      channel: "manual",
    });
    expect((await checkCanSend(t.db, t.workspaceId, g)).ok).toBe(false);
  });
});

describe("4. a test send goes to its author only", () => {
  const draftBulk = async (channel: "email" | "whatsapp") => {
    const d: any = await T.createTemplate(P.recruiter, {
      key: `p6f-tpl-${channel}-${Date.now()}`,
      name: "T",
      channel,
      language: "en",
      category: "utility",
      subject: channel === "email" ? "Hello" : undefined,
      body: "Hi {{candidate.first_name}}",
    } as any);
    await T.submitTemplate(
      P.recruiter,
      d.id,
      channel === "email"
        ? {}
        : { provider: "stub_a", provider_template_id: `pt-${d.id.slice(0, 8)}` },
    );
    await T.approveTemplate(P.admin, d.id);
    const c = await person(t, P);
    const b: any = await B.createBulk(P.recruiter, {
      name: "Test",
      channel,
      template_id: d.id,
      audience: { candidate_ids: [c.id] },
    });
    return b.id as string;
  };
  it("refuses a different recipient, and WhatsApp or SMS (no verified number exists)", async () => {
    const email = await draftBulk("email");
    await expect(
      B.sendBulkTest(P.recruiter, email, { to: "someone.else@example.test" }),
    ).rejects.toThrow(/own email/);
    await expect(B.sendBulkTest(P.recruiter, email, { to: "+919700000999" })).rejects.toThrow(
      /own email/,
    );
    const wa = await draftBulk("whatsapp");
    await expect(B.sendBulkTest(P.recruiter, wa, { to: "+919700000999" })).rejects.toThrow(
      /verified number/,
    );
    await expect(B.sendBulkTest(P.recruiter, wa, {})).rejects.toThrow(/verified number/);
    expect(
      await t.db
        .select()
        .from(commsMessages)
        .where(eq(commsMessages.legalBasis, "test"))
        .then((r) => r.filter((m) => m.channel !== "email")),
    ).toHaveLength(0);
  });
  it("sends to the author's own email, and the consent bypass does not apply to any other address", async () => {
    const id = await draftBulk("email");
    const r: any = await B.sendBulkTest(P.recruiter, id, { to: P.recruiter.email.toUpperCase() });
    await dispatchBatch(t.db);
    expect(stub.calls.at(-1)).toMatchObject({ channel: "email", to: P.recruiter.email });
    // a "test" row aimed at another address is treated like any message: WhatsApp without consent is cancelled
    const c = await person(t, P, { consent: [] });
    const th = await I.listThreads(P.recruiter, {});
    void th;
    const m: any = await enqueueMessage(t.db, t.workspaceId, {
      candidateId: c.id,
      channel: "email",
      purpose: "outreach",
      subject: "s",
      body: "b",
    });
    await t.db
      .update(commsMessages)
      .set({ legalBasis: "test", createdBy: P.recruiter.userId })
      .where(eq(commsMessages.id, m.id));
    await recordOptOut(t.db, {
      workspaceId: t.workspaceId,
      candidateId: null,
      channel: "all",
      address: { channel: "email", value: c.email! },
      source: "recruiter",
      recordedBy: P.recruiter.userId,
    });
    // the opted-out address is refused although the row says "test"
    await dispatchBatch(t.db);
    expect((await row(m.id)).status).toBe("cancelled");
    void r;
  });
});

describe("5. provider caps hold under concurrency", () => {
  it("a cap of 5 a minute lets exactly 5 of 40 concurrent messages through, and the rest wait without losing a try", async () => {
    await useProviders(
      t,
      P.admin,
      { whatsapp: ["stub_a"] },
      { stub_a: { perMinute: 5, perDay: 1000 } },
    );
    const ids: string[] = [];
    for (let i = 0; i < 40; i++) {
      const c = await person(t, P);
      ids.push(
        (
          (await enqueueMessage(t.db, t.workspaceId, {
            candidateId: c.id,
            channel: "whatsapp",
            purpose: "outreach",
            body: `cap ${i}`,
          })) as any
        ).id,
      );
    }
    const now = new Date(Date.now() + 2_000);
    const [a, b] = await Promise.all([
      dispatchBatch(t.db, { now, concurrency: 20 }),
      dispatchBatch(t.db, { now, concurrency: 20 }),
    ]);
    expect(stub.calls).toHaveLength(5);
    expect(a.sent + b.sent).toBe(5);
    const rows = await Promise.all(ids.map(row));
    expect(rows.filter((r) => r.status === "sent")).toHaveLength(5);
    const waiting = rows.filter((r) => r.status === "queued");
    expect(waiting).toHaveLength(35);
    expect(waiting.every((r) => r.attempts === 0)).toBe(true); // a try is not spent on a cap
    // the next minute opens 5 more slots
    await dispatchBatch(t.db, { now: new Date(now.getTime() + 61_000), concurrency: 20 });
    expect(stub.calls).toHaveLength(10);
  });
  it("inbound messages never count toward a cap, and a refused send gives its slot back", async () => {
    await useProviders(
      t,
      P.admin,
      { whatsapp: ["stub_a"] },
      { stub_a: { perMinute: 2, perDay: 1000 } },
    );
    const c0 = await person(t, P);
    for (let i = 0; i < 6; i++) await inboundWa(c0, `hello ${i}`, `p6f-cap-in-${i}`);
    const mk = async () => {
      const c = await person(t, P);
      return (
        (await enqueueMessage(t.db, t.workspaceId, {
          candidateId: c.id,
          channel: "whatsapp",
          purpose: "outreach",
          body: "x",
        })) as any
      ).id as string;
    };
    stub.mode = "permanent";
    const bad = [await mk(), await mk(), await mk()];
    const now = new Date(Date.now() + 2_000);
    await dispatchBatch(t.db, { now, concurrency: 1 });
    expect((await Promise.all(bad.map(row))).every((r) => r.status === "failed")).toBe(true);
    // the three refusals sent nothing, so none of them used the cap
    stub.mode = "ok";
    const good = [await mk(), await mk()];
    await dispatchBatch(t.db, { now });
    expect((await Promise.all(good.map(row))).every((r) => r.status === "sent")).toBe(true);
  });
});

describe("6. one lease, one send", () => {
  it("two workers on 30 messages send each exactly once", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 30; i++) {
      const c = await person(t, P);
      ids.push(
        (
          (await enqueueMessage(t.db, t.workspaceId, {
            candidateId: c.id,
            channel: "whatsapp",
            purpose: "outreach",
            body: `two ${i}`,
          })) as any
        ).id,
      );
    }
    await Promise.all([
      dispatchBatch(t.db, { concurrency: 6 }),
      dispatchBatch(t.db, { concurrency: 6 }),
    ]);
    expect(stub.calls).toHaveLength(30);
    expect(new Set(stub.calls.map((c) => c.ref)).size).toBe(30);
    expect(
      (await Promise.all(ids.map(row))).every(
        (r) => r.status === "sent" && r.attempts === 1 && r.leaseToken === null,
      ),
    ).toBe(true);
  });
  it("the reaper leaves a live lease alone and returns an ended one to the queue", async () => {
    const c = await person(t, P);
    const m: any = await enqueueMessage(t.db, t.workspaceId, {
      candidateId: c.id,
      channel: "whatsapp",
      purpose: "outreach",
      body: "lease",
    });
    const now = new Date();
    await t.db
      .update(commsMessages)
      .set({
        status: "sending",
        leaseToken: "tok",
        lockedUntil: new Date(now.getTime() + 60_000),
        attempts: 1,
      })
      .where(eq(commsMessages.id, m.id));
    expect(await reapExpired(t.db, now)).toMatchObject({ requeued: 0 });
    expect((await row(m.id)).status).toBe("sending");
    expect(await reapExpired(t.db, new Date(now.getTime() + 120_000))).toMatchObject({
      requeued: 1,
    });
    expect(await row(m.id)).toMatchObject({ status: "queued", leaseToken: null });
  });
  it("a worker that stalled past its lease finds the message taken, sends nothing and changes nothing", async () => {
    const c = await person(t, P);
    const m: any = await enqueueMessage(t.db, t.workspaceId, {
      candidateId: c.id,
      channel: "whatsapp",
      purpose: "outreach",
      body: "stall",
    });
    const t0 = new Date(Date.now() + 60_000);
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let claimed!: () => void;
    const hasClaimed = new Promise<void>((r) => (claimed = r));
    const a = dispatchBatch(t.db, {
      now: t0,
      beforeSend: async () => {
        claimed();
        await held;
      },
    });
    await hasClaimed;
    // 10 minutes later another worker reaps the ended lease, claims and sends
    const b = await dispatchBatch(t.db, { now: new Date(t0.getTime() + 600_000) });
    expect(b.sent).toBe(1);
    expect(stub.calls).toHaveLength(1);
    const after = await row(m.id);
    expect(after).toMatchObject({ status: "sent", attempts: 2 });
    release();
    const sa = await a;
    expect(sa.sent).toBe(0);
    expect(stub.calls).toHaveLength(1); // the stalled worker did not send a second copy
    expect(await row(m.id)).toMatchObject({ status: "sent", attempts: 2 });
  });
});

describe("7. STOP is read strictly", () => {
  it("only the keyword on its own, or an explicit phrase, is a stop", () => {
    for (const s of [
      "STOP",
      "Stop.",
      "UNSUBSCRIBE",
      "cancel",
      "End",
      "quit",
      "STOPALL",
      "band karo",
      "rok do",
      "Please remove me from your mailing list",
      "please remove me from the list",
      "Remove my number from your database",
      "I want to unsubscribe",
      "do not contact me again",
      "stop sending me messages",
      "Hi, STOP",
      "Hello team,\nSTOP\nThanks,\nAsha Rao",
      "Unsubscribe\n\nOn Mon, 3 Nov 2026 at 10:00, Magnet <hr@example.test> wrote:\n> Reply STOP to unsubscribe\n> Hello Asha",
      "STOP\n-- \nAsha Rao\nSenior Engineer, Example Co\nSent from my iPhone",
      "बंद करो",
      "मुझे संदेश बंद करो",
      "mujhe message mat bhejo",
    ])
      expect(detectIntent(s)?.kind, s).toBe("stop");
  });
  it("a sentence that contains a keyword is a conversation, and a bare No only asks to confirm", () => {
    for (const s of [
      "I quit my job last week and I am looking for a new role",
      "I quit my job",
      "I can't stop thinking about the offer",
      "can't stop thinking",
      "Please do not stop the process",
      "when does the interview end",
      "I will cancel my other offer if you confirm",
      "Thanks, will do\n\n> Reply STOP to unsubscribe",
      "On Mon, 3 Nov 2026 Magnet wrote:\n> STOP",
      "Hi Asha, how is the weather",
      "cancel my interview tomorrow please I am sick",
      "no problem 3 pm works",
      "Should I stop by the office?",
      "",
    ])
      expect(detectIntent(s)?.kind ?? null, s).not.toBe("stop");
    expect(detectIntent("No")).toMatchObject({ kind: "confirm_stop" });
    expect(detectIntent("nahi")).toMatchObject({ kind: "confirm_stop" });
    expect(detectIntent("Unsubscribe from marketing emails")).toMatchObject({
      kind: "stop",
      scope: "marketing",
    });
    expect(detectIntent("STOP")).toMatchObject({ kind: "stop", scope: "all" });
  });
  it("strips quotes, signatures, greetings and closings", () => {
    expect(stripReply("Hi Asha,\nSTOP\nRegards,\nBob")).toBe("STOP");
    expect(stripReply("stop\n> quoted\nmore")).toBe("stop");
    expect(stripReply("STOP, thanks")).toBe("STOP");
  });
  it("a bare No changes nothing and leaves a confirm question as a draft for a person", async () => {
    const c = await person(t, P);
    const r = await inboundWa(c, "No", "p6f-no-1");
    expect(r.intent).toBe("confirm_stop");
    expect(
      await checkCanSend(t.db, t.workspaceId, {
        candidateId: c.id,
        channel: "whatsapp",
        address: `91${c.phone}`,
        purpose: "outreach",
      }),
    ).toMatchObject({ ok: true });
    const drafts = await t.db
      .select()
      .from(commsMessages)
      .where(and(eq(commsMessages.candidateId, c.id), eq(commsMessages.status, "draft")));
    expect(drafts).toHaveLength(1);
    expect(dec(drafts[0].bodyEnc, aadMsg(drafts[0].id, "body"))).toBe(CONFIRM_STOP_TEXT);
    // a second No does not pile up drafts, and nothing was sent
    await inboundWa(c, "no", "p6f-no-2");
    expect(
      await t.db
        .select()
        .from(commsMessages)
        .where(and(eq(commsMessages.candidateId, c.id), eq(commsMessages.status, "draft"))),
    ).toHaveLength(1);
    expect(stub.calls).toHaveLength(0);
    // STOP afterwards is honoured
    expect((await inboundWa(c, "STOP", "p6f-no-3")).intent).toBe("stop");
  });
  it("a marketing opt-out by reply stops marketing only", async () => {
    const c = await person(t, P, { consent: ["whatsapp", "marketing"] });
    const r = await inboundWa(c, "Unsubscribe from marketing messages", "p6f-mk-1");
    expect(r.intent).toBe("stop");
    const g = { candidateId: c.id, channel: "whatsapp" as const, address: `91${c.phone}` };
    expect(await checkCanSend(t.db, t.workspaceId, { ...g, purpose: "marketing" })).toMatchObject({
      ok: false,
      reason: "opted_out",
    });
    expect(await checkCanSend(t.db, t.workspaceId, { ...g, purpose: "outreach" })).toMatchObject({
      ok: true,
    });
  });
});

describe("8. blind mode masks the whole person", () => {
  it("first name, last name, email and phone are masked in the thread, notes, translation and search", async () => {
    const job = await openJob(P.recruiter, { title: "Blind Role p6f" });
    const c: any = await person(t, P, {
      name: "Asha Rao",
      email: "asha.rao@example.test",
      phone: "9700011223",
    });
    await A.addApplication(P.recruiter, { candidateId: c.id, jobId: job.id });
    await setBlindMode(P.recruiter, job.id, true);
    const r = await inboundWa(
      c,
      "Hi Asha here, you can write to asha.rao@example.test or call +91 97000 11223. Thanks, rao",
      "p6f-blind-1",
    );
    const th = (await I.listThreads(P.recruiter, { candidate_id: c.id })).threads[0];
    await I.addNote(
      P.recruiter,
      th.id,
      "Asha's CV looks good. Mail Asha at asha.rao@example.test, nickname Ash",
    );
    const view: any = await I.getThread(P.recruiter, th.id);
    const dump = JSON.stringify(view);
    for (const leak of ["Asha", "asha", "Rao", "rao", "example.test", "97000", "11223"])
      expect(dump, leak).not.toContain(leak);
    expect(view.messages[0].body).toMatch(/^Hi Candidate [A-Z0-9]{4} here/);
    expect(view.notes[0].body).toMatch(/Candidate [A-Z0-9]{4}'s CV/);
    // translating shows the alias too
    const tr: any = await I.translateMessage(P.recruiter, r.messageId!, "hi");
    expect(JSON.stringify(tr)).not.toMatch(/Asha|asha|Rao|example\.test|11223/);
    // searching by name, email or phone cannot confirm who it is
    for (const s of ["Asha", "asha.rao@example.test", "9700011223", "write to"])
      expect(
        (await I.listThreads(P.recruiter, { search: s })).threads.map((x: any) => x.id),
        s,
      ).not.toContain(th.id);
    // another viewer who is not blinded (the admin un-blinded nothing, so use the reveal of a different user): the original text is stored untouched
    const [stored] = await t.db
      .select()
      .from(commsMessages)
      .where(eq(commsMessages.id, r.messageId!));
    expect(dec(stored.bodyEnc, aadMsg(stored.id, "body"))).toContain("asha.rao@example.test");
  });
  it("the masker handles names, nicknames, possessives, emails and phones in any spacing", () => {
    const who = {
      name: "Ashwini Rao",
      email: "ashwini.rao@example.test",
      phone: "+91 97000 11223",
    };
    const out = maskPersonInText(
      "Hello ASHWINI, Rao's mail ashwini.rao@example.test, tel 9700011223 or 97000-11223 or +91-97000-11223. Ash, ok. Ashes remain.",
      who,
      "Candidate X",
    );
    expect(out).toBe(
      "Hello Candidate X, Candidate X's mail Candidate X, tel Candidate X or Candidate X or Candidate X. Candidate X, ok. Ashes remain.",
    );
  });
});

describe("9. webhooks fail closed and carry a timestamp", () => {
  const SECRET = "inbound-email-secret-for-tests";
  const post = async (raw: string, headers: Record<string, string>) => {
    resetRateLimits();
    const res = await handleCommsHook(
      new Request("http://localhost/hooks/comms/x", {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: raw,
      }),
      t.workspaceId,
      "email",
      webhookToken(t.workspaceId, "email"),
    );
    return res.status;
  };
  const doc = (id: string) =>
    JSON.stringify({
      message_id: id,
      from: "someone.else@example.test",
      to: "careers@example.test",
      subject: "Hi",
      text: "hello",
    });
  it("COMMS_INBOUND_EMAIL_SECRET: a signature with a recent timestamp is required, the body-only signature is not enough", async () => {
    const prev = process.env.COMMS_INBOUND_EMAIL_SECRET;
    process.env.COMMS_INBOUND_EMAIL_SECRET = SECRET;
    try {
      const raw = doc("p6f-em-1");
      const now = Math.floor(Date.now() / 1000);
      expect(await post(raw, {})).toBe(401);
      expect(await post(raw, { "x-signature": signForTest(raw, SECRET) })).toBe(401); // no timestamp
      expect(
        await post(raw, {
          "x-magnet-timestamp": String(now),
          "x-signature": signForTest(raw, SECRET),
        }),
      ).toBe(401); // not covered
      expect(
        await post(raw, {
          "x-magnet-timestamp": String(now - HOOK_TOLERANCE_SECONDS - 5),
          "x-signature": signForTest(raw, SECRET, now - HOOK_TOLERANCE_SECONDS - 5),
        }),
      ).toBe(401); // too old
      expect(
        await post(raw, {
          "x-magnet-timestamp": String(now + 3600),
          "x-signature": signForTest(raw, SECRET, now + 3600),
        }),
      ).toBe(401); // too new
      expect(
        await post(raw, {
          "x-magnet-timestamp": String(now),
          "x-signature": signForTest(raw, SECRET, now),
        }),
      ).toBe(200);
    } finally {
      if (prev === undefined) delete process.env.COMMS_INBOUND_EMAIL_SECRET;
      else process.env.COMMS_INBOUND_EMAIL_SECRET = prev;
    }
  });
  it("in production an unsigned email hook is refused when no secret is set", async () => {
    const was = process.env.NODE_ENV;
    const prev = process.env.COMMS_INBOUND_EMAIL_SECRET;
    delete process.env.COMMS_INBOUND_EMAIL_SECRET;
    try {
      (process.env as any).NODE_ENV = "production";
      expect(await post(doc("p6f-em-2"), {})).toBe(401);
    } finally {
      (process.env as any).NODE_ENV = was;
      if (prev !== undefined) process.env.COMMS_INBOUND_EMAIL_SECRET = prev;
    }
  });
  it("signatureOk: no secret fails closed when required or in production", () => {
    const h = new Headers();
    expect(signatureOk("{}", h, undefined, { required: true })).toBe(false);
    const sig = signForTest("{}", "s");
    expect(signatureOk("{}", new Headers({ "x-signature": sig }), "s")).toBe(true);
    expect(signatureOk("{}", new Headers({ "x-signature": `sha256=${sig}` }), "s")).toBe(true);
    expect(signatureOk("{}", new Headers({ "x-signature": sig }), "s", { timestamped: true })).toBe(
      false,
    );
  });
});

describe("10. nothing is sent from a key or MCP, and templates need a second pair of eyes", () => {
  const mkTemplate = async () => {
    const d: any = await T.createTemplate(P.recruiter, {
      key: `p6f-four-${Date.now()}-${Math.random()}`,
      name: "Four eyes",
      channel: "whatsapp",
      language: "en",
      category: "utility",
      body: "Hi {{candidate.first_name}}",
    } as any);
    return d.id as string;
  };
  it("sending needs a signed-in person; a preview does not", async () => {
    const c = await person(t, P);
    const tgt = { candidateId: c.id, channel: "sms" as const };
    expect(
      await I.sendToCandidate(P.recruiter, tgt, { body: "Hello", confirm: true }, { dryRun: true }),
    ).toMatchObject({ would_send: true });
    await expect(
      I.sendToCandidate(P.recruiter, tgt, { body: "Hello", confirm: true }),
    ).rejects.toThrow(/in the Magnet app/);
    await expect(
      I.sendToCandidate(P.recruiter, tgt, { body: "Hello", confirm: true }, { viaSession: false }),
    ).rejects.toThrow(/in the Magnet app/);
    await expect(
      I.sendToCandidate(P.recruiter, tgt, { body: "Hello" }, { viaSession: true }),
    ).rejects.toThrow(/Confirm is required/);
    expect(
      await t.db.select().from(commsMessages).where(eq(commsMessages.candidateId, c.id)),
    ).toHaveLength(0);
    const ok: any = await I.sendToCandidate(
      P.recruiter,
      tgt,
      { body: "Hello", confirm: true },
      { viaSession: true },
    );
    expect(ok.status).toBe("queued");
  });
  it("whoever wrote or submitted a template cannot approve it", async () => {
    const id = await mkTemplate();
    await T.submitTemplate(P.recruiter, id, {
      provider: "stub_a",
      provider_template_id: "pt-four-1",
    });
    await expect(T.approveTemplate(P.recruiter, id)).rejects.toThrow(/someone other than/);
    // a different person submits: the author still cannot approve
    const id2 = await mkTemplate();
    await T.submitTemplate(P.admin, id2, { provider: "stub_a", provider_template_id: "pt-four-2" });
    await expect(T.approveTemplate(P.admin, id2)).rejects.toThrow(/someone other than/);
    await expect(T.approveTemplate(P.recruiter, id2)).rejects.toThrow(/someone other than/);
    expect(await T.approveTemplate(P.admin, id)).toMatchObject({ status: "approved" });
  });
  it("the provider and its template id are checked for format and for the channel", async () => {
    const id = await mkTemplate();
    for (const bad of ["x", "has space", "semi;colon", "<script>", "a".repeat(101), "-leading"])
      await expect(
        T.submitTemplate(P.recruiter, id, { provider: "stub_a", provider_template_id: bad }),
      ).rejects.toThrow();
    await expect(
      T.submitTemplate(P.recruiter, id, {
        provider: "Not A Provider",
        provider_template_id: "pt-ok-1",
      }),
    ).rejects.toThrow();
    await expect(
      T.submitTemplate(P.recruiter, id, {
        provider: "not_registered",
        provider_template_id: "pt-ok-1",
      }),
    ).rejects.toThrow(/not a provider/);
    for (const good of [
      "pt-ok-1",
      "1234567890123456789",
      "3f2b8d1e-5c9a-4b7e-9d21-0a6c4e8f7b13",
      "welcome_msg.v2",
    ])
      expect(
        await T.submitTemplate(
          P.recruiter,
          id,
          { provider: "stub_a", provider_template_id: good },
          { dryRun: true },
        ),
      ).toMatchObject({ dry_run: true });
  });
});

void addressIdx;

describe("a thread shows its own messages only", () => {
  it("a cancelled message with a reason in one conversation never appears in another", async () => {
    const a: any = await person(t, P);
    const b: any = await person(t, P);
    const m: any = await enqueueMessage(t.db, t.workspaceId, {
      candidateId: a.id,
      channel: "whatsapp",
      purpose: "outreach",
      body: "only for A",
    });
    await t.db
      .update(commsMessages)
      .set({ status: "cancelled", cancelledReason: "cancelled_by_person" })
      .where(eq(commsMessages.id, m.id));
    await inboundWa(b, "hello from B", "p6f-leak-b");
    const thB = (await I.listThreads(P.recruiter, { candidate_id: b.id })).threads[0];
    const view: any = await I.getThread(P.recruiter, thB.id);
    expect(JSON.stringify(view)).not.toContain("only for A");
    const thA = (await I.listThreads(P.recruiter, { candidate_id: a.id })).threads[0];
    expect(JSON.stringify(await I.getThread(P.recruiter, thA.id))).toContain("only for A");
  });
});
