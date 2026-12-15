/**
 * Opt-outs, opt-ins and the question "may we send this?" (plan 7.11, 11). A STOP on any channel (English, Hindi or Hinglish, see intent.ts) puts
 * the person on the suppression list for ALL channels, cancels everything waiting for them (queued sends, bulk rows, running sequences) in one statement, and
 * is written to an append only ledger with the keyword and the legal basis. The sender checks again right before it calls a provider, so a
 * message that was already claimed by a worker still does not go out.
 */
import { createHash } from "node:crypto";
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import { toE164 } from "../ai/rule-extract";
import type { Db } from "../db/client";
import {
  commsConsentLedger,
  commsEnrollments,
  commsMessages,
  commsSuppressions,
  consents,
} from "../db/schema";
import { writeAudit } from "../services/audit";
import { emit } from "../webhooks/outbound";
import { CHANNELS, addressForSend, addressIdx, type Channel, type Purpose } from "./common";

export { detectIntent, type Intent } from "./intent";

/**
 * The old capture list kept only a hash of the address. Rows adopted from it carry that hash in `legacy_hash`; the same hash is computed
 * here so they keep blocking until the person opts in again. (Same recipe as the old capture code: workspace, channel, normalised address.)
 */
const legacyAddress = (channel: Channel, address: string) => {
  if (channel === "email") return address.trim().toLowerCase();
  const raw = address.trim();
  return toE164(raw.startsWith("+") ? raw : `+${raw}`) ?? raw.replace(/\D/g, "");
};
export const legacyHash = (workspaceId: string, channel: Channel, address: string) =>
  createHash("sha256")
    .update(`${workspaceId}|${channel}|${legacyAddress(channel, addressForSend(channel, address))}`)
    .digest("hex");

const PURPOSES_FOR: Record<string, string[]> = {
  all: ["whatsapp", "sms", "email", "marketing"],
  whatsapp: ["whatsapp"],
  sms: ["sms"],
  email: ["email"],
  marketing: ["marketing"],
};

export interface OptInput {
  workspaceId: string;
  candidateId?: string | null;
  /** `marketing` stops promotions and newsletters on every channel and leaves messages about the person's application alone */
  channel: Channel | "all" | "marketing";
  address?: { channel: Channel; value: string } | null;
  keyword?: string | null;
  legalBasis?: string;
  source: "inbound_keyword" | "recruiter" | "candidate_link" | "import" | "provider";
  recordedBy?: string | null;
  note?: string | null;
  messageId?: string | null;
  actorLabel?: string;
}

export async function recordOptOut(db: Db, i: OptInput) {
  const idx = i.address ? addressIdx(i.address.channel, i.address.value) : null;
  const now = new Date();
  const [ledger] = await db
    .insert(commsConsentLedger)
    .values({
      workspaceId: i.workspaceId,
      candidateId: i.candidateId ?? null,
      channel: i.channel,
      addressIdx: idx,
      kind: "opt_out",
      keyword: i.keyword ?? null,
      legalBasis: i.legalBasis ?? "withdrawal",
      source: i.source,
      messageId: i.messageId ?? null,
      recordedBy: i.recordedBy ?? null,
      note: i.note ?? null,
    })
    .returning();
  // the suppression list: by candidate and by address, so it also holds when we only know the number
  if (i.candidateId)
    await db
      .insert(commsSuppressions)
      .values({ workspaceId: i.workspaceId, candidateId: i.candidateId, channel: i.channel })
      .onConflictDoNothing();
  if (idx)
    await db
      .insert(commsSuppressions)
      .values({ workspaceId: i.workspaceId, addressIdx: idx, channel: i.channel })
      .onConflictDoNothing();
  const channels: Channel[] =
    i.channel === "all" || i.channel === "marketing" ? [...CHANNELS] : [i.channel];
  // cancel everything that is waiting, in one statement
  const who = [] as ReturnType<typeof eq>[];
  if (i.candidateId) who.push(eq(commsMessages.candidateId, i.candidateId));
  if (idx) who.push(eq(commsMessages.toIdx, idx));
  let cancelled = 0;
  if (who.length) {
    const r = await db
      .update(commsMessages)
      .set({ status: "cancelled", cancelledReason: "opted_out", lockedUntil: null })
      .where(
        and(
          eq(commsMessages.workspaceId, i.workspaceId),
          eq(commsMessages.direction, "out"),
          inArray(commsMessages.status, ["queued", "draft"]),
          inArray(commsMessages.channel, channels),
          i.channel === "marketing" ? eq(commsMessages.purpose, "marketing") : sql`true`,
          or(...who),
        ),
      )
      .returning({ id: commsMessages.id });
    cancelled = r.length;
  }
  let stopped = 0;
  if (i.candidateId && i.channel === "all") {
    const r = await db
      .update(commsEnrollments)
      .set({ status: "stopped", stopReason: "opted_out", nextRunAt: null })
      .where(
        and(
          eq(commsEnrollments.workspaceId, i.workspaceId),
          eq(commsEnrollments.candidateId, i.candidateId),
          eq(commsEnrollments.status, "active"),
        ),
      )
      .returning({ id: commsEnrollments.id });
    stopped = r.length;
  }
  // an open pre-screen (WhatsApp, web or voice) of this person ends now; a promotions-only opt-out leaves it alone
  let prescreensStopped = 0;
  if (i.candidateId && i.channel !== "marketing") {
    const { stopForCandidate } = await import("../prescreen/service");
    prescreensStopped = await stopForCandidate(
      db,
      i.workspaceId,
      i.candidateId,
      i.source === "inbound_keyword" ? "stop" : "opted_out",
    );
  }
  if (i.candidateId)
    await db.insert(consents).values(
      PURPOSES_FOR[i.channel].map((purpose) => ({
        workspaceId: i.workspaceId,
        candidateId: i.candidateId!,
        purpose,
        channel: i.source === "inbound_keyword" ? "message" : "manual",
        given: false,
        withdrawnAt: now,
        source: `comms:${i.source}`,
      })),
    );
  await writeAudit(db, {
    workspaceId: i.workspaceId,
    actorUserId: i.recordedBy ?? null,
    actorLabel: i.actorLabel ?? (i.recordedBy ? undefined : "system:comms"),
    action: "comms.opted_out",
    entityType: "candidate",
    entityId: i.candidateId ?? undefined,
    after: {
      channel: i.channel,
      keyword: i.keyword,
      source: i.source,
      cancelled,
      stopped,
      prescreens_stopped: prescreensStopped,
    },
  });
  try {
    await emit(db, i.workspaceId, "message.opted_out", {
      candidate_id: i.candidateId ?? null,
      channel: i.channel,
      source: i.source,
    });
  } catch {
    /* the outbox logs it */
  }
  return { ledgerId: ledger.id, cancelled, stopped, at: now };
}

export async function recordOptIn(db: Db, i: OptInput) {
  const idx = i.address ? addressIdx(i.address.channel, i.address.value) : null;
  const now = new Date();
  await db.insert(commsConsentLedger).values({
    workspaceId: i.workspaceId,
    candidateId: i.candidateId ?? null,
    channel: i.channel,
    addressIdx: idx,
    kind: "opt_in",
    keyword: i.keyword ?? null,
    legalBasis: i.legalBasis ?? "consent",
    source: i.source,
    messageId: i.messageId ?? null,
    recordedBy: i.recordedBy ?? null,
    note: i.note ?? null,
  });
  // a START on one channel lifts that channel (and an "all" block only for that channel: the all-row is replaced by the other channels)
  const lift = and(
    eq(commsSuppressions.workspaceId, i.workspaceId),
    or(
      i.candidateId ? eq(commsSuppressions.candidateId, i.candidateId) : sql`false`,
      idx ? eq(commsSuppressions.addressIdx, idx) : sql`false`,
      i.address
        ? eq(
            commsSuppressions.legacyHash,
            legacyHash(i.workspaceId, i.address.channel, i.address.value),
          )
        : sql`false`,
    ),
    i.channel === "all"
      ? sql`true`
      : i.channel === "marketing"
        ? eq(commsSuppressions.channel, "marketing")
        : inArray(commsSuppressions.channel, [i.channel, "all"]),
  );
  const removed = await db.delete(commsSuppressions).where(lift).returning();
  if (
    i.channel !== "all" &&
    i.channel !== "marketing" &&
    removed.some((r) => r.channel === "all")
  ) {
    for (const ch of CHANNELS)
      if (ch !== i.channel) {
        if (i.candidateId)
          await db
            .insert(commsSuppressions)
            .values({ workspaceId: i.workspaceId, candidateId: i.candidateId, channel: ch })
            .onConflictDoNothing();
        if (idx)
          await db
            .insert(commsSuppressions)
            .values({ workspaceId: i.workspaceId, addressIdx: idx, channel: ch })
            .onConflictDoNothing();
      }
  }
  // A keyword (START) or a provider event only lifts the block. It never says "yes, you may message me": consent is written only when a
  // person records it (the recruiter with a note, the candidate's own link, an import).
  if (i.candidateId && i.source !== "inbound_keyword" && i.source !== "provider")
    await db.insert(consents).values(
      PURPOSES_FOR[i.channel].map((purpose) => ({
        workspaceId: i.workspaceId,
        candidateId: i.candidateId!,
        purpose,
        channel: "manual",
        given: true,
        givenAt: now,
        source: `comms:${i.source}`,
      })),
    );
  await writeAudit(db, {
    workspaceId: i.workspaceId,
    actorUserId: i.recordedBy ?? null,
    actorLabel: i.actorLabel ?? (i.recordedBy ? undefined : "system:comms"),
    action: "comms.opted_in",
    entityType: "candidate",
    entityId: i.candidateId ?? undefined,
    after: { channel: i.channel, keyword: i.keyword, source: i.source },
  });
  try {
    await emit(db, i.workspaceId, "message.opted_in", {
      candidate_id: i.candidateId ?? null,
      channel: i.channel,
    });
  } catch {
    /* the outbox logs it */
  }
}

/**
 * Is this person or address on the suppression list? A block on the channel (or on all channels) stops every message. A `marketing` block stops
 * only marketing, so opting out of promotions never silently stops mail about the person's own application. `workspaceId` null checks every
 * workspace (for senders that do not know theirs): the address is what matters.
 */
export async function isSuppressed(
  db: Db,
  workspaceId: string | null,
  p: {
    candidateId?: string | null;
    channel: Channel;
    address?: string | null;
    purpose?: Purpose;
  },
): Promise<boolean> {
  const idx = p.address ? addressIdx(p.channel, p.address) : null;
  const who = [] as ReturnType<typeof eq>[];
  if (p.candidateId) who.push(eq(commsSuppressions.candidateId, p.candidateId));
  if (idx) who.push(eq(commsSuppressions.addressIdx, idx));
  if (p.address && workspaceId)
    who.push(eq(commsSuppressions.legacyHash, legacyHash(workspaceId, p.channel, p.address)));
  if (!who.length) return false;
  const blocking = p.purpose === "marketing" ? [p.channel, "all", "marketing"] : [p.channel, "all"];
  const [r] = await db
    .select({ id: commsSuppressions.id })
    .from(commsSuppressions)
    .where(
      and(
        workspaceId ? eq(commsSuppressions.workspaceId, workspaceId) : sql`true`,
        inArray(commsSuppressions.channel, blocking),
        or(...who),
      ),
    )
    .limit(1);
  return !!r;
}

/** True when the person has stopped everything (an "all channels" opt-out). A voice call is no channel of its own, so only this ends it. */
export async function isFullyOptedOut(db: Db, workspaceId: string, candidateId: string) {
  const [r] = await db
    .select({ id: commsSuppressions.id })
    .from(commsSuppressions)
    .where(
      and(
        eq(commsSuppressions.workspaceId, workspaceId),
        eq(commsSuppressions.candidateId, candidateId),
        eq(commsSuppressions.channel, "all"),
      ),
    )
    .limit(1);
  return !!r;
}

export async function hasConsent(
  db: Db,
  workspaceId: string,
  candidateId: string,
  purposes: string[],
) {
  const rows = await db
    .select()
    .from(consents)
    .where(
      and(
        eq(consents.workspaceId, workspaceId),
        eq(consents.candidateId, candidateId),
        inArray(consents.purpose, purposes),
      ),
    )
    .orderBy(desc(consents.createdAt));
  // the latest row per purpose decides
  const seen = new Set<string>();
  for (const r of rows) {
    if (seen.has(r.purpose)) continue;
    seen.add(r.purpose);
    if (r.given && !r.withdrawnAt) return true;
  }
  return false;
}

export type Gate =
  | { ok: true; legalBasis: "consent" | "service_window" | "application" | "legitimate_interest" }
  | { ok: false; reason: "opted_out" | "no_consent" | "no_contact" | "do_not_contact" };

/**
 * May this message go to this person on this channel for this purpose?
 *  - an opt-out always wins, for every purpose;
 *  - WhatsApp and SMS need consent for that channel, or (WhatsApp) the person wrote to us in the last 24 hours;
 *  - marketing needs marketing consent on top; email about their own application needs nothing more than not being suppressed.
 */
export async function checkCanSend(
  db: Db,
  workspaceId: string,
  p: {
    candidateId: string | null;
    candidateStatus?: string | null;
    channel: Channel;
    address: string | null;
    purpose: Purpose;
    lastInboundAt?: Date | null;
    now?: Date;
    /** a test to the sender's own device: consent is skipped, the suppression list is not */
    test?: boolean;
  },
): Promise<Gate> {
  if (!p.address) return { ok: false, reason: "no_contact" };
  if (p.candidateStatus === "do_not_contact" || p.candidateStatus === "anonymised")
    return { ok: false, reason: "do_not_contact" };
  if (await isSuppressed(db, workspaceId, p)) return { ok: false, reason: "opted_out" };
  if (p.test) return { ok: true, legalBasis: "service_window" };
  const now = p.now ?? new Date();
  const inWindow =
    p.channel === "whatsapp" &&
    !!p.lastInboundAt &&
    now.getTime() - p.lastInboundAt.getTime() < 24 * 3600_000;
  if (p.purpose === "marketing") {
    if (!p.candidateId) return { ok: false, reason: "no_consent" };
    // marketing needs its own consent row; the channel's consent (WhatsApp, SMS) covers messages about the application only, so on those
    // channels both are needed
    if (!(await hasConsent(db, workspaceId, p.candidateId, ["marketing"])))
      return { ok: false, reason: "no_consent" };
    if (p.channel !== "email" && !(await hasConsent(db, workspaceId, p.candidateId, [p.channel])))
      return { ok: false, reason: "no_consent" };
    return { ok: true, legalBasis: "consent" };
  }
  if (p.channel === "email")
    return {
      ok: true,
      legalBasis: p.purpose === "transactional" ? "application" : "legitimate_interest",
    };
  if (inWindow) return { ok: true, legalBasis: "service_window" };
  if (!p.candidateId) return { ok: false, reason: "no_consent" };
  if (!(await hasConsent(db, workspaceId, p.candidateId, [p.channel])))
    return { ok: false, reason: "no_consent" };
  return { ok: true, legalBasis: "consent" };
}

export const GATE_TEXT: Record<string, string> = {
  opted_out: "This person opted out of messages",
  no_consent: "This person has not agreed to messages on this channel",
  no_contact: "There is no address for this channel",
  do_not_contact: "This candidate is marked do not contact",
};

/** The current state shown on a candidate: per channel, may we write, and the last ledger entries. */
export async function consentStateFor(db: Db, workspaceId: string, candidateId: string) {
  const sup = await db
    .select()
    .from(commsSuppressions)
    .where(
      and(
        eq(commsSuppressions.workspaceId, workspaceId),
        eq(commsSuppressions.candidateId, candidateId),
      ),
    );
  const ledger = await db
    .select()
    .from(commsConsentLedger)
    .where(
      and(
        eq(commsConsentLedger.workspaceId, workspaceId),
        eq(commsConsentLedger.candidateId, candidateId),
      ),
    )
    .orderBy(desc(commsConsentLedger.createdAt))
    .limit(50);
  const blocked = new Set(sup.map((s) => s.channel));
  const marketing = {
    opted_out: blocked.has("all") || blocked.has("marketing"),
    consent: await hasConsent(db, workspaceId, candidateId, ["marketing"]),
  };
  const channels = Object.fromEntries(
    CHANNELS.map((c) => [
      c,
      { opted_out: blocked.has("all") || blocked.has(c), consent: null as boolean | null },
    ]),
  ) as Record<Channel, { opted_out: boolean; consent: boolean | null }>;
  for (const c of CHANNELS)
    channels[c].consent =
      c === "email" ? null : await hasConsent(db, workspaceId, candidateId, [c]);
  return {
    channels,
    marketing,
    ledger: ledger.map((l) => ({
      id: l.id,
      at: l.createdAt.toISOString(),
      kind: l.kind,
      channel: l.channel,
      keyword: l.keyword,
      legal_basis: l.legalBasis,
      source: l.source,
      note: l.note,
    })),
  };
}

export async function listSuppressions(db: Db, workspaceId: string, limit = 200) {
  const rows = await db
    .select()
    .from(commsSuppressions)
    .where(eq(commsSuppressions.workspaceId, workspaceId))
    .orderBy(desc(commsSuppressions.since))
    .limit(limit);
  return rows.map((s) => ({
    id: s.id,
    candidate_id: s.candidateId,
    channel: s.channel,
    reason: s.reason,
    since: s.since.toISOString(),
    by_address: !!s.addressIdx,
  }));
}

/** The same decision as checkCanSend for many people at once (bulk previews and sends): two queries instead of three per person. */
export async function checkMany(
  db: Db,
  workspaceId: string,
  people: {
    candidateId: string;
    status: string;
    address: string | null;
    lastInboundAt?: Date | null;
  }[],
  channel: Channel,
  purpose: Purpose,
): Promise<Map<string, Gate>> {
  const out = new Map<string, Gate>();
  const ids = people.map((p) => p.candidateId);
  const idxs = people.filter((p) => p.address).map((p) => addressIdx(channel, p.address!));
  const legacy = people
    .filter((p) => p.address)
    .map((p) => legacyHash(workspaceId, channel, p.address!));
  const blocking = purpose === "marketing" ? [channel, "all", "marketing"] : [channel, "all"];
  const sup = ids.length
    ? await db
        .select()
        .from(commsSuppressions)
        .where(
          and(
            eq(commsSuppressions.workspaceId, workspaceId),
            inArray(commsSuppressions.channel, blocking),
            or(
              inArray(commsSuppressions.candidateId, ids),
              idxs.length ? inArray(commsSuppressions.addressIdx, idxs) : sql`false`,
              legacy.length ? inArray(commsSuppressions.legacyHash, legacy) : sql`false`,
            ),
          ),
        )
    : [];
  const supC = new Set(sup.map((s) => s.candidateId).filter(Boolean));
  const supA = new Set(sup.map((s) => s.addressIdx).filter(Boolean));
  const supL = new Set(sup.map((s) => s.legacyHash).filter(Boolean));
  const purposes = purpose === "marketing" ? ["marketing", channel] : [channel];
  const cons =
    ids.length && (purpose === "marketing" || channel !== "email")
      ? await db
          .select()
          .from(consents)
          .where(
            and(
              eq(consents.workspaceId, workspaceId),
              inArray(consents.candidateId, ids),
              inArray(consents.purpose, purposes),
            ),
          )
          .orderBy(desc(consents.createdAt))
      : [];
  // the latest row per person and purpose decides
  const granted = new Set<string>();
  const seen = new Set<string>();
  for (const r of cons) {
    const k = `${r.candidateId}:${r.purpose}`;
    if (seen.has(k)) continue;
    seen.add(k);
    if (r.given && !r.withdrawnAt) granted.add(k);
  }
  // marketing needs its own row (plus the channel's on WhatsApp and SMS); the channel's consent alone covers transactional messages only
  const okC = new Set<string>();
  for (const p of people) {
    const has = (x: string) => granted.has(`${p.candidateId}:${x}`);
    if (
      purpose === "marketing"
        ? has("marketing") && (channel === "email" || has(channel))
        : has(channel)
    )
      okC.add(p.candidateId);
  }
  const now = Date.now();
  for (const p of people) {
    if (!p.address) out.set(p.candidateId, { ok: false, reason: "no_contact" });
    else if (p.status === "do_not_contact" || p.status === "anonymised")
      out.set(p.candidateId, { ok: false, reason: "do_not_contact" });
    else if (
      supC.has(p.candidateId) ||
      supA.has(addressIdx(channel, p.address)) ||
      supL.has(legacyHash(workspaceId, channel, p.address))
    )
      out.set(p.candidateId, { ok: false, reason: "opted_out" });
    else if (purpose === "marketing")
      out.set(
        p.candidateId,
        okC.has(p.candidateId)
          ? { ok: true, legalBasis: "consent" }
          : { ok: false, reason: "no_consent" },
      );
    else if (channel === "email")
      out.set(p.candidateId, {
        ok: true,
        legalBasis: purpose === "transactional" ? "application" : "legitimate_interest",
      });
    else if (
      channel === "whatsapp" &&
      p.lastInboundAt &&
      now - p.lastInboundAt.getTime() < 24 * 3600_000
    )
      out.set(p.candidateId, { ok: true, legalBasis: "service_window" });
    else
      out.set(
        p.candidateId,
        okC.has(p.candidateId)
          ? { ok: true, legalBasis: "consent" }
          : { ok: false, reason: "no_consent" },
      );
  }
  return out;
}
