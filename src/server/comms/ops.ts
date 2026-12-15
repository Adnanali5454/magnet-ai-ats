/** Delivery numbers, the dead letter list with retry, opt-out and opt-in on a person's behalf, the suppression list and the provider webhook addresses. */
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { commsEvents, commsMessages } from "../db/schema";
import { E, audit, need, uuidOr404, type Actor } from "../ats/ctx";
import { allDefinitions } from "../connectors/registry";
import "../connectors/definitions";
import { CHANNELS, ts, type Channel } from "./common";
import { consentStateFor, listSuppressions, recordOptIn, recordOptOut } from "./consent";
import { kickDispatch } from "./inbox";
import { webhookUrl } from "./webhook-auth";

export async function deliveryStats(actor: Actor, hours = 24) {
  need(actor, "comms.view");
  const since = new Date(Date.now() - hours * 3600_000);
  const byStatus = (await actor.db.execute(sql`
    select status, count(*)::int n from comms_messages
    where workspace_id = ${actor.workspaceId} and direction = 'out' and created_at > ${ts(since)} group by 1`)) as unknown as {
    status: string;
    n: number;
  }[];
  const byProvider = (await actor.db.execute(sql`
    select provider, status, count(*)::int n from comms_messages
    where workspace_id = ${actor.workspaceId} and direction = 'out' and provider is not null and created_at > ${ts(since)} group by 1, 2`)) as unknown as {
    provider: string;
    status: string;
    n: number;
  }[];
  const oldest = (await actor.db.execute(sql`
    select min(next_attempt_at) at from comms_messages where workspace_id = ${actor.workspaceId} and status = 'queued'`)) as unknown as {
    at: Date | null;
  }[];
  const events = (await actor.db.execute(sql`
    select count(*)::int n from comms_events where workspace_id = ${actor.workspaceId} and created_at > ${ts(since)}`)) as unknown as {
    n: number;
  }[];
  const depth = (await actor.db.execute(sql`
    select status, count(*)::int n from comms_messages where workspace_id = ${actor.workspaceId} and direction = 'out' and status in ('queued','sending','dead','failed') group by 1`)) as unknown as {
    status: string;
    n: number;
  }[];
  const providers: Record<string, Record<string, number>> = {};
  for (const r of byProvider) (providers[r.provider] ??= {})[r.status] = r.n;
  return {
    hours,
    by_status: Object.fromEntries(byStatus.map((r) => [r.status, r.n])),
    by_provider: providers,
    queue: Object.fromEntries(depth.map((r) => [r.status, r.n])),
    oldest_due_seconds: oldest[0]?.at
      ? Math.max(0, Math.round((Date.now() - new Date(oldest[0].at).getTime()) / 1000))
      : 0,
    delivery_events: events[0]?.n ?? 0,
  };
}

export const DeadQuery = z.object({
  status: z.enum(["dead", "failed", "queued", "sending", "blocked", "cancelled"]).default("dead"),
  bulk_send_id: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
/** Metadata only (no message text, no names): enough to see what failed and why. */
export async function listProblemMessages(actor: Actor, raw: z.input<typeof DeadQuery> = {}) {
  need(actor, "comms.view");
  const q = DeadQuery.parse(raw);
  const where = [
    eq(commsMessages.workspaceId, actor.workspaceId),
    eq(commsMessages.direction, "out"),
    eq(commsMessages.status, q.status),
  ];
  if (q.bulk_send_id) where.push(eq(commsMessages.bulkSendId, q.bulk_send_id));
  const rows = await actor.db
    .select()
    .from(commsMessages)
    .where(and(...where))
    .orderBy(desc(commsMessages.updatedAt))
    .limit(q.limit);
  const ids = rows.map((r) => r.id);
  const ev = ids.length
    ? await actor.db
        .select()
        .from(commsEvents)
        .where(inArray(commsEvents.messageId, ids))
        .orderBy(commsEvents.at)
    : [];
  return {
    messages: rows.map((m) => ({
      id: m.id,
      channel: m.channel,
      status: m.status,
      provider: m.provider,
      provider_code: m.providerCode,
      error: m.error,
      attempts: m.attempts,
      candidate_id: m.candidateId,
      cancelled_reason: m.cancelledReason,
      updated_at: m.updatedAt.toISOString(),
      events: ev
        .filter((e) => e.messageId === m.id)
        .map((e) => ({
          at: e.at.toISOString(),
          status: e.status,
          provider: e.provider,
          code: e.providerCode,
          applied: e.applied,
        })),
    })),
  };
}

export async function retryMessage(actor: Actor, id: string, opts: { dryRun?: boolean } = {}) {
  need(actor, "comms.manage");
  uuidOr404(id, "message");
  const [m] = await actor.db
    .select()
    .from(commsMessages)
    .where(and(eq(commsMessages.id, id), eq(commsMessages.workspaceId, actor.workspaceId)));
  if (!m || m.direction !== "out") throw E.notFound("No such message");
  if (!["dead", "failed"].includes(m.status)) throw E.conflict(`This message is ${m.status}`);
  if (opts.dryRun)
    return {
      dry_run: true,
      note: "It goes back on the queue. Opt-outs are checked again before it is sent.",
    };
  await actor.db
    .update(commsMessages)
    .set({
      status: "queued",
      attempts: 0,
      nextAttemptAt: new Date(),
      lockedUntil: null,
      failedAt: null,
      error: null,
    })
    .where(eq(commsMessages.id, m.id));
  await audit(actor, "comms.message_retried", "comms_message", m.id);
  await kickDispatch();
  return { id: m.id, status: "queued" };
}

export async function cancelMessage(actor: Actor, id: string, opts: { dryRun?: boolean } = {}) {
  need(actor, "comms.send");
  uuidOr404(id, "message");
  const [m] = await actor.db
    .select()
    .from(commsMessages)
    .where(and(eq(commsMessages.id, id), eq(commsMessages.workspaceId, actor.workspaceId)));
  if (!m || m.direction !== "out") throw E.notFound("No such message");
  if (!["queued", "draft"].includes(m.status)) throw E.conflict(`This message is ${m.status}`);
  if (opts.dryRun) return { dry_run: true };
  await actor.db
    .update(commsMessages)
    .set({ status: "cancelled", cancelledReason: "cancelled_by_person" })
    .where(and(eq(commsMessages.id, m.id), inArray(commsMessages.status, ["queued", "draft"])));
  await audit(actor, "comms.message_cancelled", "comms_message", m.id);
  return { id: m.id, status: "cancelled" };
}

export const OptInput = z.object({
  channel: z.enum(["all", ...CHANNELS]).default("all"),
  note: z.string().trim().max(300).optional(),
});
export async function optOutCandidate(
  actor: Actor,
  candidateId: string,
  raw: z.input<typeof OptInput>,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "comms.manage");
  uuidOr404(candidateId, "candidate");
  const i = OptInput.parse(raw);
  if (opts.dryRun)
    return {
      dry_run: true,
      channel: i.channel,
      note: "Queued messages and running sequences for this person would be cancelled.",
    };
  const r = await recordOptOut(actor.db, {
    workspaceId: actor.workspaceId,
    candidateId,
    channel: i.channel as Channel | "all",
    legalBasis: "request_of_the_person",
    source: "recruiter",
    recordedBy: actor.userId,
    note: i.note ?? null,
    actorLabel: actor.label,
  });
  return {
    candidate_id: candidateId,
    channel: i.channel,
    cancelled_messages: r.cancelled,
    stopped_sequences: r.stopped,
  };
}

export async function optInCandidate(
  actor: Actor,
  candidateId: string,
  raw: z.input<typeof OptInput>,
  opts: { dryRun?: boolean; viaSession: boolean },
) {
  need(actor, "comms.manage");
  uuidOr404(candidateId, "candidate");
  const i = OptInput.parse(raw);
  if (!opts.viaSession) throw E.forbidden("Recording a person's consent is done in the Magnet app");
  if (!i.note)
    throw E.invalid("Say how and when the person agreed (for example: told us on a call on 3 Nov)");
  if (opts.dryRun) return { dry_run: true, channel: i.channel };
  await recordOptIn(actor.db, {
    workspaceId: actor.workspaceId,
    candidateId,
    channel: i.channel as Channel | "all",
    legalBasis: "consent",
    source: "recruiter",
    recordedBy: actor.userId,
    note: i.note,
    actorLabel: actor.label,
  });
  return { candidate_id: candidateId, channel: i.channel, consent: true };
}

export async function candidateConsent(actor: Actor, candidateId: string) {
  need(actor, "comms.view");
  uuidOr404(candidateId, "candidate");
  return consentStateFor(actor.db, actor.workspaceId, candidateId);
}

export async function suppressionList(actor: Actor) {
  need(actor, "comms.view");
  return { suppressions: await listSuppressions(actor.db, actor.workspaceId) };
}

/** The addresses to give each provider. The token in the address is the capability, so only a Magnet Admin sees them. */
export function webhookAddresses(actor: Actor) {
  need(actor, "comms.admin");
  const rows = allDefinitions()
    .filter((d) => d.inboundWebhook)
    .map((d) => ({ provider: d.id, name: d.name, url: webhookUrl(actor.workspaceId, d.id) }));
  rows.push({
    provider: "email",
    name: "Inbound email (JSON)",
    url: webhookUrl(actor.workspaceId, "email"),
  });
  return {
    addresses: rows,
    note: "Give each provider its address. Change COMMS_WEBHOOK_EPOCH to make all addresses new.",
  };
}
