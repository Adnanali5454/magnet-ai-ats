/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Phase 6 part A pass marks, measured:
 *   1. 10,000 messages through the queue with no loss and every delivery status recorded, with a worker that dies mid-batch,
 *      a provider that accepts and then drops the connection, and every webhook delivered twice and out of order.
 *   2. An opt-out is honoured on every channel within 1 minute, including a queued bulk send and running sequences.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import { commsEvents, commsMessages } from "../../src/server/db/schema";
import { enqueueMany, enqueueMessage } from "../../src/server/comms/queue";
import { dispatchAll, dispatchBatch, reapExpired } from "../../src/server/comms/dispatch";
import { recordProviderEvents } from "../../src/server/comms/webhooks";
import { handleCommsHook } from "../../src/server/comms/hook";
import { webhookToken } from "../../src/server/comms/webhook-auth";
import { loadContact } from "../../src/server/comms/common";
import * as S from "../../src/server/comms/sequences";
import * as B from "../../src/server/comms/bulk";
import * as T from "../../src/server/comms/templates";
import { ProviderError, type ParsedEvent } from "../../src/server/comms/providers/types";
import { makeActors, person, stub, useProviders } from "./_kit";
import { registerConnector } from "../../src/server/connectors/registry";
import { z } from "zod";
import type { Actor } from "../../src/server/ats/ctx";

const t = setupTestDb("comms");
let P: Record<string, Actor>;

// a third provider for the load test: it accepts everything, but sometimes the connection drops after it accepted
const accepted = new Map<string, string>(); // our reference -> provider id (a provider that honours references)
let dropAfterAccept = 0;
let flaky = 0;
let crashRoll = 0;
registerConnector({
  id: "load_stub",
  name: "load_stub",
  group: "Messaging",
  icon: "terminal",
  description: "load test provider",
  availability: "live",
  endpointsVerified: true,
  auth: "internal",
  noCredentialsNeeded: true,
  configSchema: z.object({}),
  credentials: [],
  channels: Object.fromEntries(
    ["email", "whatsapp", "sms"].map((ch) => [
      ch,
      async (_c: any, m: any) => {
        const ref = String(m.params.clientRef);
        crashRoll++;
        if (crashRoll % 53 === 0) throw new ProviderError("provider busy", false, "503"); // 1 in 53 fails for a moment
        let id = accepted.get(ref);
        if (!id) {
          id = `ls-${accepted.size + 1}`;
          accepted.set(ref, id);
        }
        flaky++;
        if (flaky % 97 === 0) {
          dropAfterAccept++;
          throw new ProviderError("connection reset after accept", false, "reset"); // accepted, but we never heard
        }
        return { providerMessageId: id };
      },
    ]),
  ),
  async test() {
    return { ok: true, message: "ok" };
  },
});

beforeAll(async () => {
  P = (await makeActors(t)) as never;
});

describe("10,000 messages a day", () => {
  it("go through the queue with nothing lost and every delivery status recorded, through a crash and duplicate webhooks", async () => {
    stub.reset();
    await useProviders(t, P.admin, {
      whatsapp: ["load_stub", "stub_b"],
      sms: ["load_stub"],
      email: ["load_stub"],
    });
    const N = 10_000;
    const PEOPLE = 500;
    const people = [] as { id: string; contact: any }[];
    for (let i = 0; i < PEOPLE; i++) {
      const c = await person(t, P);
      people.push({ id: c.id, contact: await loadContact(t.db, t.workspaceId, c.id) });
    }
    const channels = ["email", "whatsapp", "sms"] as const;

    // 1. queue 10,000 messages
    const t0 = Date.now();
    const items = Array.from({ length: N }, (_, i) => {
      const p = people[i % PEOPLE];
      const ch = channels[i % 3];
      return {
        candidateId: p.id,
        channel: ch,
        purpose: "outreach" as const,
        subject: ch === "email" ? `Update ${i}` : undefined,
        body: `Message number ${i}`,
        idempotencyKey: `load-${i}`,
        contact: p.contact,
      };
    });
    const queuedRows: any[] = [];
    for (let a = 0; a < N; a += 1000)
      queuedRows.push(...(await enqueueMany(t.db, t.workspaceId, items.slice(a, a + 1000))));
    expect(queuedRows.every((r) => r.status === "queued")).toBe(true);
    const ids: string[] = queuedRows.map((r) => r.id);
    const tQueue = Date.now() - t0;

    // 2. a worker dies in the middle: it claimed 300 messages and never finished them
    await t.db.execute(sql`
        update comms_messages set status = 'sending', attempts = attempts + 1, locked_until = now() - interval '5 seconds'
        where id in (select id from comms_messages where status = 'queued' order by created_at limit 300)`);

    // 3. three workers send until the queue is empty; "time passes" between rounds so retries come due
    const t1 = Date.now();
    let rounds = 0;
    for (;;) {
      rounds++;
      await Promise.all([
        dispatchAll(t.db, { budgetMs: 120_000, concurrency: 8 }),
        dispatchAll(t.db, { budgetMs: 120_000, concurrency: 8 }),
        dispatchAll(t.db, { budgetMs: 120_000, concurrency: 8 }),
      ]);
      const left = (await t.db.execute(
        sql`select count(*)::int n from comms_messages where status in ('queued','sending')`,
      )) as unknown as { n: number }[];
      if (left[0].n === 0 || rounds > 12) break;
      await t.db.execute(
        sql`update comms_messages set next_attempt_at = now() - interval '1 second', locked_until = now() - interval '1 second' where status in ('queued','sending')`,
      );
      await reapExpired(t.db);
    }
    const tSend = Date.now() - t1;

    // nothing waiting, nothing stuck, nothing lost
    const counts = (await t.db.execute(
      sql`select status, count(*)::int n from comms_messages where direction = 'out' and idempotency_key like 'load-%' group by 1`,
    )) as unknown as { status: string; n: number }[];
    const by = Object.fromEntries(counts.map((c) => [c.status, c.n]));
    expect(by.queued ?? 0).toBe(0);
    expect(by.sending ?? 0).toBe(0);
    expect(by.dead ?? 0).toBe(0);
    expect(by.failed ?? 0).toBe(0);
    expect(by.sent).toBe(N);
    // the provider holds each message once even though some answers were lost (references make a repeat harmless)
    // (a message that failed three times on the first provider moves to the next one; that is the only way it could be there twice)
    const everyRef = new Set([...accepted.keys(), ...stub.unique]);
    expect(everyRef.size).toBe(N);
    const twice = [...accepted.keys()].filter((r) => stub.unique.has(r)).length;
    expect(twice).toBeLessThan(30); // only messages that failed three times on one provider move on, so a handful at most
    expect(dropAfterAccept).toBeGreaterThan(50);

    // 4. delivery statuses from the provider: sent, delivered for all, read for 60%, a few failures; every event twice, shuffled
    const rows = await t.db
      .select({
        id: commsMessages.id,
        pm: commsMessages.providerMessageId,
        provider: commsMessages.provider,
      })
      .from(commsMessages)
      .where(inArray(commsMessages.id, ids));
    const providerOf = new Map(rows.map((r) => [r.pm!, r.provider]));
    const events: ParsedEvent[] = [];
    const expected = new Map<string, string>();
    rows.forEach((r, i) => {
      const base = 1_800_000_000_000 + i;
      events.push({
        eventId: `${r.pm}:sent`,
        providerMessageId: r.pm,
        status: "sent",
        at: new Date(base),
      });
      if (i % 50 === 0) {
        events.push({
          eventId: `${r.pm}:failed`,
          providerMessageId: r.pm,
          status: "failed",
          code: "470",
          reason: "not reachable",
          at: new Date(base + 1000),
        });
        expected.set(r.id, "failed");
      } else {
        events.push({
          eventId: `${r.pm}:delivered`,
          providerMessageId: r.pm,
          status: "delivered",
          at: new Date(base + 1000),
        });
        expected.set(r.id, "delivered");
        if (i % 5 < 3) {
          events.push({
            eventId: `${r.pm}:read`,
            providerMessageId: r.pm,
            status: "read",
            at: new Date(base + 2000),
          });
          expected.set(r.id, "read");
        }
      }
    });
    const uniqueEvents = events.length;
    const doubled = [...events, ...events].sort(() => Math.random() - 0.5);
    const t2 = Date.now();
    let dup = 0;
    for (let i = 0; i < doubled.length; i += 400) {
      const chunk = doubled.slice(i, i + 400);
      for (const prov of ["load_stub", "stub_b"]) {
        const mine = chunk.filter((e) => providerOf.get(e.providerMessageId!) === prov);
        if (!mine.length) continue;
        const res = await recordProviderEvents(t.db, t.workspaceId, prov, mine);
        dup += res.duplicates;
      }
    }
    const tEvents = Date.now() - t2;
    expect(dup).toBe(uniqueEvents);
    const recorded = (
      await t.db
        .select({ n: sql<number>`count(*)::int` })
        .from(commsEvents)
        .where(
          and(
            inArray(commsEvents.provider, ["load_stub", "stub_b"]),
            sql`${commsEvents.providerEventId} !~ '^(send|retry|fail|cancel):'`,
          ),
        )
    )[0].n;
    expect(recorded).toBe(uniqueEvents);
    const finals = await t.db
      .select({ id: commsMessages.id, status: commsMessages.status })
      .from(commsMessages)
      .where(inArray(commsMessages.id, ids));
    // the provider's own report decides the final state, whatever order it arrived in
    expect(finals.filter((f) => f.status !== expected.get(f.id))).toHaveLength(0);
    const dist = finals.reduce(
      (a: Record<string, number>, f) => ((a[f.status] = (a[f.status] ?? 0) + 1), a),
      {},
    );
    // every message has at least a sent event and one final event
    const noEvents = (await t.db.execute(
      sql`select count(*)::int n from comms_messages m where m.idempotency_key like 'load-%' and not exists (select 1 from comms_events e where e.message_id = m.id)`,
    )) as unknown as { n: number }[];
    expect(noEvents[0].n).toBe(0);
    process.stderr.write(
      `[comms load] ${N} messages: queued in ${tQueue} ms (${Math.round((N / tQueue) * 1000)}/s), sent by 3 workers in ${tSend} ms (${Math.round((N / tSend) * 1000)}/s, ${rounds} rounds), ` +
        `${dropAfterAccept} answers lost after accept (${twice} reached two providers), ${uniqueEvents} delivery events x2 recorded in ${tEvents} ms (${dup} duplicates ignored). Final: ${JSON.stringify(dist)}. ` +
        `10,000 a day is 0.12 per second.\n`,
    );
  }, 600_000);

  it("the real webhook door takes the same batch twice and records it once", async () => {
    const id = `door-${Date.now()}`;
    const c = await person(t, P);
    const m: any = await enqueueMessage(t.db, t.workspaceId, {
      candidateId: c.id,
      channel: "whatsapp",
      purpose: "outreach",
      body: "door",
    });
    await dispatchBatch(t.db);
    const [row] = await t.db.select().from(commsMessages).where(eq(commsMessages.id, m.id));
    // the load provider has no webhook parser; use Spur's envelope on a row that names it, which is how a Spur webhook would arrive
    await t.db
      .update(commsMessages)
      .set({ provider: "spur", providerMessageId: id })
      .where(eq(commsMessages.id, m.id));
    const doc = {
      events: [
        { id: `${id}-d`, message_id: id, status: "delivered", at: "2026-11-03T10:00:00Z" },
        { id: `${id}-r`, message_id: id, status: "read", at: "2026-11-03T10:01:00Z" },
      ],
    };
    const call = async () =>
      (
        await handleCommsHook(
          new Request("http://x/hooks", { method: "POST", body: JSON.stringify(doc) }),
          t.workspaceId,
          "spur",
          webhookToken(t.workspaceId, "spur"),
        )
      ).json() as Promise<any>;
    const a = await call();
    const b = await call();
    expect(a).toMatchObject({ received: 2, duplicates: 0, applied: 2 });
    expect(b).toMatchObject({ received: 2, duplicates: 2, applied: 0 });
    expect(
      (await t.db.select().from(commsMessages).where(eq(commsMessages.id, m.id)))[0].status,
    ).toBe("read");
    void row;
  });
});

describe("an opt-out within 1 minute, on every channel", () => {
  const BODY = { hours: 0 };
  void BODY;
  const hookIn = async (provider: string, payload: unknown) =>
    (
      await handleCommsHook(
        new Request("http://x/hooks", { method: "POST", body: JSON.stringify(payload) }),
        t.workspaceId,
        provider,
        webhookToken(t.workspaceId, provider),
      )
    ).json() as Promise<any>;
  const gupshupIn = (phone: string, text: string, id: string) => ({
    type: "message",
    timestamp: Date.now(),
    payload: {
      id,
      source: `91${phone}`,
      type: "text",
      payload: { text },
      sender: { phone: `91${phone}` },
    },
  });
  const CASES: { name: string; send: (c: any) => Promise<any> }[] = [
    {
      name: "STOP on WhatsApp",
      send: (c) =>
        hookIn("spur", {
          messages: [{ id: `s1-${c.id}`, from: `91${c.phone}`, channel: "whatsapp", text: "STOP" }],
        }),
    },
    {
      name: "Hindi on WhatsApp",
      send: (c) =>
        hookIn("spur", {
          messages: [
            { id: `s2-${c.id}`, from: `91${c.phone}`, channel: "whatsapp", text: "बंद करो" },
          ],
        }),
    },
    {
      name: "Hinglish on SMS",
      send: (c) =>
        hookIn("spur", {
          messages: [{ id: `s3-${c.id}`, from: `91${c.phone}`, channel: "sms", text: "mat bhejo" }],
        }),
    },
    {
      name: "unsubscribe by email",
      send: async (c) =>
        hookIn("email", {
          id: `e-${c.id}`,
          from: c.email,
          subject: "Re: hello",
          text: "Unsubscribe",
        }),
    },
    {
      name: "STOP on Gupshup WhatsApp",
      send: (c) => hookIn("gupshup", gupshupIn(c.phone, "STOP", `g-${c.id}`)),
    },
  ];
  for (const k of CASES)
    it(`${k.name}: nothing more goes out on email, WhatsApp or SMS; queued bulk rows, queued messages and the sequence stop`, async () => {
      stub.reset();
      accepted.clear();
      await useProviders(t, P.admin, { whatsapp: ["stub_a"], sms: ["stub_a"], email: ["stub_a"] });
      await t.db.execute(
        sql`update comms_messages set status = 'cancelled' where status = 'queued'`,
      );
      await t.db.execute(
        sql`update comms_enrollments set status = 'stopped', next_run_at = null where status = 'active'`,
      );
      const crowd: any[] = [];
      for (let i = 0; i < 25; i++) crowd.push(await person(t, P));
      const target = crowd[7];
      const contact = await loadContact(t.db, t.workspaceId, target.id);
      const full = { id: target.id, phone: (target as any).phone, email: contact!.email! };

      // a bulk send that was confirmed and is waiting
      const wa = (await T.createTemplate(P.recruiter, {
        key: `ld-wa-${Math.random().toString(36).slice(2, 8)}`,
        name: "Load WA",
        channel: "whatsapp",
        language: "en",
        category: "utility",
        body: "Hi {{candidate.first_name}}, an update",
      } as any)) as any;
      await T.submitTemplate(P.recruiter, wa.id, {
        provider: "stub_a",
        provider_template_id: `pt-${wa.id.slice(0, 8)}`,
      });
      await T.approveTemplate(P.admin, wa.id);
      const bulk: any = await B.createBulk(P.recruiter, {
        name: "Open day",
        channel: "whatsapp",
        template_id: wa.id,
        audience: { candidate_ids: crowd.map((c) => c.id) },
      });
      await B.confirmBulk(
        P.admin,
        bulk.id,
        { preview_hash: bulk.preview_hash, confirm: true },
        { viaSession: true },
      );
      // a running sequence, due now
      const em = (await T.createTemplate(P.recruiter, {
        key: `ld-em-${Math.random().toString(36).slice(2, 8)}`,
        name: "Load email",
        channel: "email",
        language: "en",
        category: "utility",
        subject: "Hello",
        body: "Hi {{candidate.first_name}}",
      } as any)) as any;
      await T.submitTemplate(P.recruiter, em.id, {});
      await T.approveTemplate(P.admin, em.id);
      const seq: any = await S.createSequence(P.recruiter, {
        name: `Drip ${k.name}`,
        steps: [
          { channel: "email", template_id: em.id, delay_hours: 0 },
          { channel: "whatsapp", template_id: wa.id, delay_hours: 1 },
        ],
      } as any);
      await S.setSequenceStatus(P.recruiter, seq.id, "active", { viaSession: true });
      for (const c of crowd) await S.enrolCandidate(P.recruiter, seq.id, { candidate_id: c.id });
      // plus plain queued messages on all three channels
      for (const ch of ["email", "sms", "whatsapp"] as const)
        await enqueueMessage(t.db, t.workspaceId, {
          candidateId: target.id,
          channel: ch,
          purpose: "outreach",
          subject: ch === "email" ? "Hi" : undefined,
          body: `Direct ${ch}`,
        });

      // the candidate writes STOP
      const T0 = Date.now();
      const r = await k.send(full);
      expect(r.ok).toBe(true);
      // what the cron would do in the next minute
      await t.db.execute(
        sql`update comms_enrollments set next_run_at = now() - interval '1 minute' where status = 'active'`,
      );
      await S.runDueEnrollments(t.db);
      await dispatchAll(t.db, { budgetMs: 30_000 });
      await t.db.execute(
        sql`update comms_enrollments set next_run_at = now() - interval '1 minute' where status = 'active'`,
      );
      await S.runDueEnrollments(t.db);
      await dispatchAll(t.db, { budgetMs: 30_000 });
      const elapsed = Date.now() - T0;

      const toTarget = stub.calls.filter((c) => [full.email, `+91${full.phone}`].includes(c.to));
      expect(toTarget, "nothing may reach the person after STOP").toHaveLength(0);
      expect(stub.calls.length).toBeGreaterThan(20); // everybody else was still served
      const mine = await t.db
        .select()
        .from(commsMessages)
        .where(and(eq(commsMessages.candidateId, target.id), eq(commsMessages.direction, "out")));
      expect(mine.length).toBeGreaterThanOrEqual(4);
      expect(mine.every((m) => ["cancelled", "blocked"].includes(m.status))).toBe(true);
      expect(mine.some((m) => m.bulkSendId === bulk.id && m.cancelledReason === "opted_out")).toBe(
        true,
      );
      const en = (await t.db.execute(
        sql`select status, stop_reason from comms_enrollments where candidate_id = ${target.id}`,
      )) as unknown as { status: string; stop_reason: string }[];
      expect(en[0]).toMatchObject({ status: "stopped", stop_reason: "opted_out" });
      expect(elapsed).toBeLessThan(60_000);
      process.stderr.write(
        `[comms opt-out] ${k.name}: honoured on all channels, bulk row, queued messages and sequence in ${elapsed} ms (limit 60000 ms)\n`,
      );
    }, 120_000);
});
