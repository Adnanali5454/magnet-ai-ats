/**
 * The capture ledger. Every inbound event is written here FIRST (encrypted payload, unique per channel and provider id), then processed.
 * That order is the lost-lead guarantee: a crash, a worker outage or a provider retry can delay a lead but never lose or double it.
 */
import { and, desc, eq, inArray, isNull, lt, lte, or, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { captureChannels, captureEvents } from "../db/schema";
import { uuidv7 } from "../db/id";
import { decryptText, encryptText } from "../security/crypto";
import type { Channel } from "./common";

export type EventRow = typeof captureEvents.$inferSelect;
export const MAX_ATTEMPTS = 5;
/** minutes to wait before attempt 2, 3, 4, 5 */
export const BACKOFF_MINUTES = [1, 5, 30, 120];
export const STALE_LOCK_MINUTES = 10;

const aad = (id: string) => `capture_event:${id}:payload`;

export interface RecordInput {
  workspaceId: string;
  channel: Channel;
  kind?: string;
  externalId: string;
  threadKey?: string | null;
  occurredAt?: Date | null;
  jobId?: string | null;
  payload: unknown;
  replayOf?: string | null;
  /** start in a state other than "received" (skipped events are recorded so nothing disappears silently) */
  status?: "received" | "skipped" | "parked";
  reason?: string;
}

export async function recordEvent(
  db: Db,
  i: RecordInput,
): Promise<{ id: string; fresh: boolean; status: string }> {
  const id = uuidv7();
  const [row] = await db
    .insert(captureEvents)
    .values({
      id,
      workspaceId: i.workspaceId,
      channel: i.channel,
      kind: i.kind ?? "event",
      externalId: i.externalId.slice(0, 300),
      threadKey: i.threadKey ?? null,
      occurredAt: i.occurredAt ?? null,
      jobId: i.jobId ?? null,
      status: i.status ?? "received",
      lastError: i.reason ?? null,
      processedAt: i.status === "skipped" ? new Date() : null,
      receivedAt: new Date(),
      payloadEnc: encryptText(JSON.stringify(i.payload ?? {}), aad(id)),
      replayOf: i.replayOf ?? null,
    })
    .onConflictDoNothing()
    .returning({ id: captureEvents.id });
  if (row) {
    await touchChannel(db, i.workspaceId, i.channel, { lastEventAt: new Date() });
    return { id, fresh: true, status: i.status ?? "received" };
  }
  const [have] = await db
    .select({ id: captureEvents.id, status: captureEvents.status })
    .from(captureEvents)
    .where(
      and(
        eq(captureEvents.workspaceId, i.workspaceId),
        eq(captureEvents.channel, i.channel),
        eq(captureEvents.externalId, i.externalId.slice(0, 300)),
      ),
    );
  return { id: have.id, fresh: false, status: have.status };
}

export function readPayload<T = Record<string, unknown>>(e: EventRow): T | null {
  if (!e.payloadEnc) return null;
  try {
    return JSON.parse(decryptText(e.payloadEnc, aad(e.id))) as T;
  } catch {
    return null;
  }
}

export async function touchChannel(
  db: Db,
  workspaceId: string,
  channel: Channel,
  set: Partial<{
    lastEventAt: Date;
    lastSuccessAt: Date;
    lastErrorAt: Date;
    lastError: string | null;
  }>,
) {
  await db
    .insert(captureChannels)
    .values({ workspaceId, channel, ...set })
    .onConflictDoUpdate({
      target: [captureChannels.workspaceId, captureChannels.channel],
      set: { ...set, updatedAt: new Date() },
    });
}

/** Take the event for processing. false when another worker has it, or it is finished. */
export async function claim(db: Db, id: string, opts: { force?: boolean } = {}): Promise<boolean> {
  const now = new Date();
  const stale = new Date(now.getTime() - STALE_LOCK_MINUTES * 60_000);
  const open = or(
    inArray(
      captureEvents.status,
      opts.force ? ["received", "failed", "dead"] : ["received", "failed"],
    ),
    and(eq(captureEvents.status, "processing"), lt(captureEvents.lockedAt, stale)),
  );
  const rows = await db
    .update(captureEvents)
    .set({
      status: "processing",
      lockedAt: now,
      attempts: sql`${captureEvents.attempts} + 1`,
      updatedAt: now,
    })
    .where(and(eq(captureEvents.id, id), open))
    .returning({ id: captureEvents.id });
  return rows.length > 0;
}

export async function finish(
  db: Db,
  id: string,
  status: "done" | "duplicate" | "skipped",
  result: Record<string, unknown>,
  extra: { candidateId?: string | null; jobId?: string | null } = {},
) {
  await db
    .update(captureEvents)
    .set({
      status,
      result,
      lastError: status === "skipped" ? String(result.reason ?? "") || null : null,
      processedAt: new Date(),
      lockedAt: null,
      nextAttemptAt: null,
      ...(extra.candidateId ? { candidateId: extra.candidateId } : {}),
      ...(extra.jobId ? { jobId: extra.jobId } : {}),
      updatedAt: new Date(),
    })
    .where(eq(captureEvents.id, id));
}

/** Record a failure: back off and retry, or move to the dead-letter view after MAX_ATTEMPTS (or at once when permanent). */
export async function fail(
  db: Db,
  e: EventRow,
  message: string,
  permanent = false,
): Promise<"failed" | "dead"> {
  const attempts = e.attempts; // the row was re-read after claim(), which already counted this attempt
  const dead = permanent || attempts >= MAX_ATTEMPTS;
  const wait = BACKOFF_MINUTES[Math.min(attempts - 1, BACKOFF_MINUTES.length - 1)];
  await db
    .update(captureEvents)
    .set({
      status: dead ? "dead" : "failed",
      lastError: message.slice(0, 500),
      lockedAt: null,
      nextAttemptAt: dead ? null : new Date(Date.now() + wait * 60_000),
      updatedAt: new Date(),
    })
    .where(eq(captureEvents.id, e.id));
  return dead ? "dead" : "failed";
}

/** Events that need a push: new ones nobody picked up, failed ones whose wait is over, and stuck ones whose worker died. */
export async function dueEvents(db: Db, now = new Date(), limit = 200): Promise<EventRow[]> {
  const stale = new Date(now.getTime() - STALE_LOCK_MINUTES * 60_000);
  const quiet = new Date(now.getTime() - 60_000);
  return db
    .select()
    .from(captureEvents)
    .where(
      or(
        and(eq(captureEvents.status, "received"), lte(captureEvents.receivedAt, quiet)),
        and(
          eq(captureEvents.status, "failed"),
          or(isNull(captureEvents.nextAttemptAt), lte(captureEvents.nextAttemptAt, now)),
        ),
        and(eq(captureEvents.status, "processing"), lt(captureEvents.lockedAt, stale)),
      ),
    )
    .orderBy(captureEvents.receivedAt)
    .limit(limit);
}

export async function getEvent(db: Db, workspaceId: string, id: string) {
  const [e] = await db
    .select()
    .from(captureEvents)
    .where(and(eq(captureEvents.id, id), eq(captureEvents.workspaceId, workspaceId)));
  return e;
}

export async function recentEvents(
  db: Db,
  workspaceId: string,
  f: { channel?: string; status?: string[]; limit?: number } = {},
) {
  return db
    .select()
    .from(captureEvents)
    .where(
      and(
        eq(captureEvents.workspaceId, workspaceId),
        f.channel ? eq(captureEvents.channel, f.channel) : undefined,
        f.status?.length ? inArray(captureEvents.status, f.status) : undefined,
      ),
    )
    .orderBy(desc(captureEvents.receivedAt))
    .limit(Math.min(f.limit ?? 50, 500));
}

/** What a person may see of an event: no payload, no contact details. */
export function eventView(e: EventRow) {
  const r = (e.result ?? {}) as Record<string, unknown>;
  return {
    id: e.id,
    channel: e.channel,
    kind: e.kind,
    external_id: e.externalId,
    status: e.status,
    attempts: e.attempts,
    next_attempt_at: e.nextAttemptAt?.toISOString() ?? null,
    last_error: e.lastError,
    job_id: e.jobId,
    candidate_id: e.candidateId,
    occurred_at: e.occurredAt?.toISOString() ?? null,
    received_at: e.receivedAt.toISOString(),
    processed_at: e.processedAt?.toISOString() ?? null,
    replay_of: e.replayOf,
    result: {
      application_id: r.application_id ?? null,
      reason: r.reason ?? null,
      note: r.note ?? null,
      files: r.files ?? null,
    },
  };
}

/** Empty the raw payload of finished events after N days (privacy). Failed and dead events keep theirs until a person decides. */
export async function purgePayloads(
  db: Db,
  days = Number(process.env.MAGNET_CAPTURE_PAYLOAD_DAYS ?? 30),
) {
  const cutoff = new Date(Date.now() - days * 86_400_000);
  const rows = await db
    .update(captureEvents)
    .set({ payloadEnc: null })
    .where(
      and(
        inArray(captureEvents.status, ["done", "duplicate", "skipped"]),
        lt(captureEvents.processedAt, cutoff),
        sql`${captureEvents.payloadEnc} is not null`,
      ),
    )
    .returning({ id: captureEvents.id });
  return rows.length;
}

/**
 * A backfill found a lead whose event ran out of tries (a provider or token outage longer than the retry schedule). The backfill holds the
 * lead itself, so the event is given a fresh start with that data. Events that failed for a reason retrying cannot fix die on their first
 * try (attempts = 1) and are left for a person. Returns true when the event was revived.
 */
export async function reviveExhausted(db: Db, id: string, payload: unknown): Promise<boolean> {
  const rows = await db
    .update(captureEvents)
    .set({
      status: "received",
      attempts: 0,
      nextAttemptAt: null,
      lockedAt: null,
      lastError: null,
      receivedAt: new Date(),
      payloadEnc: encryptText(JSON.stringify(payload ?? {}), aad(id)),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(captureEvents.id, id),
        eq(captureEvents.status, "dead"),
        sql`${captureEvents.attempts} >= ${MAX_ATTEMPTS}`,
      ),
    )
    .returning({ id: captureEvents.id });
  return rows.length > 0;
}
