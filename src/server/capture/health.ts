/** The capture dashboard's data: per channel health, last event, the error queue, the lost-lead guard, lead latency. */
import { and, desc, eq, gte, inArray, or, sql } from "drizzle-orm";
import type { Actor } from "../ats/ctx";
import { need } from "../ats/ctx";
import type { Db } from "../db/client";
import { captureChannels, captureDrafts, captureEvents, connectors } from "../db/schema";
import { sendOpsAlert } from "../monitoring/alerts";
import { emit } from "../webhooks/outbound";
import { CHANNELS, CHANNEL_LABEL, type Channel } from "./common";
import { CHANNEL_CONNECTORS as CONNECTORS } from "./gate";
import { blindSafeEvents } from "./blind-safe";
import { dueEvents, eventView } from "./ledger";
import { getConfig, getState, patchState } from "./settings";

type Status = "ok" | "warning" | "error" | "off" | "not_set_up";

export async function channelSummaries(db: Db, workspaceId: string, now = new Date()) {
  const since = new Date(now.getTime() - 24 * 3_600_000);
  const counts = await db
    .select({
      channel: captureEvents.channel,
      status: captureEvents.status,
      n: sql<number>`count(*)::int`,
    })
    .from(captureEvents)
    .where(
      and(
        eq(captureEvents.workspaceId, workspaceId),
        or(
          gte(captureEvents.receivedAt, since),
          inArray(captureEvents.status, ["received", "processing", "failed", "dead", "parked"]),
        ),
      ),
    )
    .groupBy(captureEvents.channel, captureEvents.status);
  const rows = await db
    .select()
    .from(captureChannels)
    .where(eq(captureChannels.workspaceId, workspaceId));
  const conns = await db.select().from(connectors).where(eq(connectors.workspaceId, workspaceId));
  const overdue = await dueEvents(db, now, 500);
  const out = [];
  for (const channel of CHANNELS) {
    const row = rows.find((r) => r.channel === channel);
    const c: Record<string, number> = {};
    for (const x of counts.filter((x) => x.channel === channel)) c[x.status] = x.n;
    const types = CONNECTORS[channel];
    const cons = conns.filter((x) => types.includes(x.type));
    let status: Status = "ok";
    let message = "Working.";
    if (types.length && !cons.length) {
      status = "not_set_up";
      message = "Set up the connector in Integrations.";
    } else if (types.length && !cons.some((x) => x.enabled)) {
      status = "off";
      message = "The connector is switched off.";
    } else if (row && !row.enabled) {
      status = "off";
      message = "Switched off for this channel.";
    } else if (cons.some((x) => x.enabled && x.status === "error")) {
      status = "error";
      message =
        cons.find((x) => x.status === "error")?.lastError ?? "The connector reports an error.";
    }
    if ((c.parked ?? 0) > 0 && (status === "off" || status === "not_set_up"))
      message += ` ${c.parked} event(s) are parked and will run when it is switched on.`;
    if (status === "ok") {
      if ((c.dead ?? 0) > 0) {
        status = "error";
        message = `${c.dead} event(s) could not be saved. Open the dead-letter view.`;
      } else if ((c.failed ?? 0) > 0 || overdue.some((e) => e.channel === channel)) {
        status = "warning";
        message = "Some events are waiting to be retried.";
      } else if (row?.lastErrorAt && (!row.lastSuccessAt || row.lastErrorAt > row.lastSuccessAt)) {
        status = "warning";
        message = row.lastError ?? "The last attempt failed.";
      }
    }
    out.push({
      channel,
      label: CHANNEL_LABEL[channel],
      enabled: row?.enabled ?? true,
      /** the same rule the receivers use: the channel switch AND its connector are on */
      accepting: status !== "off" && status !== "not_set_up",
      status,
      message,
      connectors: cons.map((x) => ({ type: x.type, enabled: x.enabled, status: x.status })),
      last_event_at: row?.lastEventAt?.toISOString() ?? null,
      last_success_at: row?.lastSuccessAt?.toISOString() ?? null,
      last_error: row?.lastError ?? null,
      last_error_at: row?.lastErrorAt?.toISOString() ?? null,
      counts_24h: {
        received: c.received ?? 0,
        processing: c.processing ?? 0,
        done: c.done ?? 0,
        duplicate: c.duplicate ?? 0,
        skipped: c.skipped ?? 0,
        failed: c.failed ?? 0,
        dead: c.dead ?? 0,
        parked: c.parked ?? 0,
      },
    });
  }
  return out;
}

/** Seconds from "we received it" to "a candidate exists", for finished events of one channel in the last week. */
export async function leadLatency(
  db: Db,
  workspaceId: string,
  channel: Channel = "meta",
  now = new Date(),
) {
  const since = new Date(now.getTime() - 7 * 86_400_000);
  const r = await db.execute<{
    n: number;
    p50: number | null;
    p95: number | null;
    max: number | null;
  }>(sql`
    select count(*)::int as n,
      percentile_cont(0.5) within group (order by extract(epoch from (processed_at - received_at)) * 1000) as p50,
      percentile_cont(0.95) within group (order by extract(epoch from (processed_at - received_at)) * 1000) as p95,
      max(extract(epoch from (processed_at - received_at)) * 1000) as max
    from capture_events
    where workspace_id = ${workspaceId} and channel = ${channel} and status = 'done' and received_at >= ${since.toISOString()}::timestamptz and processed_at is not null`);
  const x = r[0];
  return {
    channel,
    samples: x?.n ?? 0,
    p50_ms: x?.p50 == null ? null : Math.round(Number(x.p50)),
    p95_ms: x?.p95 == null ? null : Math.round(Number(x.p95)),
    max_ms: x?.max == null ? null : Math.round(Number(x.max)),
  };
}

export async function dashboard(actor: Actor) {
  need(actor, "capture.view");
  const now = new Date();
  const db = actor.db;
  const channels = await channelSummaries(db, actor.workspaceId, now);
  const guard = await leadGuard(db, actor.workspaceId, now);
  const [{ n: drafts }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(captureDrafts)
    .where(
      and(eq(captureDrafts.workspaceId, actor.workspaceId), eq(captureDrafts.status, "draft")),
    );
  const metaState = await getState(db, actor.workspaceId, "meta");
  const metaCfg = await getConfig(db, actor.workspaceId, "meta");
  return {
    generated_at: now.toISOString(),
    channels,
    lost_lead_guard: guard,
    drafts_waiting: drafts,
    meta: {
      ads_live: metaCfg.adsLive,
      last_backfill_at: (metaState.lastBackfillAt as string | undefined) ?? null,
      latency: await leadLatency(db, actor.workspaceId, "meta", now),
    },
  };
}

/**
 * The lost-lead guard: nothing may sit unprocessed. `overdue` are events nobody picked up (new for over a minute, a worker that died with
 * the event in hand, a retry whose time has come). The sweep job processes them every minute; if some stay stuck for 15 minutes the guard alerts.
 */
export async function leadGuard(db: Db, workspaceId: string, now = new Date()) {
  const due = (await dueEvents(db, now, 500)).filter((e) => e.workspaceId === workspaceId);
  const oldest = due.length
    ? Math.round((now.getTime() - Math.min(...due.map((e) => e.receivedAt.getTime()))) / 60_000)
    : 0;
  const [dead] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(captureEvents)
    .where(and(eq(captureEvents.workspaceId, workspaceId), eq(captureEvents.status, "dead")));
  return {
    overdue: due.length,
    oldest_overdue_minutes: oldest,
    dead: dead.n,
    ok: due.length === 0 && dead.n === 0,
    stuck: oldest >= 15,
  };
}

/** Run by the sweep job after it tried to process everything: alert when something has been stuck for over 15 minutes (at most hourly). */
export async function alertIfStuck(db: Db, workspaceId: string, now = new Date()) {
  const g = await leadGuard(db, workspaceId, now);
  if (!g.stuck) return g;
  const last = (await getState(db, workspaceId, "meta")).guardAlertAt as string | undefined;
  if (!last || now.getTime() - new Date(last).getTime() > 3_600_000) {
    await patchState(db, workspaceId, "meta", { guardAlertAt: now.toISOString() });
    await emit(db, workspaceId, "capture.channel_unhealthy", {
      channel: "all",
      reason: "events_stuck",
      overdue: g.overdue,
    }).catch(() => undefined);
    await sendOpsAlert(
      "capture",
      `${g.overdue} captured lead(s) have waited over ${g.oldest_overdue_minutes} minutes and could not be processed. Check the capture dashboard.`,
      { db, workspaceId },
    );
  }
  return g;
}

export async function errorQueue(actor: Actor, view: "failed" | "dead", limit = 100) {
  need(actor, "capture.view");
  const rows = await actor.db
    .select()
    .from(captureEvents)
    .where(and(eq(captureEvents.workspaceId, actor.workspaceId), eq(captureEvents.status, view)))
    .orderBy(desc(captureEvents.receivedAt))
    .limit(Math.min(limit, 500));
  return blindSafeEvents(actor.db, rows.map(eventView));
}
