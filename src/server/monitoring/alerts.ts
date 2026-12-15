/**
 * Ops alerts (plan 11.1). sendOpsAlert posts to the Magnet Ops Teams chat through the Microsoft 365 connector when its
 * "Teams ops chat webhook" credential is set and the connector is on; otherwise it only writes a structured log line.
 */
import { and, eq } from "drizzle-orm";
import { getDb, type Db } from "../db/client";
import { connectors, workspaces } from "../db/schema";
import { readCredentials } from "../connectors/instance";
import { log } from "../log";
import { INTERNAL_WORKSPACE_SLUG } from "../services/bootstrap";
import { safeRequest } from "../webhooks/ssrf";

export type AlertKind =
  | "connector_broken"
  | "token_expiring"
  | "errors_spike"
  | "uptime_down"
  | "queue_stuck"
  | "ai_budget"
  | "disk"
  | "backup_failed"
  | "weekly_report"
  | "fairness"
  | "capture"
  | "test";

export interface AlertResult {
  delivered: boolean;
  via: "teams" | "log";
  reason?: string;
}

export async function sendOpsAlert(
  kind: AlertKind,
  message: string,
  opts: { db?: Db; workspaceId?: string } = {},
): Promise<AlertResult> {
  log.warn("ops alert", { kind, message });
  try {
    const db = opts.db ?? getDb();
    const wsId =
      opts.workspaceId ??
      (await db.select().from(workspaces).where(eq(workspaces.slug, INTERNAL_WORKSPACE_SLUG)))[0]
        ?.id;
    if (!wsId) return { delivered: false, via: "log", reason: "no workspace" };
    const [c] = await db
      .select()
      .from(connectors)
      .where(and(eq(connectors.workspaceId, wsId), eq(connectors.type, "microsoft_365")));
    if (!c?.enabled)
      return { delivered: false, via: "log", reason: "Microsoft 365 is not switched on" };
    const url = (await readCredentials(db, c.id)).teams_webhook_url;
    if (!url) return { delivered: false, via: "log", reason: "no Teams ops chat webhook" };
    const r = await safeRequest(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: `[Magnet ${kind}] ${message}` }),
      timeoutMs: 8000,
    });
    if (r.status >= 300)
      return { delivered: false, via: "log", reason: `Teams answered HTTP ${r.status}` };
    return { delivered: true, via: "teams" };
  } catch (e) {
    return {
      delivered: false,
      via: "log",
      reason: e instanceof Error ? e.message.slice(0, 200) : "failed",
    };
  }
}
