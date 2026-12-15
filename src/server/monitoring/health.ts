import { sql } from "drizzle-orm";
import { getDb } from "../db/client";
import { appVersion } from "../env";
import { listConnectors } from "../connectors/instance";
import { webhookDeliveriesOut } from "../db/schema";
import { inArray } from "drizzle-orm";
import { workspaces } from "../db/schema";
import { eq } from "drizzle-orm";
import { INTERNAL_WORKSPACE_SLUG } from "../services/bootstrap";
import { json } from "../api/http";

/** GET /api/health/deep: database round trip, connector summary, outbox backlog. 200 only when the database answers. */
export async function deepHealth(_request?: Request): Promise<Response> {
  const t0 = Date.now();
  const out: Record<string, unknown> = { version: appVersion(), time: new Date().toISOString() };
  let dbOk = false;
  try {
    const db = getDb();
    await db.execute(sql`select 1`);
    dbOk = true;
    out.db = { status: "ok", ms: Date.now() - t0 };
    const [ws] = await db
      .select()
      .from(workspaces)
      .where(eq(workspaces.slug, INTERNAL_WORKSPACE_SLUG));
    if (ws) {
      const list = await listConnectors(db, ws.id);
      const count = (s: string) => list.filter((c) => c.status === s).length;
      out.connectors = {
        total: list.length,
        ok: count("ok"),
        warning: count("warning"),
        error: count("error"),
        off: count("off"),
        not_set_up: count("not_set_up"),
      };
    }
    const [q] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(webhookDeliveriesOut)
      .where(inArray(webhookDeliveriesOut.status, ["pending", "failed"]));
    out.webhook_outbox = { waiting: q.n };
  } catch {
    out.db = { status: "error" };
  }
  out.status = dbOk ? "ok" : "degraded";
  return json(out, { status: dbOk ? 200 : 503 });
}
