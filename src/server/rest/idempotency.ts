import { and, eq, lt } from "drizzle-orm";
import { createHash } from "node:crypto";
import type { Db } from "../db/client";
import { idempotencyKeys } from "../db/schema";

export type IdemOutcome =
  | { kind: "fresh"; rowId: string }
  | { kind: "replay"; status: number; body: string }
  | { kind: "conflict"; reason: "different_request" | "in_progress" };

export const hashRequest = (method: string, path: string, body: string) =>
  createHash("sha256").update(`${method}\n${path}\n${body}`).digest("hex");

export const REDACTED_REPLAY =
  "This request already ran. Its answer held a one-time secret that is not kept. Ask for a new one if you lost it.";
/** Keys are only useful for a day. Old rows (and any body they hold) are deleted, at most once an hour per process. */
export const IDEMPOTENCY_TTL_MS = 24 * 3_600_000;
let lastPurge = 0;
export async function purgeIdempotency(db: Db, now = Date.now()) {
  const r = await db
    .delete(idempotencyKeys)
    .where(lt(idempotencyKeys.createdAt, new Date(now - IDEMPOTENCY_TTL_MS)))
    .returning({ id: idempotencyKeys.id });
  return r.length;
}

/** Claim an Idempotency-Key for this API key. A repeat of the same request replays the stored response. */
export async function claimIdempotency(
  db: Db,
  apiKeyId: string,
  key: string,
  method: string,
  path: string,
  body: string,
): Promise<IdemOutcome> {
  const requestHash = hashRequest(method, path, body);
  if (Date.now() - lastPurge > 3_600_000) {
    lastPurge = Date.now();
    await purgeIdempotency(db).catch(() => 0);
  }
  const inserted = await db
    .insert(idempotencyKeys)
    .values({ apiKeyId, key, method, path, requestHash })
    .onConflictDoNothing()
    .returning();
  if (inserted[0]) return { kind: "fresh", rowId: inserted[0].id };
  const [row] = await db
    .select()
    .from(idempotencyKeys)
    .where(and(eq(idempotencyKeys.apiKeyId, apiKeyId), eq(idempotencyKeys.key, key)));
  if (row.requestHash !== requestHash) return { kind: "conflict", reason: "different_request" };
  if (row.responseStatus == null) return { kind: "conflict", reason: "in_progress" };
  return { kind: "replay", status: row.responseStatus, body: row.responseBody ?? "" };
}

export async function saveIdempotent(db: Db, rowId: string, status: number, body: string) {
  await db
    .update(idempotencyKeys)
    .set({ responseStatus: status, responseBody: body })
    .where(eq(idempotencyKeys.id, rowId));
}
export async function releaseIdempotent(db: Db, rowId: string) {
  await db.delete(idempotencyKeys).where(eq(idempotencyKeys.id, rowId));
}
