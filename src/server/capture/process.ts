/**
 * Runs one ledger event through its channel's handler. The wrapper owns the bookkeeping: claim (one worker at a time), retry with
 * backoff, dead letter after five tries, channel health, the `lead.received` webhook event and the audit log.
 */
import { eq } from "drizzle-orm";
import type { Db } from "../db/client";
import { captureEvents } from "../db/schema";
import { log } from "../log";
import { sendOpsAlert } from "../monitoring/alerts";
import { writeAudit } from "../services/audit";
import { emit } from "../webhooks/outbound";
import { getJobQueue } from "../queue/service";
import { PermanentError, isChannel, type Channel } from "./common";
import { channelGate, parkEvent, unparkOpenChannels } from "./gate";
import {
  claim,
  dueEvents,
  fail,
  finish,
  getEvent,
  readPayload,
  touchChannel,
  type EventRow,
} from "./ledger";

export interface HandlerResult {
  status: "done" | "duplicate" | "skipped";
  result?: Record<string, unknown>;
  candidateId?: string | null;
  jobId?: string | null;
}
export type Handler = (
  db: Db,
  event: EventRow,
  payload: Record<string, unknown>,
) => Promise<HandlerResult>;

const LOADERS: Record<Channel, () => Promise<Handler>> = {
  mailbox: async () => (await import("./mailbox/ingest")).handleMailEvent,
  meta: async () => (await import("./meta")).handleMetaEvent,
  linkedin: async () => (await import("./linkedin")).handleLinkedinEvent,
  whatsapp: async () => (await import("./whatsapp")).handleWhatsappEvent,
  paste: async () => (await import("./paste")).handlePasteEvent,
  sheets: async () => (await import("./sheets")).handleSheetEvent,
};

/** Test hook: replace a channel's handler. */
const overrides = new Map<Channel, Handler>();
export const overrideHandler = (c: Channel, h: Handler | null) =>
  h ? overrides.set(c, h) : overrides.delete(c);

export interface ProcessOutcome {
  id: string;
  status: string;
  claimed: boolean;
}

export async function processEvent(
  db: Db,
  id: string,
  opts: { force?: boolean } = {},
): Promise<ProcessOutcome> {
  // a switched-off channel (or connector) takes in nothing, also what was recorded before it was switched off: park it, never lose it
  const [pre] = await db.select().from(captureEvents).where(eq(captureEvents.id, id));
  if (pre && isChannel(pre.channel) && ["received", "failed", "parked"].includes(pre.status)) {
    const gate = await channelGate(db, pre.workspaceId, pre.channel);
    if (!gate.open) {
      await parkEvent(db, id, gate.reason ?? "The channel is switched off");
      return { id, status: "parked", claimed: false };
    }
  }
  if (!(await claim(db, id, opts))) {
    const [e] = await db.select().from(captureEvents).where(eq(captureEvents.id, id));
    return { id, status: e?.status ?? "missing", claimed: false };
  }
  const [e] = await db.select().from(captureEvents).where(eq(captureEvents.id, id));
  const channel = e.channel;
  try {
    if (!isChannel(channel)) throw new PermanentError(`Unknown channel ${channel}`);
    const payload = readPayload(e);
    if (!payload)
      throw new PermanentError("The stored payload is gone, so the event cannot be replayed");
    const handler = overrides.get(channel) ?? (await LOADERS[channel]());
    const out = await handler(db, e, payload);
    await finish(db, e.id, out.status, out.result ?? {}, {
      candidateId: out.candidateId,
      jobId: out.jobId,
    });
    await touchChannel(db, e.workspaceId, channel, { lastSuccessAt: new Date(), lastError: null });
    if (out.status === "done") {
      await emit(db, e.workspaceId, "lead.received", {
        event_id: e.id,
        channel,
        candidate_id: out.candidateId ?? null,
        application_id: (out.result?.application_id as string | undefined) ?? null,
        job_id: out.jobId ?? e.jobId ?? null,
      }).catch(() => undefined);
    }
    return { id, status: out.status, claimed: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const permanent = err instanceof PermanentError;
    const state = await fail(db, e, message, permanent);
    if (isChannel(channel))
      await touchChannel(db, e.workspaceId, channel, {
        lastErrorAt: new Date(),
        lastError: message.slice(0, 300),
      });
    log.warn("capture event failed", { channel, state, attempts: e.attempts, permanent });
    if (state === "dead") {
      await emit(db, e.workspaceId, "capture.event_dead", {
        event_id: e.id,
        channel,
        reason: message.slice(0, 200),
      }).catch(() => undefined);
      await emit(db, e.workspaceId, "lead.failed", { event_id: e.id, channel }).catch(
        () => undefined,
      );
      await sendOpsAlert(
        "capture",
        `A ${channel} event could not be saved after ${e.attempts} tries and is in the dead-letter view: ${message.slice(0, 160)}`,
        { db, workspaceId: e.workspaceId },
      );
    }
    return { id, status: state, claimed: true };
  }
}

/** Queue one event; if the queue is down the guard job picks it up within minutes. Never throws. */
export async function enqueueEvent(id: string, opts: { delaySeconds?: number } = {}) {
  try {
    await getJobQueue().enqueue(
      "capture.process_event",
      { eventId: id },
      { singletonKey: id, startAfter: opts.delaySeconds },
    );
  } catch (e) {
    log.warn("capture event not queued; the guard will retry", {
      error: e instanceof Error ? e.message : String(e),
    });
  }
}

const inlineOn = () =>
  (process.env.MAGNET_CAPTURE_INLINE ?? process.env.MAGNET_INTAKE_INLINE ?? "off").toLowerCase() ===
  "on";

/** After a webhook or a poll has recorded events: process now (inline demo mode) or queue. */
export async function dispatchEvent(db: Db, id: string) {
  if (inlineOn()) await processEvent(db, id).catch(() => undefined);
  else await enqueueEvent(id);
}

/** The lost-lead guard: push every event that is overdue. Returns what it touched. */
export async function sweepDue(db: Db, now = new Date()) {
  // events parked while a switch was off run as soon as it is on again (they are not "quiet" for a minute like fresh ones)
  const back = await unparkOpenChannels(db).catch(() => [] as string[]);
  const due = await dueEvents(db, now);
  let processed = 0;
  for (const id of back) {
    if (due.some((d) => d.id === id)) continue;
    const r = await processEvent(db, id);
    if (r.claimed) processed++;
  }
  for (const e of due) {
    const r = await processEvent(db, e.id);
    if (r.claimed) processed++;
  }
  return { due: due.length, processed };
}

/** A person's "try again" on a failed or dead event. */
export async function retryEvent(
  db: Db,
  workspaceId: string,
  id: string,
  actor: { userId: string | null; label: string },
) {
  const e = await getEvent(db, workspaceId, id);
  if (!e) return null;
  if (!["failed", "dead", "received", "parked"].includes(e.status))
    return { id, status: e.status, claimed: false };
  const out = await processEvent(db, id, { force: true });
  await writeAudit(db, {
    workspaceId,
    actorUserId: actor.userId,
    actorLabel: actor.label,
    action: "capture.event_retried",
    entityType: "capture_event",
    entityId: id,
    after: { status: out.status },
  });
  return out;
}
