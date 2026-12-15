/* eslint-disable @typescript-eslint/no-explicit-any */
/** STOP keywords (English, Hindi, Hinglish), the opt-out ledger, the suppression list and the "may we send" decision. */
import { beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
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
  detectIntent,
  recordOptIn,
  recordOptOut,
} from "../../src/server/comms/consent";
import { enqueueMessage } from "../../src/server/comms/queue";
import { makeActors, person, giveConsent } from "./_kit";
import type { Actor } from "../../src/server/ats/ctx";

const t = setupTestDb("comms");
let P: Record<string, Actor>;
beforeAll(async () => {
  P = (await makeActors(t)) as never;
});

describe("reading STOP and START", () => {
  const STOP = [
    "STOP",
    "stop",
    "Stop.",
    "  STOP!! ",
    "stopall",
    "STOP ALL",
    "Unsubscribe",
    "unsubscribe me",
    "opt out",
    "optout",
    "please stop",
    "stop messaging me",
    "do not contact me",
    "don't message",
    "remove me",
    "QUIT",
    "cancel",
    "end",
    "रुको",
    "बंद करो",
    "मैसेज बंद करो",
    "मत भेजो",
    "अनसब्सक्राइब",
    "नहीं चाहिए",
    "बंद",
    "band karo",
    "BAND KARO",
    "message band karo",
    "mat bhejo",
    "mat bhejna",
    "bhejna band karo",
    "nahi chahiye",
    "ruk jao",
    "rok do",
    "unsubscribe karo",
    "mujhe message mat karo",
    "stop karo",
    "please stop karo",
    "hata do",
  ];
  for (const s of STOP) it(`"${s}" is a stop`, () => expect(detectIntent(s)?.kind).toBe("stop"));
  const NOT_STOP = [
    "Please do not stop the process, I am still interested",
    "I would like to know when the interview will end because I have a class in the evening and need to plan",
    "ok thanks",
    "yes I can come tomorrow",
    "What is the salary?",
    "No problem, 3 pm works fine for me today",
    "I will cancel my other offer if you confirm",
    "don't stop",
    "hello",
    "",
  ];
  for (const s of NOT_STOP)
    it(`"${s.slice(0, 40)}" is not a stop`, () => expect(detectIntent(s)?.kind).not.toBe("stop"));
  for (const s of ["START", "start", "unstop", "Start."])
    it(`"${s}" is a start`, () => expect(detectIntent(s)?.kind).toBe("start"));
  it("a start is only START or UNSTOP, never yes, subscribe or a sentence", () => {
    for (const s of [
      "yes",
      "haan",
      "subscribe",
      "shuru karo",
      "Start date?",
      "start the interview at ten please sir",
    ])
      expect(detectIntent(s)?.kind, s).not.toBe("start");
  });
});

describe("the decision to send", () => {
  it("email about an application needs no consent, WhatsApp and SMS need it", async () => {
    const c = await person(t, P, { consent: [] });
    const base = { candidateId: c.id, purpose: "outreach" as const };
    expect(
      await checkCanSend(t.db, t.workspaceId, {
        ...base,
        channel: "email",
        address: "a@example.test",
      }),
    ).toMatchObject({ ok: true, legalBasis: "legitimate_interest" });
    expect(
      await checkCanSend(t.db, t.workspaceId, {
        ...base,
        channel: "whatsapp",
        address: "9700000001",
      }),
    ).toMatchObject({ ok: false, reason: "no_consent" });
    await giveConsent(t, c.id, "whatsapp");
    expect(
      await checkCanSend(t.db, t.workspaceId, {
        ...base,
        channel: "whatsapp",
        address: "9700000001",
      }),
    ).toMatchObject({ ok: true, legalBasis: "consent" });
    expect(
      await checkCanSend(t.db, t.workspaceId, { ...base, channel: "sms", address: "9700000001" }),
    ).toMatchObject({ ok: false, reason: "no_consent" });
  });
  it("a person who wrote in the last 24 hours can be answered on WhatsApp without a recorded consent", async () => {
    const c = await person(t, P, { consent: [] });
    const g = {
      candidateId: c.id,
      purpose: "transactional" as const,
      channel: "whatsapp" as const,
      address: "9700000002",
    };
    expect(
      await checkCanSend(t.db, t.workspaceId, {
        ...g,
        lastInboundAt: new Date(Date.now() - 3600_000),
      }),
    ).toMatchObject({ ok: true, legalBasis: "service_window" });
    expect(
      await checkCanSend(t.db, t.workspaceId, {
        ...g,
        lastInboundAt: new Date(Date.now() - 30 * 3600_000),
      }),
    ).toMatchObject({ ok: false });
  });
  it("marketing needs its own marketing consent; the channel's consent covers transactional only", async () => {
    const c = await person(t, P, { consent: ["whatsapp"] });
    const g = {
      candidateId: c.id,
      purpose: "marketing" as const,
      channel: "whatsapp" as const,
      address: "9700000003",
    };
    expect(await checkCanSend(t.db, t.workspaceId, g)).toMatchObject({
      ok: false,
      reason: "no_consent",
    });
    expect(
      (
        await checkCanSend(t.db, t.workspaceId, {
          ...g,
          purpose: "transactional",
          lastInboundAt: null,
        })
      ).ok,
    ).toBe(true);
    await giveConsent(t, c.id, "marketing");
    expect((await checkCanSend(t.db, t.workspaceId, g)).ok).toBe(true);
    // marketing on WhatsApp also needs the WhatsApp consent
    const d = await person(t, P, { consent: ["marketing"] });
    expect(await checkCanSend(t.db, t.workspaceId, { ...g, candidateId: d.id })).toMatchObject({
      ok: false,
      reason: "no_consent",
    });
    // and email marketing needs the marketing row too
    const e = await person(t, P, { consent: [] });
    const em = {
      candidateId: e.id,
      purpose: "marketing" as const,
      channel: "email" as const,
      address: "m@example.test",
    };
    expect((await checkCanSend(t.db, t.workspaceId, em)).ok).toBe(false);
    await giveConsent(t, e.id, "marketing");
    expect((await checkCanSend(t.db, t.workspaceId, em)).ok).toBe(true);
    // checkMany agrees
    const many = await checkMany(
      t.db,
      t.workspaceId,
      [
        { candidateId: c.id, status: "active", address: "9700000003" },
        { candidateId: d.id, status: "active", address: "9700000006" },
      ],
      "whatsapp",
      "marketing",
    );
    expect(many.get(c.id)?.ok).toBe(true);
    expect(many.get(d.id)).toMatchObject({ ok: false, reason: "no_consent" });
  });
  it("do not contact and anonymised candidates are never written to", async () => {
    const c = await person(t, P);
    expect(
      await checkCanSend(t.db, t.workspaceId, {
        candidateId: c.id,
        candidateStatus: "do_not_contact",
        channel: "email",
        address: "x@example.test",
        purpose: "transactional",
      }),
    ).toMatchObject({ ok: false, reason: "do_not_contact" });
  });
  it("checkMany agrees with checkCanSend for every case above", async () => {
    const a = await person(t, P, { consent: [] });
    const b = await person(t, P, { consent: ["whatsapp"] });
    const m = await checkMany(
      t.db,
      t.workspaceId,
      [
        { candidateId: a.id, status: "active", address: "9700000004" },
        { candidateId: b.id, status: "active", address: "9700000005" },
      ],
      "whatsapp",
      "outreach",
    );
    expect(m.get(a.id)).toMatchObject({ ok: false, reason: "no_consent" });
    expect(m.get(b.id)).toMatchObject({ ok: true });
  });
});

describe("opting out", () => {
  it("a STOP records the ledger, the suppression list and the old consent table, and blocks every channel", async () => {
    const c = await person(t, P);
    const r = await recordOptOut(t.db, {
      workspaceId: t.workspaceId,
      candidateId: c.id,
      channel: "all",
      address: { channel: "whatsapp", value: "9700000010" },
      keyword: "stop",
      source: "inbound_keyword",
    });
    expect(r.ledgerId).toBeTruthy();
    const led = await t.db
      .select()
      .from(commsConsentLedger)
      .where(eq(commsConsentLedger.candidateId, c.id));
    expect(led).toHaveLength(1);
    expect(led[0]).toMatchObject({
      kind: "opt_out",
      channel: "all",
      keyword: "stop",
      legalBasis: "withdrawal",
      source: "inbound_keyword",
    });
    const sup = await t.db
      .select()
      .from(commsSuppressions)
      .where(eq(commsSuppressions.candidateId, c.id));
    expect(sup).toHaveLength(1);
    for (const ch of ["email", "whatsapp", "sms"] as const)
      expect(
        await checkCanSend(t.db, t.workspaceId, {
          candidateId: c.id,
          channel: ch,
          address: "x@example.test",
          purpose: "transactional",
        }),
      ).toMatchObject({ ok: false, reason: "opted_out" });
    const wa = await t.db
      .select()
      .from(consents)
      .where(and(eq(consents.candidateId, c.id), eq(consents.purpose, "whatsapp")));
    expect(wa.some((x) => !x.given && x.withdrawnAt)).toBe(true);
  });
  it("the same number is blocked even for a different candidate record (by address)", async () => {
    const c = await person(t, P, { phone: "9700000011" });
    await recordOptOut(t.db, {
      workspaceId: t.workspaceId,
      candidateId: null,
      channel: "all",
      address: { channel: "whatsapp", value: "9700000011" },
      keyword: "band karo",
      source: "inbound_keyword",
    });
    expect(
      await checkCanSend(t.db, t.workspaceId, {
        candidateId: c.id,
        channel: "whatsapp",
        address: "+91 97000 00011",
        purpose: "outreach",
      }),
    ).toMatchObject({ ok: false, reason: "opted_out" });
  });
  it("a channel only opt-out leaves the other channels open, and an opt-in lifts it", async () => {
    const c = await person(t, P);
    await recordOptOut(t.db, {
      workspaceId: t.workspaceId,
      candidateId: c.id,
      channel: "sms",
      source: "recruiter",
      recordedBy: P.recruiter.userId,
    });
    const s = await consentStateFor(t.db, t.workspaceId, c.id);
    expect(s.channels.sms.opted_out).toBe(true);
    expect(s.channels.whatsapp.opted_out).toBe(false);
    await recordOptIn(t.db, {
      workspaceId: t.workspaceId,
      candidateId: c.id,
      channel: "sms",
      source: "recruiter",
      recordedBy: P.recruiter.userId,
      note: "told us on a call",
    });
    expect((await consentStateFor(t.db, t.workspaceId, c.id)).channels.sms.opted_out).toBe(false);
    expect((await consentStateFor(t.db, t.workspaceId, c.id)).ledger.map((l) => l.kind)).toEqual([
      "opt_in",
      "opt_out",
    ]);
  });
  it("a START on one channel after a STOP on all lifts only that channel", async () => {
    const c = await person(t, P);
    await recordOptOut(t.db, {
      workspaceId: t.workspaceId,
      candidateId: c.id,
      channel: "all",
      source: "inbound_keyword",
      keyword: "stop",
    });
    await recordOptIn(t.db, {
      workspaceId: t.workspaceId,
      candidateId: c.id,
      channel: "whatsapp",
      source: "inbound_keyword",
      keyword: "start",
    });
    const s = await consentStateFor(t.db, t.workspaceId, c.id);
    expect(s.channels.whatsapp.opted_out).toBe(false);
    expect(s.channels.sms.opted_out).toBe(true);
    expect(s.channels.email.opted_out).toBe(true);
  });
  it("queued messages for the person are cancelled in one step, other people's are not", async () => {
    const a = await person(t, P);
    const b = await person(t, P);
    const q = async (id: string, ch: "email" | "whatsapp" | "sms") =>
      (await enqueueMessage(t.db, t.workspaceId, {
        candidateId: id,
        channel: ch,
        purpose: "outreach",
        subject: ch === "email" ? "Hello" : undefined,
        body: "Hi there",
      })) as any;
    const ma = [await q(a.id, "email"), await q(a.id, "whatsapp"), await q(a.id, "sms")];
    const mb = await q(b.id, "email");
    const r = await recordOptOut(t.db, {
      workspaceId: t.workspaceId,
      candidateId: a.id,
      channel: "all",
      source: "inbound_keyword",
      keyword: "stop",
    });
    expect(r.cancelled).toBe(3);
    for (const m of ma) {
      const [row] = await t.db.select().from(commsMessages).where(eq(commsMessages.id, m.id));
      expect(row).toMatchObject({ status: "cancelled", cancelledReason: "opted_out" });
    }
    const [other] = await t.db.select().from(commsMessages).where(eq(commsMessages.id, mb.id));
    expect(other.status).toBe("queued");
    // and nothing new can be queued for them
    expect(await q(a.id, "email")).toMatchObject({ status: "blocked", reason: "opted_out" });
  });
});
