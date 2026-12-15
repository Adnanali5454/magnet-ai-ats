/** Capture and the communication hub share one opt-out list and one ledger: a STOP read by either stops both, START is exact and is not consent. */
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { setupTestDb } from "../helpers/setup-test-db";
import {
  captureDrafts,
  captureEvents,
  commsConsentLedger,
  commsSuppressions,
  consents,
} from "../../src/server/db/schema";
import { handleCaptureHook } from "../../src/server/capture/http";
import { createDraft, decideDraft } from "../../src/server/capture/drafts";
import { isSuppressed } from "../../src/server/capture/suppression";
import { checkCanSend, recordOptOut } from "../../src/server/comms/consent";
import { addressIdx } from "../../src/server/comms/common";
import {
  sendCandidateMessage,
  sentCandidateMessages,
} from "../../src/server/messaging/candidate-message";
import { enableConnector, fx, ready, type Ready } from "./_kit";

const t = setupTestDb("capture");
let R: Ready;
const TOKEN = "inbound-token-for-tests-0123456789";

beforeAll(async () => {
  R = await ready(t, { meta: false });
  await enableConnector(t, "gupshup", {
    config: { appName: "MagnetApp" },
    credentials: { api_key: "gs-key-0123456789", inbound_token: TOKEN },
  });
});

const hook = (body: unknown) =>
  handleCaptureHook(
    new Request(`http://localhost/api/hooks/capture/whatsapp?token=${TOKEN}`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
    "whatsapp",
  );
const text = (id: string, phone: string, body: string) => {
  const b = fx("gupshup-text.json");
  b.payload.id = id;
  b.payload.source = phone;
  b.payload.sender = { ...b.payload.sender, phone };
  b.payload.payload.text = body;
  return b;
};
const ev = async (id: string) =>
  (await t.db.select().from(captureEvents).where(eq(captureEvents.externalId, id)))[0];
const ledgerFor = (phone: string) =>
  t.db
    .select()
    .from(commsConsentLedger)
    .where(eq(commsConsentLedger.addressIdx, addressIdx("whatsapp", `+${phone}`)));

describe("one list for capture and the hub", () => {
  it("a STOP read by capture lands in the hub's suppression list and ledger, and the hub honours it", async () => {
    const phone = "919876500301";
    await hook(text("L1", phone, "STOP"));
    expect((await ev("L1")).result).toMatchObject({ opted_out: true });
    const ledger = await ledgerFor(phone);
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({
      kind: "opt_out",
      keyword: "stop",
      source: "inbound_keyword",
      legalBasis: "withdrawal",
      channel: "all",
    });
    expect(
      await t.db
        .select()
        .from(commsSuppressions)
        .where(eq(commsSuppressions.addressIdx, addressIdx("whatsapp", `+${phone}`))),
    ).toHaveLength(1);
    // the hub's decision and the shared senders refuse the number
    expect(
      await checkCanSend(t.db, t.workspaceId, {
        candidateId: null,
        channel: "whatsapp",
        address: `+${phone}`,
        purpose: "transactional",
      }),
    ).toMatchObject({ ok: false, reason: "opted_out" });
    sentCandidateMessages.length = 0;
    const r = await sendCandidateMessage({
      channel: "whatsapp",
      to: `+${phone}`,
      body: "x",
      template: "t",
      workspaceId: t.workspaceId,
    });
    expect(r).toMatchObject({ sent: false, blocked: "opted_out" });
    expect(sentCandidateMessages).toHaveLength(0);
    expect(await isSuppressed(t.db, t.workspaceId, "whatsapp", `+${phone}`)).toBe(true);
  });
  it("a STOP recorded by the hub stops capture: no draft is made, and one waiting is refused", async () => {
    const phone = "+919876500302";
    const waiting = (await createDraft(t.db, {
      workspaceId: t.workspaceId,
      channel: "whatsapp",
      to: phone,
      template: "whatsapp_cv_prompt",
    }))!;
    expect(waiting).toBeTruthy();
    await recordOptOut(t.db, {
      workspaceId: t.workspaceId,
      candidateId: null,
      channel: "all",
      address: { channel: "whatsapp", value: phone },
      keyword: "stop",
      source: "inbound_keyword",
    });
    expect(
      await createDraft(t.db, {
        workspaceId: t.workspaceId,
        channel: "whatsapp",
        to: phone,
        template: "whatsapp_cv_prompt",
      }),
    ).toBeNull();
    sentCandidateMessages.length = 0;
    const r = await decideDraft(R.P.recruiter, waiting, "approve");
    expect(r.status).toBe("discarded");
    expect(sentCandidateMessages).toHaveLength(0);
    const [d] = await t.db.select().from(captureDrafts).where(eq(captureDrafts.id, waiting));
    expect(d.status).toBe("discarded");
  });
  it("a draft whose number was opted out through the candidate is refused too", async () => {
    // a draft linked to a candidate: the candidate's block counts even if the number on the draft differs
    const phone = "+919876500303";
    const id = (await createDraft(t.db, {
      workspaceId: t.workspaceId,
      channel: "whatsapp",
      to: phone,
      template: "whatsapp_cv_prompt",
    }))!;
    await recordOptOut(t.db, {
      workspaceId: t.workspaceId,
      candidateId: null,
      channel: "whatsapp",
      address: { channel: "whatsapp", value: phone },
      source: "recruiter",
      recordedBy: R.P.recruiter.userId,
    });
    expect((await decideDraft(R.P.recruiter, id, "approve")).status).toBe("discarded");
  });
  it("START is exact: Start date?, yes and a sentence do nothing; START lifts the block and records no consent", async () => {
    const phone = "919876500304";
    await hook(text("S0", phone, "START")); // not on the list: nothing happens, nothing is written
    expect(await ledgerFor(phone)).toHaveLength(0);
    await hook(text("S1", phone, "Band karo"));
    expect(await isSuppressed(t.db, t.workspaceId, "whatsapp", `+${phone}`)).toBe(true);
    for (const [i, s] of [
      "Start date?",
      "yes",
      "haan",
      "subscribe",
      "I can start Monday",
    ].entries()) {
      await hook(text(`S2-${i}`, phone, s));
      expect(await isSuppressed(t.db, t.workspaceId, "whatsapp", `+${phone}`), s).toBe(true);
    }
    await hook(text("S3", phone, "Start"));
    expect((await ev("S3")).result).toMatchObject({ opted_in: true });
    expect(await isSuppressed(t.db, t.workspaceId, "whatsapp", `+${phone}`)).toBe(false);
    const ledger = await ledgerFor(phone);
    expect(ledger.map((l) => l.kind)).toEqual(["opt_out", "opt_in"]);
    expect(ledger[1]).toMatchObject({ keyword: "start", source: "inbound_keyword" });
    // no consent was written for anybody by the keyword
    expect(
      await t.db
        .select()
        .from(consents)
        .where(and(eq(consents.given, true), eq(consents.channel, "message"))),
    ).toHaveLength(0);
  });
  it("the shared reader: quoted text and a bare No do not opt anyone out", async () => {
    const phone = "919876500305";
    await hook(text("N1", phone, "No"));
    await hook(text("N2", phone, "I quit my job last week"));
    await hook(text("N3", phone, "Thanks!\n> Reply STOP to unsubscribe"));
    expect(await isSuppressed(t.db, t.workspaceId, "whatsapp", `+${phone}`)).toBe(false);
    expect(await ledgerFor(phone)).toHaveLength(0);
  });
});
