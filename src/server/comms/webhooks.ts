/**
 * Delivery status from the providers. Each event is stored once (unique provider event id), so a provider that delivers the same webhook twice,
 * or a retry of ours, changes nothing. A message only ever moves forward (queued, sent, delivered, read); a failure is final unless the
 * message was already delivered. Events for a message whose send has not been written yet wait in the events table and are applied when it is.
 * A batch of events is handled with a few queries: the messages are read once, the events are inserted in one statement, and each message is
 * updated once with the state its events add up to.
 */
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import type { Db } from "../db/client";
import { commsEvents, commsMessages, webhookSubscriptions } from "../db/schema";
import { emit } from "../webhooks/outbound";
import type { ParsedEvent } from "./providers/types";
import { STATUS_RANK } from "./common";

type Msg = typeof commsMessages.$inferSelect;
type Change = Partial<typeof commsMessages.$inferInsert>;
type Ev = Pick<ParsedEvent, "status" | "code" | "reason" | "at">;

async function emitSafe(db: Db, ws: string, type: string, data: Record<string, unknown>) {
  try {
    await emit(db, ws, type, data);
  } catch {
    /* the outbox logs it */
  }
}

/** What one event does to a message's state, or null when it changes nothing. Pure. */
function step(
  cur: Pick<Msg, "status" | "sentAt" | "deliveredAt" | "readAt">,
  e: Ev,
): Change | null {
  const at = e.at ?? new Date();
  if (e.status === "failed") {
    if (["delivered", "read", "failed", "dead", "cancelled"].includes(cur.status)) return null;
    return {
      status: "failed",
      failedAt: at,
      providerCode: e.code ?? null,
      error: e.reason ?? null,
      lockedUntil: null,
    };
  }
  const target =
    e.status === "sent" ? 3 : e.status === "delivered" ? 4 : e.status === "read" ? 5 : 0;
  if (!target || target <= (STATUS_RANK[cur.status] ?? 0)) return null;
  if (["cancelled", "dead", "failed"].includes(cur.status)) return null;
  const set: Change = { status: e.status, lockedUntil: null };
  if (target >= 3 && !cur.sentAt) set.sentAt = at;
  if (target >= 4 && !cur.deliveredAt) set.deliveredAt = at;
  if (target >= 5 && !cur.readAt) set.readAt = at;
  return set;
}

/** Applies one status to a message, retrying once when somebody else moved it meanwhile. Returns whether the message changed. */
async function applyStatus(db: Db, m: Msg, e: Ev): Promise<boolean> {
  const set = step(m, e);
  if (!set) return false;
  const r = await db
    .update(commsMessages)
    .set(set)
    .where(and(eq(commsMessages.id, m.id), eq(commsMessages.status, m.status)))
    .returning({ id: commsMessages.id });
  if (!r.length) {
    const [fresh] = await db.select().from(commsMessages).where(eq(commsMessages.id, m.id));
    return fresh && fresh.status !== m.status ? applyStatus(db, fresh, e) : false;
  }
  if (set.status === "failed")
    await emitSafe(db, m.workspaceId, "message.failed", {
      message_id: m.id,
      candidate_id: m.candidateId,
      channel: m.channel,
      code: e.code ?? null,
    });
  else if (set.status === "delivered" || set.status === "read")
    await emitSafe(
      db,
      m.workspaceId,
      set.status === "read" ? "message.read" : "message.delivered",
      { message_id: m.id, candidate_id: m.candidateId, channel: m.channel },
    );
  return true;
}

export interface WebhookResult {
  received: number;
  duplicates: number;
  applied: number;
  orphans: number;
}

async function wantsAny(db: Db, workspaceId: string, types: string[]): Promise<boolean> {
  const subs = await db
    .select({ events: webhookSubscriptions.events })
    .from(webhookSubscriptions)
    .where(
      and(
        eq(webhookSubscriptions.workspaceId, workspaceId),
        eq(webhookSubscriptions.enabled, true),
      ),
    );
  return subs.some((s) => (s.events as string[]).some((x) => x === "*" || types.includes(x)));
}

const chunks = <T>(a: T[], n: number) =>
  Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, (i + 1) * n));

export async function recordProviderEvents(
  db: Db,
  workspaceId: string,
  provider: string,
  events: ParsedEvent[],
): Promise<WebhookResult> {
  const out: WebhookResult = { received: events.length, duplicates: 0, applied: 0, orphans: 0 };
  if (!events.length) return out;
  for (const part of chunks(events, 500)) {
    // the messages these events are about
    const byPm = new Map<string, Msg>();
    const byRef = new Map<string, Msg>();
    const pmIds = [
      ...new Set(part.map((e) => e.providerMessageId).filter((x): x is string => !!x)),
    ];
    const refIds = [...new Set(part.map((e) => e.clientRef).filter((x): x is string => !!x))];
    if (pmIds.length)
      for (const m of await db
        .select()
        .from(commsMessages)
        .where(
          and(
            eq(commsMessages.workspaceId, workspaceId),
            eq(commsMessages.provider, provider),
            inArray(commsMessages.providerMessageId, pmIds),
          ),
        ))
        byPm.set(m.providerMessageId!, m);
    if (refIds.length)
      for (const m of await db
        .select()
        .from(commsMessages)
        .where(and(eq(commsMessages.workspaceId, workspaceId), inArray(commsMessages.id, refIds))))
        byRef.set(m.id, m);
    const msgOf = (e: ParsedEvent) =>
      (e.providerMessageId ? byPm.get(e.providerMessageId) : undefined) ??
      (e.clientRef ? byRef.get(e.clientRef) : undefined);

    // store every event once; the ones that were already there are duplicates
    const inserted = await db
      .insert(commsEvents)
      .values(
        part.map((e) => ({
          workspaceId,
          messageId: msgOf(e)?.id ?? null,
          provider,
          providerEventId: e.eventId.slice(0, 200),
          providerMessageId: e.providerMessageId ?? null,
          status: e.status,
          providerCode: e.code ?? null,
          applied: false,
          detail: { reason: e.reason ?? null },
          at: e.at ?? new Date(),
        })),
      )
      .onConflictDoNothing()
      .returning({ id: commsEvents.id, key: commsEvents.providerEventId });
    const newId = new Map(inserted.map((r) => [r.key, r.id]));
    out.duplicates += part.length - inserted.length;

    // what the new events add up to, message by message, in the order they arrived
    const groups = new Map<string, { m: Msg; list: { e: ParsedEvent; id: string }[] }>();
    for (const e of part) {
      const id = newId.get(e.eventId.slice(0, 200));
      if (!id) continue;
      newId.delete(e.eventId.slice(0, 200)); // the same event twice in one batch counts once
      const m = msgOf(e);
      if (!m) {
        out.orphans++;
        continue;
      }
      const g = groups.get(m.id) ?? { m, list: [] };
      g.list.push({ e, id });
      groups.set(m.id, g);
    }
    const appliedIds: string[] = [];
    const delivered: Msg[] = [];
    const read: Msg[] = [];
    const failed: { m: Msg; code: string | null }[] = [];
    for (const { m, list } of groups.values()) {
      let cur: Pick<Msg, "status" | "sentAt" | "deliveredAt" | "readAt"> = m;
      let merged: Change = {};
      const hits: string[] = [];
      for (const { e, id } of list) {
        const set = step(cur, e);
        if (!set) continue;
        merged = { ...merged, ...set };
        cur = {
          status: (set.status ?? cur.status) as string,
          sentAt: (set.sentAt as Date | undefined) ?? cur.sentAt,
          deliveredAt: (set.deliveredAt as Date | undefined) ?? cur.deliveredAt,
          readAt: (set.readAt as Date | undefined) ?? cur.readAt,
        };
        hits.push(id);
      }
      if (!hits.length) continue;
      const r = await db
        .update(commsMessages)
        .set(merged)
        .where(and(eq(commsMessages.id, m.id), eq(commsMessages.status, m.status)))
        .returning({ id: commsMessages.id });
      if (r.length) {
        appliedIds.push(...hits);
        if (merged.status === "read") read.push(m);
        else if (merged.status === "delivered") delivered.push(m);
        else if (merged.status === "failed")
          failed.push({ m, code: (merged.providerCode as string | null) ?? null });
      } else {
        // somebody moved the message while we were adding up: do it event by event against the fresh row
        for (const { e, id } of list) {
          const [fresh] = await db.select().from(commsMessages).where(eq(commsMessages.id, m.id));
          if (fresh && (await applyStatus(db, fresh, e))) appliedIds.push(id);
        }
      }
    }
    if (appliedIds.length) {
      out.applied += appliedIds.length;
      for (const ids of chunks(appliedIds, 500))
        await db.update(commsEvents).set({ applied: true }).where(inArray(commsEvents.id, ids));
    }
    if (
      delivered.length + read.length + failed.length &&
      (await wantsAny(db, workspaceId, ["message.delivered", "message.read", "message.failed"]))
    ) {
      for (const m of delivered)
        await emitSafe(db, workspaceId, "message.delivered", {
          message_id: m.id,
          candidate_id: m.candidateId,
          channel: m.channel,
        });
      for (const m of read)
        await emitSafe(db, workspaceId, "message.read", {
          message_id: m.id,
          candidate_id: m.candidateId,
          channel: m.channel,
        });
      for (const f of failed)
        await emitSafe(db, workspaceId, "message.failed", {
          message_id: f.m.id,
          candidate_id: f.m.candidateId,
          channel: f.m.channel,
          code: f.code,
        });
    }
  }
  return out;
}

/** The send has just been written: apply events that arrived first, oldest first. */
export async function applyOrphanEvents(
  db: Db,
  workspaceId: string,
  provider: string,
  providerMessageId: string,
  messageId: string,
) {
  const rows = await db
    .select()
    .from(commsEvents)
    .where(
      and(
        eq(commsEvents.workspaceId, workspaceId),
        eq(commsEvents.provider, provider),
        eq(commsEvents.providerMessageId, providerMessageId),
        isNull(commsEvents.messageId),
      ),
    )
    .orderBy(asc(commsEvents.at));
  for (const ev of rows) {
    await db.update(commsEvents).set({ messageId }).where(eq(commsEvents.id, ev.id));
    const [m] = await db.select().from(commsMessages).where(eq(commsMessages.id, messageId));
    if (
      m &&
      (await applyStatus(db, m, {
        status: ev.status as ParsedEvent["status"],
        code: ev.providerCode,
        at: ev.at,
      }))
    )
      await db.update(commsEvents).set({ applied: true }).where(eq(commsEvents.id, ev.id));
  }
}
