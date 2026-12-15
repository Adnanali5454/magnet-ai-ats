/** Weekly ops report skeleton (plan 11.1): what the integration platform can report today. Phases add uptime, page times and AI cost. */
import { and, gte, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { aiCalls, connectorUsage, integrationLogs, webhookDeliveriesOut } from "../db/schema";
import { periodOf } from "../connectors/usage";
import { listConnectors } from "../connectors/instance";
import { sendOpsAlert } from "./alerts";

export async function buildWeeklyReport(db: Db, workspaceId: string, now = new Date()) {
  const since = new Date(now.getTime() - 7 * 86_400_000);
  const [errs] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(integrationLogs)
    .where(and(gte(integrationLogs.createdAt, since), sql`${integrationLogs.ok} = false`));
  const [calls] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(integrationLogs)
    .where(gte(integrationLogs.createdAt, since));
  const [ai] = await db
    .select({ cost: sql<string>`coalesce(sum(${aiCalls.costUsd}),0)::text` })
    .from(aiCalls)
    .where(gte(aiCalls.createdAt, since));
  const [failedHooks] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(webhookDeliveriesOut)
    .where(
      and(
        gte(webhookDeliveriesOut.createdAt, since),
        sql`${webhookDeliveriesOut.status} in ('failed','dead')`,
      ),
    );
  const [msgs] = await db
    .select({ n: sql<number>`coalesce(sum(${connectorUsage.count}),0)::int` })
    .from(connectorUsage)
    .where(
      and(
        sql`${connectorUsage.period} = ${periodOf(now)}`,
        sql`${connectorUsage.metric} = 'messages'`,
      ),
    );
  const conns = await listConnectors(db, workspaceId);
  return {
    period: { from: since.toISOString(), to: now.toISOString() },
    connectors: {
      total: conns.length,
      ok: conns.filter((c) => c.status === "ok").length,
      needing_attention: conns.filter((c) => c.status === "error" || c.status === "warning").length,
    },
    integration_calls: calls.n,
    integration_errors: errs.n,
    failed_webhook_deliveries: failedHooks.n,
    ai_cost_usd_7d: ai.cost,
    messages_sent_this_month: msgs.n,
    todo: ["uptime", "slowest pages", "failed sends by channel"],
  };
}

export async function sendWeeklyReport(db: Db, workspaceId: string) {
  const r = await buildWeeklyReport(db, workspaceId);
  const text = `Week: ${r.connectors.ok}/${r.connectors.total} connectors fine, ${r.integration_errors} integration errors of ${r.integration_calls} calls, ${r.failed_webhook_deliveries} failed webhook deliveries, AI cost $${r.ai_cost_usd_7d}.`;
  return { report: r, alert: await sendOpsAlert("weekly_report", text, { db, workspaceId }) };
}
