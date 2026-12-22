/**
 * Outbound webhooks: subscriptions, emit(), and the outbox. emit() writes one row per matching subscription into webhook_deliveries_out;
 * processOutbox() (called by the worker, and by tests) delivers due rows: Standard Webhooks signed, SSRF guarded, retries with backoff.
 * Payloads carry identifiers plus safe fields; sensitive keys are removed unless the subscription has includeSensitive.
 */
import { and, asc, desc, eq, inArray, lte, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import type { Db } from "../db/client";
import { webhookDeliveriesOut, webhookSubscriptions } from "../db/schema";
import { log } from "../log";
import { decryptText, encryptText } from "../security/crypto";
import { writeAudit } from "../services/audit";
import { EVENT_CATALOGUE, SENSITIVE_KEYS, isEventName } from "./events";
import { newSecret, signStandardWebhook } from "./signing";
import { assertSafeUrl, safeRequest, UnsafeUrlError } from "./ssrf";

export class WebhookError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}
const aad = (id: string) => `webhook_subscription:${id}`;

/** Seconds to wait after attempt N failed (1-based): 30 s, 2 min, 10 min, 1 h, 6 h; the 6th failure is final. */
export const BACKOFF_SECONDS = [30, 120, 600, 3600, 21600];
export const MAX_ATTEMPTS = BACKOFF_SECONDS.length + 1;

export interface SubView {
  id: string;
  url: string;
  description: string | null;
  events: string[];
  includeSensitive: boolean;
  enabled: boolean;
  createdAt: string;
}
const view = (s: typeof webhookSubscriptions.$inferSelect): SubView => ({
  id: s.id,
  url: s.url,
  description: s.description,
  events: s.events as string[],
  includeSensitive: s.includeSensitive,
  enabled: s.enabled,
  createdAt: s.createdAt.toISOString(),
});

function checkEvents(events: string[]) {
  const bad = events.filter((e) => e !== "*" && !isEventName(e));
  if (bad.length) throw new WebhookError(`Unknown event: ${bad.join(", ")}`);
  if (!events.length) throw new WebhookError("Choose at least one event");
}

export interface SubActor {
  userId: string | null;
  label: string;
  ip?: string | null;
}

export async function createSubscription(
  db: Db,
  workspaceId: string,
  actor: SubActor,
  input: { url: string; events: string[]; description?: string; includeSensitive?: boolean },
) {
  try {
    assertSafeUrl(input.url);
  } catch (e) {
    throw new WebhookError(e instanceof UnsafeUrlError ? e.message : "Invalid URL");
  }
  checkEvents(input.events);
  const secret = newSecret();
  const [row] = await db
    .insert(webhookSubscriptions)
    .values({
      workspaceId,
      url: input.url,
      events: input.events,
      description: input.description ?? null,
      includeSensitive: !!input.includeSensitive,
      secretEncrypted: "pending",
      createdBy: actor.userId,
    })
    .returning();
  await db
    .update(webhookSubscriptions)
    .set({ secretEncrypted: encryptText(secret, aad(row.id)) })
    .where(eq(webhookSubscriptions.id, row.id));
  await writeAudit(db, {
    workspaceId,
    actorUserId: actor.userId,
    actorLabel: actor.label,
    action: "webhook_subscription.created",
    entityType: "webhook_subscription",
    entityId: row.id,
    ip: actor.ip,
    after: { url: input.url, events: input.events },
  });
  return { subscription: view(row), secret }; // the secret is shown once
}

export async function listSubscriptions(db: Db, workspaceId: string) {
  return (
    await db
      .select()
      .from(webhookSubscriptions)
      .where(eq(webhookSubscriptions.workspaceId, workspaceId))
      .orderBy(desc(webhookSubscriptions.createdAt))
  ).map(view);
}

export async function updateSubscription(
  db: Db,
  workspaceId: string,
  id: string,
  actor: SubActor,
  patch: {
    url?: string;
    events?: string[];
    description?: string;
    enabled?: boolean;
    includeSensitive?: boolean;
  },
) {
  if (patch.url) {
    try {
      assertSafeUrl(patch.url);
    } catch (e) {
      throw new WebhookError(e instanceof UnsafeUrlError ? e.message : "Invalid URL");
    }
  }
  if (patch.events) checkEvents(patch.events);
  const [row] = await db
    .update(webhookSubscriptions)
    .set(patch)
    .where(and(eq(webhookSubscriptions.id, id), eq(webhookSubscriptions.workspaceId, workspaceId)))
    .returning();
  if (!row) throw new WebhookError("No such subscription", 404);
  await writeAudit(db, {
    workspaceId,
    actorUserId: actor.userId,
    actorLabel: actor.label,
    action: "webhook_subscription.updated",
    entityType: "webhook_subscription",
    entityId: id,
    ip: actor.ip,
    after: patch,
  });
  return view(row);
}

export async function deleteSubscription(db: Db, workspaceId: string, id: string, actor: SubActor) {
  const r = await db
    .delete(webhookSubscriptions)
    .where(and(eq(webhookSubscriptions.id, id), eq(webhookSubscriptions.workspaceId, workspaceId)))
    .returning({ id: webhookSubscriptions.id });
  if (!r.length) throw new WebhookError("No such subscription", 404);
  await writeAudit(db, {
    workspaceId,
    actorUserId: actor.userId,
    actorLabel: actor.label,
    action: "webhook_subscription.deleted",
    entityType: "webhook_subscription",
    entityId: id,
    ip: actor.ip,
  });
}

function stripSensitive(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stripSensitive);
  if (v && typeof v === "object")
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>)
        .filter(([k]) => !(SENSITIVE_KEYS as readonly string[]).includes(k))
        .map(([k, x]) => [k, stripSensitive(x)]),
    );
  return v;
}

/** Record an event for every enabled subscription that wants it. Returns the number of deliveries queued. Cheap; delivery happens in processOutbox(). */
export async function emit(
  db: Db,
  workspaceId: string,
  type: string,
  data: Record<string, unknown>,
): Promise<number> {
  if (!isEventName(type)) throw new WebhookError(`Unknown event: ${type}`);
  const subs = await db
    .select()
    .from(webhookSubscriptions)
    .where(
      and(
        eq(webhookSubscriptions.workspaceId, workspaceId),
        eq(webhookSubscriptions.enabled, true),
      ),
    );
  const eventId = `evt_${randomUUID().replace(/-/g, "")}`;
  const occurredAt = new Date().toISOString();
  const rows = subs
    .filter((s) => (s.events as string[]).includes("*") || (s.events as string[]).includes(type))
    .map((s) => ({
      workspaceId,
      subscriptionId: s.id,
      eventId,
      eventType: type,
      payload: {
        id: eventId,
        type,
        occurred_at: occurredAt,
        data: s.includeSensitive ? data : (stripSensitive(data) as object),
      },
    }));
  if (rows.length) await db.insert(webhookDeliveriesOut).values(rows);
  // workflows (Phase 6B): the same event can start a workflow. Best effort and after the webhook rows, so it can never lose a delivery.
  try {
    const { dispatchEvent } = await import("../automations/dispatch");
    await dispatchEvent(db, workspaceId, type, data, { eventId });
  } catch (e) {
    log.warn("workflow dispatch failed", {
      type,
      error: e instanceof Error ? e.message : String(e),
    });
  }
  return rows.length;
}

/** Deliver due rows. Returns counts. Safe to run from several workers: rows are claimed with FOR UPDATE SKIP LOCKED. */
export async function processOutbox(
  db: Db,
  opts: { limit?: number; now?: Date; timeoutMs?: number } = {},
) {
  const now = opts.now ?? new Date();
  const stats = { delivered: 0, retried: 0, dead: 0 };
  const claimed = await db.transaction(async (tx) => {
    const due = await tx
      .select({ id: webhookDeliveriesOut.id })
      .from(webhookDeliveriesOut)
      .where(
        and(
          inArray(webhookDeliveriesOut.status, ["pending", "failed"]),
          lte(webhookDeliveriesOut.nextAttemptAt, now),
        ),
      )
      .orderBy(asc(webhookDeliveriesOut.nextAttemptAt))
      .limit(opts.limit ?? 50)
      .for("update", { skipLocked: true });
    if (!due.length) return [];
    // push the claim forward so a crashed worker does not block the row forever and another worker skips it
    await tx
      .update(webhookDeliveriesOut)
      .set({ nextAttemptAt: new Date(now.getTime() + 120_000) })
      .where(
        inArray(
          webhookDeliveriesOut.id,
          due.map((d) => d.id),
        ),
      );
    return due.map((d) => d.id);
  });
  for (const id of claimed) {
    const [d] = await db.select().from(webhookDeliveriesOut).where(eq(webhookDeliveriesOut.id, id));
    const [sub] = await db
      .select()
      .from(webhookSubscriptions)
      .where(eq(webhookSubscriptions.id, d.subscriptionId));
    if (!sub || !sub.enabled) {
      await db
        .update(webhookDeliveriesOut)
        .set({ status: "dead", lastError: "Subscription is off or deleted" })
        .where(eq(webhookDeliveriesOut.id, id));
      stats.dead++;
      continue;
    }
    const attempts = d.attempts + 1;
    const body = JSON.stringify(d.payload);
    let code: number | null = null,
      error: string | null = null,
      resp: string | null = null;
    try {
      const headers = {
        "content-type": "application/json",
        "user-agent": "Magnet-Webhooks/1",
        ...signStandardWebhook(
          decryptText(sub.secretEncrypted, aad(sub.id)),
          d.eventId,
          Math.floor(now.getTime() / 1000),
          body,
        ),
      };
      const r = await safeRequest(sub.url, {
        method: "POST",
        headers,
        body,
        timeoutMs: opts.timeoutMs ?? 10_000,
      });
      code = r.status;
      resp = r.body.slice(0, 500);
      if (r.status < 200 || r.status >= 300) error = `Receiver answered HTTP ${r.status}`;
    } catch (e) {
      error = e instanceof Error ? e.message.slice(0, 300) : "Delivery failed";
      // an unsafe address will not become safe by waiting
      if (e instanceof UnsafeUrlError || (e as NodeJS.ErrnoException)?.code === "EBLOCKED") {
        await db
          .update(webhookDeliveriesOut)
          .set({ status: "dead", attempts, lastError: error })
          .where(eq(webhookDeliveriesOut.id, id));
        stats.dead++;
        continue;
      }
    }
    if (!error) {
      await db
        .update(webhookDeliveriesOut)
        .set({
          status: "delivered",
          attempts,
          lastStatusCode: code,
          lastError: null,
          lastResponse: resp,
          deliveredAt: new Date(),
        })
        .where(eq(webhookDeliveriesOut.id, id));
      stats.delivered++;
    } else if (attempts >= MAX_ATTEMPTS) {
      await db
        .update(webhookDeliveriesOut)
        .set({
          status: "dead",
          attempts,
          lastStatusCode: code,
          lastError: error,
          lastResponse: resp,
        })
        .where(eq(webhookDeliveriesOut.id, id));
      stats.dead++;
      log.warn("webhook delivery gave up", { deliveryId: id, subscriptionId: sub.id });
    } else {
      await db
        .update(webhookDeliveriesOut)
        .set({
          status: "failed",
          attempts,
          lastStatusCode: code,
          lastError: error,
          lastResponse: resp,
          nextAttemptAt: new Date(now.getTime() + BACKOFF_SECONDS[attempts - 1] * 1000),
        })
        .where(eq(webhookDeliveriesOut.id, id));
      stats.retried++;
    }
  }
  return stats;
}

export async function listDeliveries(
  db: Db,
  workspaceId: string,
  subscriptionId?: string,
  limit = 50,
) {
  const rows = await db
    .select()
    .from(webhookDeliveriesOut)
    .where(
      and(
        eq(webhookDeliveriesOut.workspaceId, workspaceId),
        subscriptionId ? eq(webhookDeliveriesOut.subscriptionId, subscriptionId) : undefined,
      ),
    )
    .orderBy(desc(webhookDeliveriesOut.createdAt))
    .limit(limit);
  return rows.map((d) => ({
    id: d.id,
    subscriptionId: d.subscriptionId,
    eventId: d.eventId,
    eventType: d.eventType,
    status: d.status,
    attempts: d.attempts,
    lastStatusCode: d.lastStatusCode,
    lastError: d.lastError,
    nextAttemptAt: d.nextAttemptAt.toISOString(),
    deliveredAt: d.deliveredAt?.toISOString() ?? null,
    createdAt: d.createdAt.toISOString(),
    payload: d.payload,
  }));
}

/** Put a delivery back in the queue (keeps the event id so receivers can de-duplicate). */
export async function redeliver(db: Db, workspaceId: string, deliveryId: string, actor: SubActor) {
  const [row] = await db
    .update(webhookDeliveriesOut)
    .set({ status: "pending", attempts: 0, nextAttemptAt: new Date(), lastError: null })
    .where(
      and(
        eq(webhookDeliveriesOut.id, deliveryId),
        eq(webhookDeliveriesOut.workspaceId, workspaceId),
      ),
    )
    .returning();
  if (!row) throw new WebhookError("No such delivery", 404);
  await writeAudit(db, {
    workspaceId,
    actorUserId: actor.userId,
    actorLabel: actor.label,
    action: "webhook_delivery.redelivered",
    entityType: "webhook_delivery",
    entityId: deliveryId,
    ip: actor.ip,
  });
  return { id: row.id };
}

export const pendingOutboxCount = async (db: Db) => {
  const [r] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(webhookDeliveriesOut)
    .where(inArray(webhookDeliveriesOut.status, ["pending", "failed"]));
  return r.n;
};
export { EVENT_CATALOGUE };
