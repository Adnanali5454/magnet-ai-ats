import { sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { connectorUsage } from "../db/schema";

export const periodOf = (d = new Date()) => d.toISOString().slice(0, 7);

export async function bumpUsage(
  db: Db,
  workspaceId: string,
  type: string,
  metric: "calls" | "errors" | "messages",
  n = 1,
) {
  await db
    .insert(connectorUsage)
    .values({ workspaceId, connectorType: type, period: periodOf(), metric, count: n })
    .onConflictDoUpdate({
      target: [
        connectorUsage.workspaceId,
        connectorUsage.connectorType,
        connectorUsage.period,
        connectorUsage.metric,
      ],
      set: { count: sql`${connectorUsage.count} + ${n}` },
    });
}
