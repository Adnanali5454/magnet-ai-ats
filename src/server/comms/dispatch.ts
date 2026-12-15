/**
 * The sender. It claims queued messages with a lease (FOR UPDATE SKIP LOCKED, so several workers never take the same row), re-checks opt-out and
 * quiet hours right before the provider call, walks the failover order, honours the per provider rate caps and records every outcome.
 * Nothing lives in memory between runs: a worker that dies leaves rows in `sending`, and they return to the queue when their lease ends.
 * Delivery is at least once. Every provider call carries our message id as the provider's own reference.
 *
 * Two guards against double sends and overshoot:
 *  - the lease: a claim stamps the row with a lease token; right before the provider call the worker extends the lease and proves it still
 *    holds the row (token, status `sending`); every later update of that worker is fenced on the token. A worker that stalled while its
 *    lease ran out finds the row taken, and neither sends nor writes. The reaper only touches rows whose lease has ended.
 *  - the caps: a send first takes a slot with one conditional upsert (comms_rate_counters), so any number of workers together stay under a cap.
 */
import { and, eq, inArray, lt, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import {
  candidates,
  commsEvents,
  commsMessages,
  commsRateCounters,
  commsThreads,
  users,
  webhookSubscriptions,
} from "../db/schema";
import { buildContext } from "../connectors/instance";
import { getDefinition } from "../connectors/registry";
import { bumpUsage } from "../connectors/usage";
import type { ConnectorContext } from "../connectors/types";
import { emit } from "../webhooks/outbound";
import { ProviderError, type SendParams } from "./providers/types";
import { checkCanSend, checkMany, GATE_TEXT, isSuppressed, type Gate } from "./consent";
import {
  BACKOFF_SECONDS,
  LEASE_SECONDS,
  MAX_ATTEMPTS,
  aadMsg,
  addressForSend,
  ts,
  dec,
  uuidv7,
  type Channel,
  type Purpose,
} from "./common";
import { loadConfig, activeProviders, type CommsConfig } from "./settings";
import { inQuietHours, nextAllowed } from "./quiet";
import { applyOrphanEvents } from "./webhooks";
import { templateForSend } from "./queue";

type Msg = typeof commsMessages.$inferSelect;
export interface DispatchStats {
  claimed: number;
  sent: number;
  requeued: number;
  failed: number;
  dead: number;
  cancelled: number;
}
/** Temporary failures on one provider before the next provider is tried. */
const STICKY_TRIES = 2;
const zero = (): DispatchStats => ({
  claimed: 0,
  sent: 0,
  requeued: 0,
  failed: 0,
  dead: 0,
  cancelled: 0,
});

/** Puts rows whose worker vanished back on the queue; rows that already used all their tries go to the dead letter list. */
export async function reapExpired(db: Db, now = new Date()) {
  const dead = await db.execute(sql`
    update comms_messages set status = 'dead', locked_until = null, lease_token = null, failed_at = ${ts(now)},
      error = coalesce(error, 'The sender stopped before it finished, and no tries are left')
    where status = 'sending' and locked_until < ${ts(now)} and attempts >= ${MAX_ATTEMPTS} returning id`);
  const back = await db.execute(sql`
    update comms_messages set status = 'queued', locked_until = null, lease_token = null, next_attempt_at = ${ts(now)}
    where status = 'sending' and locked_until < ${ts(now)} returning id`);
  // counters of finished windows are not needed any more
  await db
    .delete(commsRateCounters)
    .where(lt(commsRateCounters.windowStart, new Date(now.getTime() - 2 * 86_400_000)));
  return {
    requeued: (back as unknown as unknown[]).length,
    dead: (dead as unknown as unknown[]).length,
  };
}

async function claim(db: Db, limit: number, now: Date): Promise<Msg[]> {
  const lease = new Date(now.getTime() + LEASE_SECONDS * 1000);
  const rows = await db.execute(sql`
    update comms_messages m set status = 'sending', attempts = m.attempts + 1, locked_until = ${ts(lease)}, lease_token = gen_random_uuid()::text
    where m.id in (
      select id from comms_messages
      where status = 'queued' and direction = 'out' and (next_attempt_at is null or next_attempt_at <= ${ts(now)})
      order by next_attempt_at nulls first, created_at
      limit ${limit} for update skip locked)
    returning m.id`);
  const ids = (rows as unknown as { id: string }[]).map((r) => r.id);
  if (!ids.length) return [];
  return db.select().from(commsMessages).where(inArray(commsMessages.id, ids));
}

/** The start of the clock minute and of the UTC day that count toward the caps. */
const windows = (at: Date) => ({
  m: new Date(Math.floor(at.getTime() / 60_000) * 60_000),
  d: new Date(Math.floor(at.getTime() / 86_400_000) * 86_400_000),
});

/**
 * Takes one slot of a provider's per minute and per day caps with one conditional upsert each: the count goes up only while it is below the cap,
 * so any number of workers together cannot pass it. The day slot is given back if the minute slot was taken but the day is full.
 */
export async function reserveSlot(
  db: Db,
  workspaceId: string,
  provider: string,
  cap: { perMinute: number; perDay: number },
  at: Date,
): Promise<boolean> {
  const w = windows(at);
  const take = async (kind: "m" | "d", limit: number) =>
    (
      (await db.execute(sql`
      insert into comms_rate_counters (id, workspace_id, provider, window_kind, window_start, n)
      values (${uuidv7()}, ${workspaceId}, ${provider}, ${kind}, ${ts(w[kind])}, 1)
      on conflict (workspace_id, provider, window_kind, window_start)
      do update set n = comms_rate_counters.n + 1 where comms_rate_counters.n < ${limit}
      returning n`)) as unknown as unknown[]
    ).length > 0;
  if (!(await take("m", cap.perMinute))) return false;
  if (!(await take("d", cap.perDay))) {
    await releaseSlot(db, workspaceId, provider, at, ["m"]);
    return false;
  }
  return true;
}
export async function releaseSlot(
  db: Db,
  workspaceId: string,
  provider: string,
  at: Date,
  kinds: ("m" | "d")[] = ["m", "d"],
) {
  const w = windows(at);
  for (const kind of kinds)
    await db.execute(sql`
      update comms_rate_counters set n = greatest(n - 1, 0)
      where workspace_id = ${workspaceId} and provider = ${provider} and window_kind = ${kind} and window_start = ${ts(w[kind])}`);
}

interface WsState {
  cfg: CommsConfig;
  /** consent and status decided for the whole batch */
  gates: Map<string, Gate>;
  lastInbound: Map<string, Date | null>;
  status: Map<string, string>;
  /** does any webhook subscription want message.sent? */
  wantsSent: boolean;
  sentBy: Map<string, number>;
  providers: Map<Channel, string[]>;
  ctx: Map<string, ConnectorContext>;
}

async function recordEvent(
  db: Db,
  m: Msg,
  provider: string,
  status: string,
  code: string | null,
  key: string,
  detail: object = {},
) {
  await db
    .insert(commsEvents)
    .values({
      workspaceId: m.workspaceId,
      messageId: m.id,
      provider,
      providerEventId: key,
      providerMessageId: m.providerMessageId,
      status,
      providerCode: code,
      detail,
    })
    .onConflictDoNothing();
}

/** Only the worker that holds the lease may change the row. Every update below carries this condition. */
const mine = (m: Msg) =>
  and(
    eq(commsMessages.id, m.id),
    m.leaseToken ? eq(commsMessages.leaseToken, m.leaseToken) : sql`false`,
  );

async function cancel(db: Db, m: Msg, reason: string): Promise<boolean> {
  const r = await db
    .update(commsMessages)
    .set({ status: "cancelled", cancelledReason: reason, lockedUntil: null, leaseToken: null })
    .where(mine(m))
    .returning({ id: commsMessages.id });
  return r.length > 0;
}
async function requeue(
  db: Db,
  m: Msg,
  at: Date,
  keepAttempt: boolean,
  error?: string,
): Promise<boolean> {
  const r = await db
    .update(commsMessages)
    .set({
      status: "queued",
      nextAttemptAt: at,
      lockedUntil: null,
      leaseToken: null,
      attempts: keepAttempt ? Math.max(0, m.attempts - 1) : m.attempts,
      ...(error ? { error } : {}),
    })
    .where(mine(m))
    .returning({ id: commsMessages.id });
  return r.length > 0;
}

/** Right before the provider call: still the owner (token, status sending)? Then the lease runs a full period from now. */
async function renewLease(db: Db, m: Msg, now: Date): Promise<boolean> {
  const from = Math.max(Date.now(), now.getTime());
  const r = await db
    .update(commsMessages)
    .set({ lockedUntil: new Date(from + LEASE_SECONDS * 1000) })
    .where(and(mine(m), eq(commsMessages.status, "sending")))
    .returning({ id: commsMessages.id });
  return r.length > 0;
}

/** A test message skips consent only when it goes to the email of the person who made it. Anything else is treated as a normal message. */
async function isOwnTestAddress(db: Db, m: Msg, to: string): Promise<boolean> {
  if (m.channel !== "email" || !m.createdBy) return false;
  const [u] = await db.select({ email: users.email }).from(users).where(eq(users.id, m.createdBy));
  return !!u && u.email.trim().toLowerCase() === to.trim().toLowerCase();
}

async function sendOne(
  db: Db,
  m: Msg,
  st: WsState,
  now: Date,
  stats: DispatchStats,
): Promise<void> {
  const channel = m.channel as Channel;
  const to = dec(m.toEnc, aadMsg(m.id, "to"));
  const body = dec(m.bodyEnc, aadMsg(m.id, "body")) ?? "";
  if (!to) return void ((await cancel(db, m, "no_address")) && stats.cancelled++);
  // the last look before the provider. The batch already decided consent and status for everyone in one go (checkMany); right here the suppression
  // list is read again for this one message, so a STOP that landed while the batch was running still stops it.
  let gate: Gate = st.gates.get(m.id) ?? { ok: true, legalBasis: "consent" };
  if (!st.gates.has(m.id)) {
    const thread = st.lastInbound.get(m.threadId) ?? null;
    gate = await checkCanSend(db, m.workspaceId, {
      candidateId: m.candidateId,
      candidateStatus: m.candidateId ? (st.status.get(m.candidateId) ?? null) : null,
      channel,
      address: to,
      purpose: m.purpose as Purpose,
      lastInboundAt: thread,
      now,
      test: m.legalBasis === "test" && (await isOwnTestAddress(db, m, to)),
    });
  } else if (
    gate.ok &&
    (await isSuppressed(db, m.workspaceId, {
      candidateId: m.candidateId,
      channel,
      address: to,
      purpose: m.purpose as Purpose,
    }))
  ) {
    gate = { ok: false, reason: "opted_out" };
  }
  if (!gate.ok) {
    if (!(await cancel(db, m, gate.reason))) return;
    await recordEvent(db, m, "hub", "ignored", gate.reason, `cancel:${m.id}`, {
      text: GATE_TEXT[gate.reason],
    });
    stats.cancelled++;
    return;
  }
  if (m.purpose !== "transactional" && inQuietHours(now, st.cfg.quietHours)) {
    if (await requeue(db, m, nextAllowed(now, st.cfg.quietHours), true)) stats.requeued++;
    return;
  }
  let order = st.providers.get(channel);
  if (!order) {
    order = await activeProviders(db, m.workspaceId, channel, st.cfg);
    st.providers.set(channel, order);
  }
  if (!order.length) {
    await failOrRetry(db, m, now, stats, [
      {
        provider: "none",
        message: "No provider is switched on for this channel",
        permanent: false,
        code: "no_provider",
      },
    ]);
    return;
  }
  const tpl = await templateForSend(db, m.templateId);
  const vars = m.varsEnc
    ? (JSON.parse(dec(m.varsEnc, aadMsg(m.id, "vars")) ?? "[]") as string[])
    : undefined;
  const subject = dec(m.subjectEnc, aadMsg(m.id, "subject")) ?? undefined;
  const errors: { provider: string; message: string; permanent: boolean; code?: string }[] = [];
  let skippedForCap = 0;
  // A temporary error means we do not know whether the provider took the message. Going straight to the next provider could deliver it twice,
  // so the same provider is tried again (with the same reference) for the first STICKY_TRIES attempts; after that the next provider takes over.
  // A permanent refusal (bad number, template not approved) is certain, so the next provider is tried at once.
  let start = m.provider ? order.indexOf(m.provider) : -1;
  if (start >= 0 && m.attempts > STICKY_TRIES) start = (start + 1) % order.length;
  const tryOrder = start > 0 ? [...order.slice(start), ...order.slice(0, start)] : order;
  for (const provider of tryOrder) {
    const def = getDefinition(provider);
    const fn = def?.channels?.[channel];
    if (!fn) continue;
    let ctx = st.ctx.get(provider);
    if (!ctx) {
      ctx = await buildContext(db, m.workspaceId, provider);
      st.ctx.set(provider, ctx);
    }
    // a slot under the provider's caps is taken first, atomically; with no slot the next provider is tried
    const cap = st.cfg.rateCaps[provider];
    if (cap && !(await reserveSlot(db, m.workspaceId, provider, cap, now))) {
      skippedForCap++;
      continue;
    }
    // the lease is set right here, immediately before the call. If another worker took the row meanwhile, nothing is sent.
    if (!(await renewLease(db, m, now))) {
      if (cap) await releaseSlot(db, m.workspaceId, provider, now);
      return;
    }
    const params: SendParams = {
      clientRef: m.id,
      language: tpl?.language ?? m.language ?? undefined,
      providerTemplateId: tpl?.providerTemplateId ?? undefined,
      templateName: tpl?.key,
      vars,
    };
    try {
      const r = await fn(ctx, {
        channel,
        to: [addressForSend(channel, to)],
        subject,
        body,
        params: params as unknown as Record<string, unknown>,
      });
      const providerMessageId = r.providerMessageId ?? m.id;
      // one update: the provider fields go in whatever a fast webhook already did to the status, and sending becomes sent
      const done = await db
        .update(commsMessages)
        .set({
          provider,
          providerMessageId,
          sentAt: now,
          lockedUntil: null,
          leaseToken: null,
          error: null,
          providerCode: null,
          status: sql`case when ${commsMessages.status} = 'sending' then 'sent' else ${commsMessages.status} end`,
        })
        .where(mine(m))
        .returning({ id: commsMessages.id });
      // the lease was lost during a very slow call: the row belongs to another worker now and is left alone
      if (!done.length) return;
      await recordEvent(
        db,
        { ...m, providerMessageId },
        provider,
        "sent",
        null,
        `send:${m.id}:${m.attempts}`,
      );
      await applyOrphanEvents(db, m.workspaceId, provider, providerMessageId, m.id);
      st.sentBy.set(provider, (st.sentBy.get(provider) ?? 0) + 1);
      if (st.wantsSent)
        try {
          await emit(db, m.workspaceId, "message.sent", {
            message_id: m.id,
            candidate_id: m.candidateId,
            channel,
            provider,
          });
        } catch {
          /* the outbox logs it */
        }
      stats.sent++;
      return;
    } catch (e) {
      const pe =
        e instanceof ProviderError
          ? e
          : new ProviderError(e instanceof Error ? e.message : String(e), false, "error");
      errors.push({
        provider,
        message: pe.message.slice(0, 200),
        permanent: pe.permanent,
        code: pe.code,
      });
      if (!pe.permanent) {
        // outcome unknown: stay with this provider for the retry (the slot stays used: the provider may have taken it)
        await db.update(commsMessages).set({ provider }).where(mine(m));
        break;
      }
      // a certain refusal sent nothing: the slot goes back
      if (cap) await releaseSlot(db, m.workspaceId, provider, now);
    }
  }
  if (!errors.length && skippedForCap) {
    // every provider is at its cap: wait, and do not spend a try
    if (await requeue(db, m, new Date(now.getTime() + 30_000), true)) stats.requeued++;
    return;
  }
  await failOrRetry(db, m, now, stats, errors);
}

async function failOrRetry(
  db: Db,
  m: Msg,
  now: Date,
  stats: DispatchStats,
  errors: { provider: string; message: string; permanent: boolean; code?: string }[],
) {
  const last = errors[errors.length - 1];
  const message = errors
    .map((e) => `${e.provider}: ${e.message}`)
    .join("; ")
    .slice(0, 500);
  const allPermanent = errors.length > 0 && errors.every((e) => e.permanent);
  if (allPermanent || m.attempts >= MAX_ATTEMPTS) {
    const status = allPermanent ? "failed" : "dead";
    const ended = await db
      .update(commsMessages)
      .set({
        status,
        failedAt: now,
        error: message,
        providerCode: last?.code ?? null,
        lockedUntil: null,
        leaseToken: null,
      })
      .where(mine(m))
      .returning({ id: commsMessages.id });
    if (!ended.length) return;
    await recordEvent(
      db,
      m,
      last?.provider ?? "hub",
      "failed",
      last?.code ?? null,
      `fail:${m.id}:${m.attempts}`,
      { error: message },
    );
    try {
      await emit(db, m.workspaceId, "message.failed", {
        message_id: m.id,
        candidate_id: m.candidateId,
        channel: m.channel,
        dead: status === "dead",
        code: last?.code ?? null,
      });
    } catch {
      /* the outbox logs it */
    }
    stats[status === "dead" ? "dead" : "failed"]++;
    return;
  }
  const wait = BACKOFF_SECONDS[Math.min(m.attempts - 1, BACKOFF_SECONDS.length - 1)];
  if (!(await requeue(db, m, new Date(now.getTime() + wait * 1000), false, message))) return;
  await recordEvent(
    db,
    m,
    last?.provider ?? "hub",
    "queued",
    last?.code ?? null,
    `retry:${m.id}:${m.attempts}`,
    { error: message, retry_in_seconds: wait },
  );
  stats.requeued++;
}

/** One pass: reap, claim up to `limit`, send with `concurrency` at a time. Safe to call from several workers at once. */
export async function dispatchBatch(
  db: Db,
  opts: {
    limit?: number;
    now?: Date;
    concurrency?: number;
    /** test seam: runs after a message is claimed and before it is looked at, to hold a worker back */
    beforeSend?: (m: Msg) => Promise<void>;
  } = {},
): Promise<DispatchStats> {
  const now = opts.now ?? new Date();
  const stats = zero();
  const reaped = await reapExpired(db, now);
  stats.dead += reaped.dead;
  const batch = await claim(db, opts.limit ?? 200, now);
  stats.claimed = batch.length;
  if (!batch.length) return stats;
  const states = new Map<string, WsState>();
  const subsByWs = new Map<string, boolean>();
  const lastInbound = new Map<string, Date | null>();
  const status = new Map<string, string>();
  const threadIds = [...new Set(batch.map((m) => m.threadId))];
  for (const r of await db
    .select({ id: commsThreads.id, at: commsThreads.lastInboundAt })
    .from(commsThreads)
    .where(inArray(commsThreads.id, threadIds)))
    lastInbound.set(r.id, r.at);
  const candIds = [...new Set(batch.map((m) => m.candidateId).filter((x): x is string => !!x))];
  if (candIds.length)
    for (const r of await db
      .select({ id: candidates.id, status: candidates.status })
      .from(candidates)
      .where(inArray(candidates.id, candIds)))
      status.set(r.id, r.status);
  // consent and status for everyone at once, grouped by workspace, channel and purpose
  const gates = new Map<string, Gate>();
  const groups = new Map<string, Msg[]>();
  for (const m of batch)
    if (m.candidateId && m.legalBasis !== "test") {
      const k = `${m.workspaceId}|${m.channel}|${m.purpose}`;
      groups.set(k, [...(groups.get(k) ?? []), m]);
    }
  for (const [k, ms] of groups) {
    const [ws, channel, purpose] = k.split("|");
    const people = ms.flatMap((m) => {
      const address = dec(m.toEnc, aadMsg(m.id, "to"));
      return address
        ? [
            {
              candidateId: m.candidateId!,
              status: status.get(m.candidateId!) ?? "active",
              address,
              lastInboundAt: lastInbound.get(m.threadId) ?? null,
            },
          ]
        : [];
    });
    const g = await checkMany(db, ws, people, channel as Channel, purpose as Purpose);
    for (const m of ms) {
      // one person can have several messages in the batch; the answer is per person, channel and purpose
      const r = g.get(m.candidateId!);
      if (r) gates.set(m.id, r);
    }
  }
  for (const m of batch) {
    if (!states.has(m.workspaceId)) {
      if (!subsByWs.has(m.workspaceId)) {
        const subs = await db
          .select({ events: webhookSubscriptions.events })
          .from(webhookSubscriptions)
          .where(
            and(
              eq(webhookSubscriptions.workspaceId, m.workspaceId),
              eq(webhookSubscriptions.enabled, true),
            ),
          );
        subsByWs.set(
          m.workspaceId,
          subs.some((x) => (x.events as string[]).some((e) => e === "*" || e === "message.sent")),
        );
      }
      states.set(m.workspaceId, {
        cfg: await loadConfig(db, m.workspaceId),
        providers: new Map(),
        ctx: new Map(),
        gates,
        lastInbound,
        status,
        wantsSent: subsByWs.get(m.workspaceId)!,
        sentBy: new Map(),
      });
    }
  }
  let next = 0;
  const workers = Array.from(
    { length: Math.min(opts.concurrency ?? 8, batch.length) },
    async () => {
      while (next < batch.length) {
        const m = batch[next++];
        try {
          await opts.beforeSend?.(m);
          await sendOne(db, m, states.get(m.workspaceId)!, now, stats);
        } catch (e) {
          // an unexpected error: give the message back (its try is already counted) so it is neither lost nor stuck
          await failOrRetry(db, m, now, stats, [
            {
              provider: "hub",
              message: e instanceof Error ? e.message : String(e),
              permanent: false,
              code: "internal",
            },
          ]);
        }
      }
    },
  );
  await Promise.all(workers);
  for (const [ws, st] of states)
    for (const [provider, n] of st.sentBy)
      await bumpUsage(db, ws, provider, "messages", n).catch(() => undefined);
  return stats;
}

/** Keeps dispatching until the queue has nothing due or the time budget is spent. */
export async function dispatchAll(
  db: Db,
  opts: { budgetMs?: number; limit?: number; concurrency?: number } = {},
): Promise<DispatchStats> {
  const total = zero();
  const stop = Date.now() + (opts.budgetMs ?? 45_000);
  for (;;) {
    const s = await dispatchBatch(db, { limit: opts.limit, concurrency: opts.concurrency });
    for (const k of Object.keys(total) as (keyof DispatchStats)[]) total[k] += s[k];
    if (!s.claimed || Date.now() > stop) break;
  }
  return total;
}
