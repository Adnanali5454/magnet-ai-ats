/* eslint-disable @typescript-eslint/no-explicit-any */
import { setConnectorBypass } from "../../src/server/capture/gate";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { setupTestDb } from "../helpers/setup-test-db";
import { captureEvents } from "../../src/server/db/schema";
import {
  BACKOFF_MINUTES,
  MAX_ATTEMPTS,
  claim,
  dueEvents,
  purgePayloads,
  readPayload,
  recordEvent,
  reviveExhausted,
} from "../../src/server/capture/ledger";
import { overrideHandler, processEvent, sweepDue } from "../../src/server/capture/process";
import {
  alertIfStuck,
  dashboard,
  errorQueue,
  leadGuard,
  leadLatency,
} from "../../src/server/capture/health";
import { replayEvent, replayFailed, replayRaw } from "../../src/server/capture/replay";
import { PermanentError, safeCampaign } from "../../src/server/capture/common";
import { fx, installFetch, ready, sign, type Ready } from "./_kit";

const t = setupTestDb("capture");
let R: Ready;
let n = 0;
beforeAll(async () => {
  R = await ready(t);
  process.env.MAGNET_CAPTURE_INLINE = "off";
});
afterEach(() => {
  overrideHandler("paste", null);
  overrideHandler("sheets", null);
  vi.unstubAllGlobals();
});
const rec = (over: Record<string, unknown> = {}) =>
  recordEvent(t.db, {
    workspaceId: t.workspaceId,
    channel: "paste",
    externalId: `ext-${++n}`,
    payload: { who: "Someone Invented", email: "someone@example.test" },
    ...over,
  } as never);
const row = async (id: string) =>
  (await t.db.select().from(captureEvents).where(eq(captureEvents.id, id)))[0];

describe("the ledger", () => {
  it("writes each event once, encrypted, and says whether it was new", async () => {
    const a = await recordEvent(t.db, {
      workspaceId: t.workspaceId,
      channel: "sheets",
      externalId: "same-id",
      status: "skipped",
      payload: { email: "p@example.test" },
    });
    const b = await recordEvent(t.db, {
      workspaceId: t.workspaceId,
      channel: "sheets",
      externalId: "same-id",
      payload: { email: "other@example.test" },
    });
    expect(a.fresh).toBe(true);
    expect(b).toMatchObject({ fresh: false, id: a.id });
    const e = await row(a.id);
    expect(e.payloadEnc).not.toContain("example.test");
    expect(readPayload(e)).toEqual({ email: "p@example.test" }); // the first copy wins
    // same id on another channel is another event
    expect(
      (
        await recordEvent(t.db, {
          workspaceId: t.workspaceId,
          channel: "paste",
          externalId: "same-id",
          payload: {},
        })
      ).fresh,
    ).toBe(true);
  });
  it("only one worker can claim an event", async () => {
    const { id } = await rec();
    const results = await Promise.all([claim(t.db, id), claim(t.db, id), claim(t.db, id)]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect((await row(id)).attempts).toBe(1);
  });
  it("a worker that died holding an event does not strand it: the lock goes stale and the guard takes it", async () => {
    const { id } = await rec();
    expect(await claim(t.db, id)).toBe(true);
    expect(await claim(t.db, id)).toBe(false);
    await t.db
      .update(captureEvents)
      .set({ lockedAt: new Date(Date.now() - 11 * 60_000) })
      .where(eq(captureEvents.id, id));
    expect((await dueEvents(t.db)).map((e) => e.id)).toContain(id);
    overrideHandler("paste", async () => ({ status: "done", result: {} }));
    await sweepDue(t.db);
    expect((await row(id)).status).toBe("done");
  });
  it("backs off 1, 5, 30, 120 minutes and moves to the dead-letter view on the fifth failure", async () => {
    const { id } = await rec();
    overrideHandler("paste", async () => {
      throw new Error("provider down");
    });
    const waits: number[] = [];
    for (let i = 1; i <= MAX_ATTEMPTS; i++) {
      const r = await processEvent(t.db, id, { force: true });
      const e = await row(id);
      if (i < MAX_ATTEMPTS) {
        expect(r.status).toBe("failed");
        waits.push(Math.round((e.nextAttemptAt!.getTime() - Date.now()) / 60_000));
      } else expect(r.status).toBe("dead");
    }
    expect(waits).toEqual(
      BACKOFF_MINUTES.map((m) => m)
        .slice(0, 4)
        .map((m) => (m === 120 ? 120 : m)),
    );
    const e = await row(id);
    expect(e).toMatchObject({ status: "dead", attempts: 5, nextAttemptAt: null });
    expect(e.lastError).toBe("provider down");
    expect((await errorQueue(R.P.recruiter, "dead")).some((x) => x.id === id)).toBe(true);
  });
  it("a permanent error skips the waiting", async () => {
    const { id } = await rec();
    overrideHandler("paste", async () => {
      throw new PermanentError("The lead has nothing we can use");
    });
    expect((await processEvent(t.db, id)).status).toBe("dead");
    expect((await row(id)).attempts).toBe(1);
  });
  it("the guard picks up events nobody started and ones whose retry time came, but not fresh ones", async () => {
    const fresh = await rec();
    const old = await rec();
    await t.db
      .update(captureEvents)
      .set({ receivedAt: new Date(Date.now() - 5 * 60_000) })
      .where(eq(captureEvents.id, old.id));
    const ids = (await dueEvents(t.db)).map((e) => e.id);
    expect(ids).toContain(old.id);
    expect(ids).not.toContain(fresh.id);
    overrideHandler("paste", async () => ({ status: "done", result: {} }));
    const r = await sweepDue(t.db, new Date(Date.now() + 120_000));
    expect(r.processed).toBeGreaterThanOrEqual(2);
    expect((await row(fresh.id)).status).toBe("done");
  });
  it("empties old payloads of finished events and keeps those that still need a person", async () => {
    const done = await rec();
    const dead = await rec();
    overrideHandler("paste", async (_d, e) => {
      if (e.id === dead.id) throw new PermanentError("no");
      return { status: "done", result: {} };
    });
    await processEvent(t.db, done.id);
    await processEvent(t.db, dead.id);
    await t.db
      .update(captureEvents)
      .set({ processedAt: new Date(Date.now() - 40 * 86_400_000) })
      .where(eq(captureEvents.id, done.id));
    await t.db
      .update(captureEvents)
      .set({ processedAt: new Date(Date.now() - 40 * 86_400_000) })
      .where(eq(captureEvents.id, dead.id));
    expect(await purgePayloads(t.db, 30)).toBeGreaterThanOrEqual(1);
    expect((await row(done.id)).payloadEnc).toBeNull();
    expect((await row(dead.id)).payloadEnc).not.toBeNull();
  });
  it("a backfill revives only events that ran out of tries, never ones that can never succeed", async () => {
    const exhausted = await rec();
    const permanent = await rec();
    await t.db
      .update(captureEvents)
      .set({ status: "dead", attempts: MAX_ATTEMPTS, lastError: "provider down" })
      .where(eq(captureEvents.id, exhausted.id));
    await t.db
      .update(captureEvents)
      .set({ status: "dead", attempts: 1, lastError: "no email or phone" })
      .where(eq(captureEvents.id, permanent.id));
    expect(await reviveExhausted(t.db, permanent.id, { x: 1 })).toBe(false);
    expect(await reviveExhausted(t.db, exhausted.id, { lead: { id: "n" } })).toBe(true);
    const e = await row(exhausted.id);
    expect(e).toMatchObject({ status: "received", attempts: 0, lastError: null });
    expect(readPayload(e)).toEqual({ lead: { id: "n" } });
    expect(await reviveExhausted(t.db, exhausted.id, {})).toBe(false); // already revived
  });
  it("safeCampaign makes Meta campaign names usable", () => {
    expect(safeCampaign("Oct 2026 Backend (India)")).toBe("Oct-2026-Backend-India");
    expect(safeCampaign("  ")).toBeNull();
    expect(safeCampaign(undefined)).toBeNull();
    expect(safeCampaign("x".repeat(100))!.length).toBe(60);
  });
});

describe("dashboard and the lost-lead guard", () => {
  it("shows every channel, its last event and what is stuck; the guard turns red only for real trouble", async () => {
    const d: any = await dashboard(R.P.recruiter);
    expect(d.channels.map((c: any) => c.channel)).toEqual([
      "mailbox",
      "meta",
      "linkedin",
      "whatsapp",
      "paste",
      "sheets",
    ]);
    const meta = d.channels.find((c: any) => c.channel === "meta");
    expect(meta.status).toBe("ok");
    expect(d.channels.find((c: any) => c.channel === "linkedin").status).toBe("not_set_up");
    expect(d.channels.find((c: any) => c.channel === "paste").last_event_at).toBeTruthy();
    expect(d.channels.find((c: any) => c.channel === "paste").counts_24h.dead).toBeGreaterThan(0);
    expect(d.channels.find((c: any) => c.channel === "paste").status).toBe("error");
    expect(d.lost_lead_guard.dead).toBeGreaterThan(0);
    await expect(dashboard(R.P.viewer)).rejects.toThrow();
    await expect(dashboard(R.P.interviewer)).rejects.toThrow();
  });
  it("alerts once an hour when something has been stuck for 15 minutes", async () => {
    const e = await rec({ channel: "sheets" });
    await t.db
      .update(captureEvents)
      .set({ receivedAt: new Date(Date.now() - 20 * 60_000) })
      .where(eq(captureEvents.id, e.id));
    const g = await leadGuard(t.db, t.workspaceId);
    expect(g).toMatchObject({ stuck: true, ok: false });
    expect(g.oldest_overdue_minutes).toBeGreaterThanOrEqual(19);
    const { log } = await import("../../src/server/log");
    const warn = vi.spyOn(log, "warn");
    await alertIfStuck(t.db, t.workspaceId);
    await alertIfStuck(t.db, t.workspaceId);
    expect(warn.mock.calls.filter((c) => c[0] === "ops alert")).toHaveLength(1);
    warn.mockRestore();
  });
  it("measures how long a lead takes from arriving to being a candidate", async () => {
    const lat = await leadLatency(t.db, t.workspaceId, "paste");
    expect(lat.samples).toBeGreaterThan(0);
    expect(lat.p50_ms).not.toBeNull();
  });
});

describe("replay tool", () => {
  it("refuses to redo a finished event unless forced, and a forced run still makes no second candidate", async () => {
    installFetch([
      {
        test: /graph\.facebook\.com\/v21\.0\/RP1/,
        respond: () => ({
          ...fx("meta-lead.json"),
          id: "RP1",
          field_data: [
            { name: "full_name", values: ["Replay Person"] },
            { name: "email", values: ["replay.person@example.test"] },
          ],
        }),
      },
    ]);
    const { receiveMetaWebhook } = await import("../../src/server/capture/meta");
    const body = JSON.parse(JSON.stringify(fx("meta-webhook.json")));
    body.entry[0].changes[0].value.leadgen_id = "RP1";
    body.entry[0].changes[0].value.form_id = R.formId;
    const raw = JSON.stringify(body);
    await receiveMetaWebhook(
      t.db,
      t.workspaceId,
      raw,
      new Headers({ "x-hub-signature-256": sign(raw) }),
    );
    const [e] = await t.db.select().from(captureEvents).where(eq(captureEvents.externalId, "RP1"));
    await sweepDue(t.db, new Date(Date.now() + 120_000));
    const done = await row(e.id);
    expect(done.status, JSON.stringify([done.result, done.lastError])).toBe("done");
    expect(await replayEvent(R.P.recruiter, e.id)).toMatchObject({ replayed: false });
    expect(await replayEvent(R.P.recruiter, e.id, { force: true, dryRun: true })).toMatchObject({
      dry_run: true,
    });
    const forced = await replayEvent(R.P.recruiter, e.id, { force: true });
    expect(forced.replayed).toBe(true);
    const after = await row(e.id);
    expect(after.candidateId).toBe(done.candidateId);
    await expect(replayEvent(R.P.viewer, e.id)).rejects.toThrow();
  });
  it("replays a saved webhook body: new ids are recorded, ones already seen are skipped", async () => {
    const raw = JSON.stringify(fx("meta-webhook.json"));
    expect(await replayRaw(R.P.recruiter, "meta", raw, { dryRun: true })).toMatchObject({
      dry_run: true,
      count: 1,
    });
    const r1 = await replayRaw(R.P.recruiter, "meta", raw);
    expect(r1).toEqual({ recorded: 1, duplicates: 0 });
    expect(await replayRaw(R.P.recruiter, "meta", raw)).toEqual({ recorded: 0, duplicates: 1 });
    await expect(replayRaw(R.P.recruiter, "meta", "not json")).rejects.toThrow(/not JSON/);
    await expect(replayRaw(R.P.recruiter, "paste" as never, raw)).rejects.toThrow();
  });
  it("retries every failed and dead event of a channel in one go", async () => {
    setConnectorBypass("sheets", true); // no sheet connector in this suite: the stand-in handler does the work
    const a = await rec({ channel: "sheets" });
    overrideHandler("sheets", async () => {
      throw new PermanentError("bad");
    });
    await processEvent(t.db, a.id);
    expect((await row(a.id)).status).toBe("dead");
    overrideHandler("sheets", async () => ({ status: "done", result: {} }));
    expect(await replayFailed(R.P.recruiter, { channel: "sheets", dryRun: true })).toMatchObject({
      dry_run: true,
    });
    const r = (await replayFailed(R.P.recruiter, { channel: "sheets" })) as { done: number };
    expect(r.done).toBeGreaterThanOrEqual(1);
    expect((await row(a.id)).status).toBe("done");
    setConnectorBypass("sheets", false);
  });
});

vi.stubEnv("MAGNET_CAPTURE_INLINE", "off");
void sql;
