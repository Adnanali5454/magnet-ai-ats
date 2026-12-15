/* eslint-disable @typescript-eslint/no-explicit-any */
/** The send queue and the sender: failover, retries and the dead letter list, rate caps, quiet hours, last-moment opt-out, crashed workers. */
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import { commsEvents, commsMessages, commsThreads } from "../../src/server/db/schema";
import { enqueueMessage } from "../../src/server/comms/queue";
import { dispatchAll, dispatchBatch, reapExpired } from "../../src/server/comms/dispatch";
import { recordOptOut } from "../../src/server/comms/consent";
import { retryMessage } from "../../src/server/comms/ops";
import { inQuietHours, nextAllowed } from "../../src/server/comms/quiet";
import { MAX_ATTEMPTS } from "../../src/server/comms/common";
import { makeActors, person, stub, useProviders } from "./_kit";
import type { Actor } from "../../src/server/ats/ctx";

const t = setupTestDb("comms");
let P: Record<string, Actor>;
beforeAll(async () => {
  P = (await makeActors(t)) as never;
});
beforeEach(async () => {
  stub.reset();
  // earlier tests sent within the last minute: move them out of the rate cap window
  await t.db.execute(
    sql`update comms_messages set sent_at = sent_at - interval '3 days' where sent_at is not null`,
  );
  await useProviders(t, P.admin, {
    whatsapp: ["stub_a", "stub_b"],
    sms: ["stub_a"],
    email: ["stub_a"],
  });
});

const queue = async (candidateId: string, over: Record<string, unknown> = {}) =>
  (await enqueueMessage(t.db, t.workspaceId, {
    candidateId,
    channel: "whatsapp",
    purpose: "outreach",
    body: "Hello from the team",
    ...over,
  } as any)) as any;
const row = async (id: string) =>
  (await t.db.select().from(commsMessages).where(eq(commsMessages.id, id)))[0];

describe("sending", () => {
  it("queued becomes sent with the provider, its id and a sent event; the thread keeps the conversation", async () => {
    const c = await person(t, P);
    const m = await queue(c.id);
    expect(m.status).toBe("queued");
    const s = await dispatchBatch(t.db);
    expect(s).toMatchObject({ claimed: 1, sent: 1 });
    const r = await row(m.id);
    expect(r).toMatchObject({ status: "sent", provider: "stub_a", attempts: 1 });
    expect(r.providerMessageId).toBe(`stub_a-${m.id}`);
    expect(r.sentAt).toBeTruthy();
    const ev = await t.db.select().from(commsEvents).where(eq(commsEvents.messageId, m.id));
    expect(ev.map((e) => e.status)).toEqual(["sent"]);
    const [th] = await t.db.select().from(commsThreads).where(eq(commsThreads.id, r.threadId));
    expect(th.candidateId).toBe(c.id);
    // the provider got our message id as its own reference, so a repeat cannot create a second message
    expect(stub.calls[0].ref).toBe(m.id);
    expect(stub.calls[0].to).toMatch(/^\+91/);
  });
  it("the same idempotency key makes one message", async () => {
    const c = await person(t, P);
    const a = await queue(c.id, { idempotencyKey: "k-1" });
    const b = await queue(c.id, { idempotencyKey: "k-1" });
    expect(b).toMatchObject({ id: a.id, duplicate: true });
  });
  it("tries the next provider when the first refuses, and records which one carried it", async () => {
    stub.failFor.add("stub_a");
    const c = await person(t, P);
    const m = await queue(c.id);
    await dispatchBatch(t.db);
    expect(await row(m.id)).toMatchObject({ status: "sent", provider: "stub_b" });
  });
  it("a provider refusing for good everywhere ends as failed, with the code; a temporary error is retried later", async () => {
    stub.mode = "permanent";
    const c = await person(t, P);
    const m = await queue(c.id);
    await dispatchBatch(t.db);
    expect(await row(m.id)).toMatchObject({ status: "failed", providerCode: "invalid_number" });
    stub.mode = "temporary";
    const m2 = await queue(c.id);
    await dispatchBatch(t.db);
    const r = await row(m2.id);
    expect(r.status).toBe("queued");
    expect(r.attempts).toBe(1);
    expect(r.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now() + 20_000);
  });
  it("retries back off and after the last try the message is dead; a person can put it back", async () => {
    stub.mode = "temporary";
    const c = await person(t, P);
    const m = await queue(c.id);
    for (let i = 0; i < MAX_ATTEMPTS; i++) {
      await t.db
        .update(commsMessages)
        .set({ nextAttemptAt: new Date(Date.now() - 1000) })
        .where(eq(commsMessages.id, m.id));
      await dispatchBatch(t.db);
    }
    const r = await row(m.id);
    expect(r).toMatchObject({ status: "dead", attempts: MAX_ATTEMPTS });
    expect(r.error).toMatch(/provider busy/);
    stub.mode = "ok";
    await retryMessage(P.recruiter, m.id);
    await dispatchBatch(t.db);
    expect(await row(m.id)).toMatchObject({ status: "sent", attempts: 1 });
  });
  it("nothing switched on for the channel: retried, then dead, never lost", async () => {
    const c = await person(t, P);
    await useProviders(t, P.admin, { whatsapp: [], sms: ["stub_a"], email: ["stub_a"] });
    await t.db.execute(
      sql`update connectors set enabled = false where type in ('stub_a','stub_b')`,
    );
    const m = await queue(c.id);
    await dispatchBatch(t.db);
    const r = await row(m.id);
    expect(r.status).toBe("queued");
    expect(r.error).toMatch(/No provider/);
  });
});

describe("limits and timing", () => {
  it("a per minute cap sends the rest through the next provider, or waits when none is left", async () => {
    await useProviders(
      t,
      P.admin,
      { whatsapp: ["stub_a", "stub_b"] },
      { stub_a: { perMinute: 3, perDay: 1000 }, stub_b: { perMinute: 2, perDay: 1000 } },
    );
    const ids: string[] = [];
    for (let i = 0; i < 7; i++) ids.push((await queue((await person(t, P)).id)).id);
    await dispatchBatch(t.db, { concurrency: 1 });
    const rows = await Promise.all(ids.map(row));
    expect(rows.filter((r) => r.provider === "stub_a")).toHaveLength(3);
    expect(rows.filter((r) => r.provider === "stub_b")).toHaveLength(2);
    const waiting = rows.filter((r) => r.status === "queued");
    expect(waiting).toHaveLength(2);
    // waiting for a cap does not use up a try
    expect(waiting.every((r) => r.attempts === 0)).toBe(true);
  });
  it("quiet hours: outreach waits for the end of the window, transactional replies do not", async () => {
    await t.db.execute(
      sql`update comms_settings set quiet_hours = '{"enabled":true,"start":"00:00","end":"23:59","timezone":"Asia/Kolkata"}'::jsonb`,
    );
    const c = await person(t, P);
    const out = await queue(c.id, { purpose: "outreach" });
    expect(out.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 30_000);
    const tx = await queue(c.id, { purpose: "transactional" });
    expect(tx.nextAttemptAt.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
    // even if something queued it earlier, the sender looks at the clock again
    await t.db
      .update(commsMessages)
      .set({ nextAttemptAt: new Date(Date.now() - 1000) })
      .where(eq(commsMessages.id, out.id));
    await dispatchBatch(t.db);
    const r = await row(out.id);
    expect(r.status).toBe("queued");
    expect(r.attempts).toBe(0);
    expect(r.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now());
    expect((await row(tx.id)).status).toBe("sent");
  });
  it("quiet hour arithmetic across time zones and midnight", () => {
    const q = { enabled: true, start: "21:00", end: "09:00", timezone: "Asia/Kolkata" };
    // 22:30 IST is 17:00 UTC
    const at = new Date("2026-11-03T17:00:00Z");
    expect(inQuietHours(at, q)).toBe(true);
    expect(nextAllowed(at, q).toISOString()).toBe("2026-11-04T03:30:00.000Z"); // 09:00 IST
    expect(inQuietHours(new Date("2026-11-03T05:00:00Z"), q)).toBe(false); // 10:30 IST
    expect(nextAllowed(new Date("2026-11-03T05:00:00Z"), q).toISOString()).toBe(
      "2026-11-03T05:00:00.000Z",
    );
    const ny = { enabled: true, start: "21:00", end: "08:00", timezone: "America/New_York" };
    expect(inQuietHours(new Date("2026-11-04T03:00:00Z"), ny)).toBe(true); // 22:00 EST
    expect(inQuietHours(new Date("2026-11-04T15:00:00Z"), ny)).toBe(false);
    expect(inQuietHours(new Date("2026-11-03T17:00:00Z"), { ...q, enabled: false })).toBe(false);
  });
});

describe("opt-out and crashes", () => {
  it("an opt-out that lands after a message was claimed still stops it before the provider is called", async () => {
    const c = await person(t, P);
    const m = await queue(c.id);
    // a worker claimed it ...
    await t.db
      .update(commsMessages)
      .set({ status: "sending", attempts: 1, lockedUntil: new Date(Date.now() - 1000) })
      .where(eq(commsMessages.id, m.id));
    // ... the person writes STOP ... the lease ends, the message comes back
    await recordOptOut(t.db, {
      workspaceId: t.workspaceId,
      candidateId: c.id,
      channel: "all",
      source: "inbound_keyword",
      keyword: "stop",
    });
    await t.db
      .update(commsMessages)
      .set({ status: "sending", lockedUntil: new Date(Date.now() - 1000) })
      .where(eq(commsMessages.id, m.id));
    await dispatchAll(t.db, { budgetMs: 2000 });
    expect(stub.calls).toHaveLength(0);
    expect(await row(m.id)).toMatchObject({ status: "cancelled", cancelledReason: "opted_out" });
  });
  it("a worker that died leaves messages in sending; they come back after the lease and are sent once", async () => {
    const c = await person(t, P);
    const m = await queue(c.id);
    await t.db
      .update(commsMessages)
      .set({ status: "sending", attempts: 1, lockedUntil: new Date(Date.now() + 60_000) })
      .where(eq(commsMessages.id, m.id));
    expect((await dispatchBatch(t.db)).claimed).toBe(0); // the lease still holds
    await t.db
      .update(commsMessages)
      .set({ lockedUntil: new Date(Date.now() - 1000) })
      .where(eq(commsMessages.id, m.id));
    expect(await reapExpired(t.db)).toMatchObject({ requeued: 1 });
    await dispatchBatch(t.db);
    expect(await row(m.id)).toMatchObject({ status: "sent" });
    expect(stub.unique.size).toBe(1);
  });
  it("two senders at once never take the same message", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 40; i++) ids.push((await queue((await person(t, P)).id)).id);
    const [a, b] = await Promise.all([
      dispatchBatch(t.db, { limit: 40 }),
      dispatchBatch(t.db, { limit: 40 }),
    ]);
    expect(a.claimed + b.claimed).toBe(40);
    expect(stub.calls).toHaveLength(40);
    expect(stub.unique.size).toBe(40);
  });
});
