/**
 * Health monitor (plan 8.5): checks every switched-on connector, alerts when one breaks or a token is about to expire.
 * `connectorHealthJob` and `outboxJob` are plain descriptors; the worker (queue package) registers them with its scheduler.
 */
import { and, eq, isNotNull, lt } from "drizzle-orm";
import type { Db } from "../db/client";
import { connectorCredentials, connectors } from "../db/schema";
import { log } from "../log";
import { sendOpsAlert } from "../monitoring/alerts";
import { processOutbox } from "../webhooks/outbound";
import { runTest } from "./instance";
import { getDefinition } from "./registry";

export interface HealthSummary {
  checked: number;
  ok: number;
  broken: number;
  expiring: number;
}

export async function runHealthChecks(db: Db, now = new Date()): Promise<HealthSummary> {
  const rows = await db.select().from(connectors).where(eq(connectors.enabled, true));
  const s: HealthSummary = { checked: 0, ok: 0, broken: 0, expiring: 0 };
  for (const c of rows) {
    const def = getDefinition(c.type);
    if (!def) continue;
    s.checked++;
    const before = c.status;
    const r = await runTest(db, c.workspaceId, c.type, null, "health");
    if (r.ok) s.ok++;
    else {
      s.broken++;
      if (before !== "error")
        await sendOpsAlert("connector_broken", `${def.name} stopped working: ${r.message}`, {
          db,
          workspaceId: c.workspaceId,
        });
    }
    const soon = new Date(now.getTime() + 7 * 86_400_000);
    const exp = await db
      .select()
      .from(connectorCredentials)
      .where(
        and(
          eq(connectorCredentials.connectorId, c.id),
          isNotNull(connectorCredentials.expiresAt),
          lt(connectorCredentials.expiresAt, soon),
        ),
      );
    if (exp.length) {
      s.expiring++;
      await sendOpsAlert(
        "token_expiring",
        `${def.name} has a credential that expires within 7 days. Reconnect it.`,
        { db, workspaceId: c.workspaceId },
      );
    }
  }
  log.info("connector health check", { ...s });
  return s;
}

export const connectorHealthJob = {
  name: "connectors.health",
  cron: "*/15 * * * *",
  run: runHealthChecks,
};
export const outboxJob = {
  name: "webhooks.outbox",
  cron: "* * * * *",
  run: (db: Db) => processOutbox(db),
};
