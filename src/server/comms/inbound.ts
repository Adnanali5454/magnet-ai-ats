/**
 * A message from a candidate (WhatsApp, SMS, or an email reply). It lands in the thread, is scanned by the AI security layer (it is data, never
 * instructions), and is read for STOP and START keywords. A STOP is honoured on the spot, on every channel. Any real reply ends the sequences that
 * stop on reply. Nothing here answers the candidate: a person does that, or an approved template through a person's sequence.
 */
import { and, desc, eq, inArray, ne, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import {
  candidates,
  commsEnrollments,
  commsMessages,
  commsSequences,
  commsSuppressions,
  commsThreads,
  injectionFlags,
} from "../db/schema";
import { blindIndex } from "../ats/pii";
import { assessDocument } from "../intake/security";
import { emit } from "../webhooks/outbound";
import { writeAudit } from "../services/audit";
import type { ParsedInbound } from "./providers/types";
import {
  aadMsg,
  addressForSend,
  addressIdx,
  encryptText,
  ensureThread,
  uuidv7,
  type Channel,
} from "./common";
import { isSuppressed, recordOptIn, recordOptOut } from "./consent";
import { CONFIRM_STOP_TEXT, detectIntent } from "./intent";
import { recordProviderEvents } from "./webhooks";

export interface InboundResult {
  duplicate: boolean;
  messageId: string | null;
  candidateId: string | null;
  /** stop | start | confirm_stop (a bare "No": nothing changed, a confirm question waits as a draft) */
  intent: "stop" | "start" | "confirm_stop" | null;
  flagged: boolean;
  sequencesStopped: number;
}

async function matchCandidate(db: Db, workspaceId: string, channel: Channel, from: string) {
  const col = channel === "email" ? candidates.emailIdx : candidates.phoneIdx;
  const idx = blindIndex(channel === "email" ? "email" : "phone", from);
  const [c] = await db
    .select({ id: candidates.id, status: candidates.status })
    .from(candidates)
    .where(
      and(
        eq(candidates.workspaceId, workspaceId),
        eq(col, idx),
        ne(candidates.status, "anonymised"),
      ),
    )
    .orderBy(desc(candidates.lastActivityAt))
    .limit(1);
  return c ?? null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A bounce: the original message failed, and the address is suppressed for email. */
async function handleBounce(db: Db, workspaceId: string, m: ParsedInbound): Promise<void> {
  const ref = m.inReplyTo && UUID.test(m.inReplyTo) ? m.inReplyTo : null;
  if (!ref) return;
  const [orig] = await db
    .select()
    .from(commsMessages)
    .where(and(eq(commsMessages.id, ref), eq(commsMessages.workspaceId, workspaceId)));
  if (!orig) return;
  await recordProviderEvents(db, workspaceId, orig.provider ?? "email", [
    {
      eventId: `bounce:${orig.id}`,
      clientRef: orig.id,
      providerMessageId: orig.providerMessageId,
      status: "failed",
      code: "bounce",
      reason: "The mailbox does not exist or refused the message",
    },
  ]);
  if (orig.toIdx)
    await db
      .insert(commsSuppressions)
      .values({ workspaceId, channel: "email", addressIdx: orig.toIdx, reason: "bounce" })
      .onConflictDoNothing();
}

export async function receiveInbound(
  db: Db,
  workspaceId: string,
  provider: string,
  m: ParsedInbound,
): Promise<InboundResult> {
  const key = `in:${provider}:${m.eventId}`.slice(0, 250);
  const res: InboundResult = {
    duplicate: false,
    messageId: null,
    candidateId: null,
    intent: null,
    flagged: false,
    sequencesStopped: 0,
  };
  const [dup] = await db
    .select({ id: commsMessages.id })
    .from(commsMessages)
    .where(and(eq(commsMessages.workspaceId, workspaceId), eq(commsMessages.idempotencyKey, key)));
  if (dup) return { ...res, duplicate: true, messageId: dup.id };
  if (m.kind === "bounce") {
    await handleBounce(db, workspaceId, m);
    return res;
  }
  const channel = m.channel;
  const from = addressForSend(channel, m.from);
  const cand = await matchCandidate(db, workspaceId, channel, from);
  res.candidateId = cand?.id ?? null;
  const thread = await ensureThread(db, workspaceId, {
    channel,
    address: from,
    candidateId: cand?.id ?? null,
    subject: m.subject,
  });
  // data, not instructions: scan it; the text itself is kept exactly as written
  const text = (m.text ?? "").slice(0, 8000);
  const assessed = assessDocument({ text });
  const flagged = assessed.findings.length > 0;
  res.flagged = flagged;
  const id = uuidv7();
  const at = m.at ?? new Date();
  const inserted = await db
    .insert(commsMessages)
    .values({
      id,
      workspaceId,
      threadId: thread.id,
      candidateId: cand?.id ?? null,
      channel,
      direction: "in",
      status: "received",
      purpose: "transactional",
      subjectEnc: m.subject ? encryptText(m.subject.slice(0, 300), aadMsg(id, "subject")) : null,
      bodyEnc: encryptText(text, aadMsg(id, "body")),
      toIdx: addressIdx(channel, from),
      provider,
      providerMessageId: m.eventId.slice(0, 200),
      providerCode: m.kind === "auto_reply" ? "auto_reply" : null,
      idempotencyKey: key,
      flagged,
      sentAt: at,
      deliveredAt: at,
    })
    .onConflictDoNothing()
    .returning({ id: commsMessages.id });
  if (!inserted.length) return { ...res, duplicate: true };
  res.messageId = id;
  if (flagged && cand)
    await db.insert(injectionFlags).values(
      assessed.findings.slice(0, 5).map((f) => ({
        workspaceId,
        candidateId: cand.id,
        kind: f.kind,
        channel: "message",
        severity: f.severity,
        patternId: f.patternId ?? null,
        excerpt: f.excerpt.slice(0, 1000),
        score: f.score,
        detector: f.detector,
      })),
    );
  const auto = m.kind === "auto_reply";
  await db
    .update(commsThreads)
    .set({
      lastMessageAt: at,
      ...(auto
        ? {}
        : { lastInboundAt: at, unread: sql`${commsThreads.unread} + 1`, status: "open" }),
    })
    .where(eq(commsThreads.id, thread.id));
  if (!auto) {
    const intent = detectIntent(text);
    res.intent = intent?.kind ?? null;
    if (intent?.kind === "stop")
      await recordOptOut(db, {
        workspaceId,
        candidateId: cand?.id ?? null,
        channel: intent.scope === "marketing" ? "marketing" : "all",
        address: { channel, value: from },
        keyword: intent.keyword,
        legalBasis: "withdrawal",
        source: "inbound_keyword",
        messageId: id,
      });
    else {
      if (intent?.kind === "start") {
        // START only lifts a block that exists. It is not consent (recordOptIn writes none for a keyword), so a "Start date?" or a
        // START from someone who never opted out changes nothing.
        const who = { candidateId: cand?.id ?? null, channel, address: from };
        const blocked = await isSuppressed(db, workspaceId, who);
        const marketingOnly =
          !blocked && (await isSuppressed(db, workspaceId, { ...who, purpose: "marketing" }));
        if (blocked || marketingOnly)
          await recordOptIn(db, {
            workspaceId,
            candidateId: cand?.id ?? null,
            channel: blocked ? channel : "marketing",
            address: { channel, value: from },
            keyword: intent.keyword,
            legalBasis: "request_of_the_person",
            source: "inbound_keyword",
            messageId: id,
          });
        else res.intent = null;
      }
      if (intent?.kind === "confirm_stop" && cand)
        await draftConfirmStop(db, workspaceId, thread.id, cand.id, channel, from, m.subject);
      if (cand) res.sequencesStopped = await stopSequencesOnReply(db, workspaceId, cand.id);
    }
  }
  try {
    await emit(db, workspaceId, "message.received", {
      message_id: id,
      thread_id: thread.id,
      candidate_id: cand?.id ?? null,
      channel,
      flagged,
      opt_out: res.intent === "stop",
    });
  } catch {
    /* the outbox logs it */
  }
  if (flagged)
    await writeAudit(db, {
      workspaceId,
      actorLabel: "system:comms",
      action: "comms.inbound_flagged",
      entityType: "comms_message",
      entityId: id,
      after: { findings: assessed.findings.length },
    });
  return res;
}

/**
 * A bare "No" is not an opt-out (it may answer any question). A person sees a ready draft that asks "stop messaging you?" and decides whether
 * to send it; the draft is not sent by itself. One open draft per thread.
 */
async function draftConfirmStop(
  db: Db,
  workspaceId: string,
  threadId: string,
  candidateId: string,
  channel: Channel,
  address: string,
  subject?: string | null,
) {
  const [open] = await db
    .select({ id: commsMessages.id })
    .from(commsMessages)
    .where(
      and(
        eq(commsMessages.threadId, threadId),
        eq(commsMessages.direction, "out"),
        eq(commsMessages.status, "draft"),
        eq(commsMessages.providerCode, "confirm_stop"),
      ),
    )
    .limit(1);
  if (open) return;
  const mid = uuidv7();
  await db.insert(commsMessages).values({
    id: mid,
    workspaceId,
    threadId,
    candidateId,
    channel,
    direction: "out",
    status: "draft",
    purpose: "transactional",
    providerCode: "confirm_stop",
    subjectEnc:
      channel === "email"
        ? encryptText(`Re: ${(subject ?? "Your messages").slice(0, 200)}`, aadMsg(mid, "subject"))
        : null,
    bodyEnc: encryptText(CONFIRM_STOP_TEXT, aadMsg(mid, "body")),
    toEnc: encryptText(addressForSend(channel, address), aadMsg(mid, "to")),
    toIdx: addressIdx(channel, address),
  });
}

/** A reply ends every running sequence of that person that is set to stop on reply, and drops the messages those sequences still have queued. */
export async function stopSequencesOnReply(
  db: Db,
  workspaceId: string,
  candidateId: string,
): Promise<number> {
  const seqIds = db
    .select({ id: commsSequences.id })
    .from(commsSequences)
    .where(and(eq(commsSequences.workspaceId, workspaceId), eq(commsSequences.stopOnReply, true)));
  const stopped = await db
    .update(commsEnrollments)
    .set({ status: "stopped", stopReason: "replied", nextRunAt: null })
    .where(
      and(
        eq(commsEnrollments.workspaceId, workspaceId),
        eq(commsEnrollments.candidateId, candidateId),
        eq(commsEnrollments.status, "active"),
        inArray(commsEnrollments.sequenceId, seqIds),
      ),
    )
    .returning({ id: commsEnrollments.id });
  if (stopped.length)
    await db
      .update(commsMessages)
      .set({ status: "cancelled", cancelledReason: "replied" })
      .where(
        and(
          eq(commsMessages.workspaceId, workspaceId),
          eq(commsMessages.status, "queued"),
          inArray(
            commsMessages.sequenceEnrollmentId,
            stopped.map((s) => s.id),
          ),
        ),
      );
  return stopped.length;
}
