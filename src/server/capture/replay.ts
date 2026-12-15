/**
 * The replay tool. Three levels, all safe to run twice:
 *   replayEvent   run one stored event again (a finished event is refused unless forced; intake still drops duplicates)
 *   replayFailed  retry every failed and dead event of a channel, optionally within a time window
 *   replayRaw     feed a saved webhook body (from Meta's or Gupshup's delivery log, or our own logs) back through the receiver
 */
import { and, eq, gte, inArray, lte } from "drizzle-orm";
import type { Actor } from "../ats/ctx";
import { E, audit, need } from "../ats/ctx";
import { captureEvents } from "../db/schema";
import { isChannel, type Channel } from "./common";
import { getEvent, recordEvent } from "./ledger";
import { dispatchEvent, processEvent } from "./process";
import { parseWebhook } from "./meta";
import { parseGupshup } from "./whatsapp";
import { sha } from "./common";

export async function replayEvent(
  actor: Actor,
  id: string,
  opts: { force?: boolean; dryRun?: boolean } = {},
) {
  need(actor, "capture.manage");
  const e = await getEvent(actor.db, actor.workspaceId, id);
  if (!e) throw E.notFound("No such event");
  const finished = ["done", "duplicate", "skipped"].includes(e.status);
  if (finished && !opts.force)
    return {
      id,
      status: e.status,
      replayed: false,
      note: "Already processed. Nothing was done twice.",
    };
  if (opts.dryRun)
    return {
      dry_run: true,
      id,
      would: finished ? "run the event again (forced)" : "retry the event",
      from: e.status,
    };
  if (finished) {
    await actor.db
      .update(captureEvents)
      .set({ status: "received", lastError: null, processedAt: null })
      .where(eq(captureEvents.id, id));
  }
  const r = await processEvent(actor.db, id, { force: true });
  await audit(
    actor,
    "capture.event_replayed",
    "capture_event",
    id,
    { status: e.status },
    { status: r.status },
  );
  return { id, status: r.status, replayed: true };
}

export async function replayFailed(
  actor: Actor,
  opts: { channel?: string; from?: Date; to?: Date; dryRun?: boolean; limit?: number } = {},
) {
  need(actor, "capture.manage");
  if (opts.channel && !isChannel(opts.channel)) throw E.invalid("Unknown channel");
  const rows = await actor.db
    .select()
    .from(captureEvents)
    .where(
      and(
        eq(captureEvents.workspaceId, actor.workspaceId),
        inArray(captureEvents.status, ["failed", "dead"]),
        opts.channel ? eq(captureEvents.channel, opts.channel) : undefined,
        opts.from ? gte(captureEvents.receivedAt, opts.from) : undefined,
        opts.to ? lte(captureEvents.receivedAt, opts.to) : undefined,
      ),
    )
    .orderBy(captureEvents.receivedAt)
    .limit(Math.min(opts.limit ?? 200, 1000));
  if (opts.dryRun)
    return { dry_run: true, would: `retry ${rows.length} event(s)`, count: rows.length };
  const out = { retried: 0, done: 0, still_failing: 0 };
  for (const e of rows) {
    const r = await processEvent(actor.db, e.id, { force: true });
    out.retried++;
    if (["done", "duplicate", "skipped"].includes(r.status)) out.done++;
    else out.still_failing++;
  }
  await audit(actor, "capture.replay_failed", "capture_event", rows[0]?.id ?? "-", undefined, {
    ...out,
    channel: opts.channel ?? "all",
  });
  return out;
}

/** A saved webhook body goes through the same parsing and the same ledger as the live one. The signature is not checked: this is an admin action. */
export async function replayRaw(
  actor: Actor,
  channel: Channel,
  raw: string,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "capture.manage");
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    throw E.invalid("The saved body is not JSON");
  }
  const items: { externalId: string; kind: string; payload: unknown; occurredAt?: Date | null }[] =
    [];
  if (channel === "meta")
    for (const l of parseWebhook(body))
      items.push({
        externalId: l.leadgenId,
        kind: "lead",
        occurredAt: l.createdTime ? new Date(l.createdTime * 1000) : null,
        payload: {
          leadgen_id: l.leadgenId,
          page_id: l.pageId,
          form_id: l.formId,
          ad_id: l.adId,
          via: "replay",
        },
      });
  else if (channel === "whatsapp") {
    const m = parseGupshup(body);
    if (m) items.push({ externalId: m.id, kind: m.type === "file" ? "media" : "text", payload: m });
  } else throw E.invalid("Raw replay is available for meta and whatsapp");
  if (opts.dryRun)
    return { dry_run: true, would: `record ${items.length} event(s)`, count: items.length };
  let recorded = 0,
    duplicates = 0;
  for (const i of items) {
    const rec = await recordEvent(actor.db, {
      workspaceId: actor.workspaceId,
      channel,
      kind: i.kind,
      externalId: i.externalId,
      occurredAt: i.occurredAt,
      payload: i.payload,
      threadKey:
        channel === "whatsapp"
          ? sha(String((i.payload as { from?: string }).from ?? "")).slice(0, 16)
          : undefined,
    });
    if (rec.fresh) {
      recorded++;
      await dispatchEvent(actor.db, rec.id);
    } else duplicates++;
  }
  await audit(actor, "capture.raw_replayed", "capture_event", "-", undefined, {
    channel,
    recorded,
    duplicates,
  });
  return { recorded, duplicates };
}
