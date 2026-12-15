/** The side effect ledger (see schema). One claim per key; a resumed run never repeats an effect that is recorded as done. */
import { and, eq, gte, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { automationEffects } from "../db/schema";

export type ClaimState =
  { state: "new" } | { state: "done"; result: unknown } | { state: "unknown"; attempts: number };

export async function claimEffect(
  db: Db,
  e: {
    workspaceId: string;
    key: string;
    kind: string;
    workflowId?: string | null;
    runId?: string | null;
    nodeId?: string | null;
    candidateId?: string | null;
    channel?: string | null;
  },
): Promise<ClaimState> {
  const ins = await db
    .insert(automationEffects)
    .values({ ...e, attempts: 1 })
    .onConflictDoNothing()
    .returning({ id: automationEffects.id });
  if (ins.length) return { state: "new" };
  const [row] = await db.select().from(automationEffects).where(eq(automationEffects.key, e.key));
  if (!row) return { state: "new" };
  if (row.status === "done") return { state: "done", result: row.result };
  await db
    .update(automationEffects)
    .set({ attempts: sql`${automationEffects.attempts} + 1` })
    .where(eq(automationEffects.key, e.key));
  // a failed effect did nothing outside, so trying again is safe; a started one may have happened
  return row.status === "failed"
    ? { state: "new" }
    : { state: "unknown", attempts: row.attempts + 1 };
}

export async function finishEffect(
  db: Db,
  key: string,
  status: "done" | "failed",
  result: unknown,
): Promise<void> {
  await db
    .update(automationEffects)
    .set({ status, result: (result ?? null) as never })
    .where(eq(automationEffects.key, key));
}

/** Messages and calls this workflow completed since `since` (the daily send cap). */
export async function sentSince(db: Db, workflowId: string, since: Date): Promise<number> {
  const [r] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(automationEffects)
    .where(
      and(
        eq(automationEffects.workflowId, workflowId),
        eq(automationEffects.status, "done"),
        sql`${automationEffects.kind} in ('send_message','webhook','teams','connector')`,
        gte(automationEffects.createdAt, since),
      ),
    );
  return r?.n ?? 0;
}
