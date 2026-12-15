/** Putting a message on the send queue. The messages table is the queue: a row with status queued is picked up by the dispatcher (dispatch.ts). */
import { and, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { commsMessages, commsTemplates, commsThreads } from "../db/schema";
import { checkCanSend, checkMany, type Gate } from "./consent";
import {
  aadMsg,
  addressForSend,
  addressIdx,
  contactAddress,
  encryptText,
  ensureThread,
  loadContact,
  uuidv7,
  type CandidateContact,
  type Channel,
  type Purpose,
} from "./common";
import { loadConfig, type CommsConfig } from "./settings";
import { nextAllowed } from "./quiet";

export interface EnqueueInput {
  candidateId: string;
  channel: Channel;
  purpose: Purpose;
  subject?: string | null;
  body: string;
  /** values of the template variables in order (providers that fill their own approved template) */
  vars?: string[];
  language?: string | null;
  templateId?: string | null;
  applicationId?: string | null;
  idempotencyKey?: string;
  sequenceEnrollmentId?: string | null;
  bulkSendId?: string | null;
  createdBy?: string | null;
  approvedBy?: string | null;
  /** earliest send time (a sequence delay); quiet hours can push it later */
  notBefore?: Date;
  /** the contact when the caller already loaded it (bulk sends) */
  contact?: CandidateContact;
  /** the settings when the caller already loaded them */
  config?: CommsConfig;
}
export type EnqueueResult =
  | { id: string; status: "queued"; nextAttemptAt: Date; duplicate?: boolean }
  | { id: null; status: "blocked"; reason: Exclude<Gate, { ok: true }>["reason"] };

export async function enqueueMessage(
  db: Db,
  workspaceId: string,
  i: EnqueueInput,
): Promise<EnqueueResult> {
  const contact = i.contact ?? (await loadContact(db, workspaceId, i.candidateId));
  if (!contact) return { id: null, status: "blocked", reason: "no_contact" };
  const address = contactAddress(contact, i.channel);
  const to = address ? addressForSend(i.channel, address) : null;
  const thread = to
    ? await ensureThread(db, workspaceId, {
        channel: i.channel,
        address: to,
        candidateId: contact.id,
        applicationId: i.applicationId,
        subject: i.subject,
      })
    : null;
  const gate = await checkCanSend(db, workspaceId, {
    candidateId: contact.id,
    candidateStatus: contact.status,
    channel: i.channel,
    address: to,
    purpose: i.purpose,
    lastInboundAt: thread?.lastInboundAt ?? null,
  });
  if (!gate.ok) return { id: null, status: "blocked", reason: gate.reason };
  const now = new Date();
  let when = i.notBefore && i.notBefore > now ? i.notBefore : now;
  if (i.purpose !== "transactional") {
    const cfg = i.config ?? (await loadConfig(db, workspaceId));
    when = nextAllowed(when, cfg.quietHours);
  }
  const id = uuidv7();
  const inserted = await db
    .insert(commsMessages)
    .values({
      id,
      workspaceId,
      threadId: thread!.id,
      candidateId: contact.id,
      applicationId: i.applicationId ?? null,
      channel: i.channel,
      direction: "out",
      status: "queued",
      purpose: i.purpose,
      legalBasis: gate.legalBasis,
      subjectEnc: i.subject ? encryptText(i.subject, aadMsg(id, "subject")) : null,
      bodyEnc: encryptText(i.body, aadMsg(id, "body")),
      toEnc: encryptText(to!, aadMsg(id, "to")),
      toIdx: addressIdx(i.channel, to!),
      language: i.language ?? null,
      varsEnc: i.vars?.length ? encryptText(JSON.stringify(i.vars), aadMsg(id, "vars")) : null,
      templateId: i.templateId ?? null,
      sequenceEnrollmentId: i.sequenceEnrollmentId ?? null,
      bulkSendId: i.bulkSendId ?? null,
      idempotencyKey: i.idempotencyKey ?? null,
      createdBy: i.createdBy ?? null,
      approvedBy: i.approvedBy ?? i.createdBy ?? null,
      approvedAt: now,
      nextAttemptAt: when,
    })
    .onConflictDoNothing()
    .returning({ id: commsMessages.id });
  if (!inserted.length && i.idempotencyKey) {
    const [dup] = await db
      .select({ id: commsMessages.id, at: commsMessages.nextAttemptAt })
      .from(commsMessages)
      .where(
        and(
          eq(commsMessages.workspaceId, workspaceId),
          eq(commsMessages.idempotencyKey, i.idempotencyKey),
        ),
      );
    return { id: dup.id, status: "queued", nextAttemptAt: dup.at ?? now, duplicate: true };
  }
  await db.update(commsThreads).set({ lastMessageAt: now }).where(eq(commsThreads.id, thread!.id));
  return { id, status: "queued", nextAttemptAt: when };
}

/** Template facts the sender needs at send time (provider id and language). */
export async function templateForSend(db: Db, id: string | null) {
  if (!id) return null;
  const [t] = await db.select().from(commsTemplates).where(eq(commsTemplates.id, id));
  return t ?? null;
}

export async function queueDepth(db: Db, workspaceId: string) {
  const rows = await db.execute(sql`
    select status, count(*)::int as n from comms_messages
    where workspace_id = ${workspaceId} and direction = 'out' group by status`);
  return Object.fromEntries(
    (rows as unknown as { status: string; n: number }[]).map((r) => [r.status, r.n]),
  );
}

/**
 * Many messages at once (bulk sends, imports): threads are found once per address, consent is decided for everyone with two queries per channel and
 * purpose, and the rows go in with multi-row inserts. Same rules and the same result as calling enqueueMessage for each; a few queries instead of
 * several per message. `items` must carry the loaded `contact`.
 */
export async function enqueueMany(
  db: Db,
  workspaceId: string,
  items: (EnqueueInput & { contact: CandidateContact })[],
): Promise<EnqueueResult[]> {
  const out: EnqueueResult[] = new Array(items.length);
  const cfg = await loadConfig(db, workspaceId);
  const now = new Date();
  // threads, once per address and channel
  const threads = new Map<string, Awaited<ReturnType<typeof ensureThread>>>();
  const toOf = items.map((i) => {
    const a = contactAddress(i.contact, i.channel);
    return a ? addressForSend(i.channel, a) : null;
  });
  for (let n = 0; n < items.length; n++) {
    const to = toOf[n];
    if (!to) continue;
    const k = `${items[n].channel}|${to}`;
    if (!threads.has(k)) {
      const i = items[n];
      threads.set(
        k,
        await ensureThread(db, workspaceId, {
          channel: i.channel,
          address: to,
          candidateId: i.contact.id,
          applicationId: i.applicationId,
          subject: i.subject,
        }),
      );
    }
  }
  // consent for everyone, per channel and purpose
  const gates = new Map<string, Gate>();
  const groups = new Map<string, number[]>();
  items.forEach((i, n) =>
    groups.set(`${i.channel}|${i.purpose}`, [
      ...(groups.get(`${i.channel}|${i.purpose}`) ?? []),
      n,
    ]),
  );
  for (const [k, idx] of groups) {
    const [channel, purpose] = k.split("|") as [Channel, Purpose];
    const people = idx.map((n) => ({
      candidateId: items[n].contact.id,
      status: items[n].contact.status,
      address: toOf[n],
      lastInboundAt: toOf[n] ? (threads.get(`${channel}|${toOf[n]}`)?.lastInboundAt ?? null) : null,
    }));
    const r = await checkMany(db, workspaceId, people, channel, purpose);
    for (const n of idx) {
      const g = r.get(items[n].contact.id);
      if (g) gates.set(String(n), g);
    }
  }
  const rows: (typeof commsMessages.$inferInsert)[] = [];
  const rowOf: number[] = [];
  items.forEach((i, n) => {
    const g = gates.get(String(n));
    if (!toOf[n] || !g)
      return void (out[n] = { id: null, status: "blocked", reason: "no_contact" });
    if (!g.ok) return void (out[n] = { id: null, status: "blocked", reason: g.reason });
    const th = threads.get(`${i.channel}|${toOf[n]}`)!;
    const when =
      i.purpose !== "transactional"
        ? nextAllowed(i.notBefore && i.notBefore > now ? i.notBefore : now, cfg.quietHours)
        : i.notBefore && i.notBefore > now
          ? i.notBefore
          : now;
    const id = uuidv7();
    rows.push({
      id,
      workspaceId,
      threadId: th.id,
      candidateId: i.contact.id,
      applicationId: i.applicationId ?? null,
      channel: i.channel,
      direction: "out",
      status: "queued",
      purpose: i.purpose,
      legalBasis: g.legalBasis,
      subjectEnc: i.subject ? encryptText(i.subject, aadMsg(id, "subject")) : null,
      bodyEnc: encryptText(i.body, aadMsg(id, "body")),
      toEnc: encryptText(toOf[n]!, aadMsg(id, "to")),
      toIdx: addressIdx(i.channel, toOf[n]!),
      language: i.language ?? null,
      varsEnc: i.vars?.length ? encryptText(JSON.stringify(i.vars), aadMsg(id, "vars")) : null,
      templateId: i.templateId ?? null,
      sequenceEnrollmentId: i.sequenceEnrollmentId ?? null,
      bulkSendId: i.bulkSendId ?? null,
      idempotencyKey: i.idempotencyKey ?? null,
      createdBy: i.createdBy ?? null,
      approvedBy: i.approvedBy ?? i.createdBy ?? null,
      approvedAt: now,
      nextAttemptAt: when,
    });
    rowOf.push(n);
    out[n] = { id, status: "queued", nextAttemptAt: when };
  });
  for (let a = 0; a < rows.length; a += 500) {
    const chunk = rows.slice(a, a + 500);
    const done = await db
      .insert(commsMessages)
      .values(chunk)
      .onConflictDoNothing()
      .returning({ id: commsMessages.id });
    if (done.length < chunk.length) {
      const ok = new Set(done.map((d) => d.id));
      for (const [j, r] of chunk.entries()) {
        if (ok.has(r.id!)) continue;
        const n = rowOf[a + j];
        const [dup] = r.idempotencyKey
          ? await db
              .select({ id: commsMessages.id, at: commsMessages.nextAttemptAt })
              .from(commsMessages)
              .where(
                and(
                  eq(commsMessages.workspaceId, workspaceId),
                  eq(commsMessages.idempotencyKey, r.idempotencyKey),
                ),
              )
          : [];
        out[n] = dup
          ? { id: dup.id, status: "queued", nextAttemptAt: dup.at ?? now, duplicate: true }
          : { id: null, status: "blocked", reason: "no_contact" };
      }
    }
  }
  const touched = [...new Set(rows.map((r) => r.threadId))];
  for (let a = 0; a < touched.length; a += 500)
    await db
      .update(commsThreads)
      .set({ lastMessageAt: now })
      .where(inArray(commsThreads.id, touched.slice(a, a + 500)));
  return out;
}
