/** Shared pieces of the communication hub: channels, status order, address handling and the encrypted message fields. */
import { and, eq, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { candidates, commsThreads } from "../db/schema";
import { aadCandidate, blindIndex, decField, encField } from "../ats/pii";
import { decryptText, encryptText } from "../security/crypto";
import { uuidv7 } from "../db/id";

export const CHANNELS = ["email", "whatsapp", "sms"] as const;
export type Channel = (typeof CHANNELS)[number];
export const isChannel = (v: unknown): v is Channel =>
  typeof v === "string" && (CHANNELS as readonly string[]).includes(v);

export const PURPOSES = ["transactional", "outreach", "marketing"] as const;
export type Purpose = (typeof PURPOSES)[number];

/** Delivery states in the order they can only move forward. `failed` and `dead` are end states, `cancelled` and `blocked` never reached a provider. */
export const STATUS_RANK: Record<string, number> = {
  draft: 0,
  queued: 1,
  sending: 2,
  sent: 3,
  delivered: 4,
  read: 5,
};
export const OPEN_STATUSES = ["draft", "queued"] as const;

/** Seconds to wait before the next try, by attempt number just made. */
export const BACKOFF_SECONDS = [30, 120, 600, 3600, 21600];
export const MAX_ATTEMPTS = BACKOFF_SECONDS.length + 1;
/** A worker that claimed a message holds it this long; a crashed worker's messages come back after it. */
export const LEASE_SECONDS = 120;

export class CommsError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

export const addressKind = (c: Channel) => (c === "email" ? "email" : "phone");
export const addressIdx = (c: Channel, address: string) => blindIndex(addressKind(c), address);

/** E.164 for sending: a bare 10 digit number is Indian, 91xxxxxxxxxx and +91... are kept. */
export function toE164(phone: string): string {
  const d = phone.replace(/\D+/g, "");
  if (d.length === 10) return `+91${d}`;
  if (d.length === 11 && d.startsWith("0")) return `+91${d.slice(1)}`;
  return `+${d}`;
}
export const addressForSend = (c: Channel, address: string) =>
  c === "email" ? address.trim().toLowerCase() : toE164(address);

export const aadMsg = (id: string, f: string) => `comms_message:${id}:${f}`;
export const aadThread = (id: string, f: string) => `comms_thread:${id}:${f}`;
export const aadNote = (id: string) => `comms_note:${id}`;
export const enc = (plain: string | null | undefined, aad: string): string | null =>
  encField(plain, aad);
export const dec = (stored: string | null | undefined, aad: string): string | null =>
  decField(stored, aad);
export { encryptText, decryptText, uuidv7 };

export interface CandidateContact {
  id: string;
  fullName: string;
  status: string;
  email: string | null;
  phone: string | null;
  city: string | null;
}
export async function loadContact(
  db: Db,
  workspaceId: string,
  candidateId: string,
): Promise<CandidateContact | null> {
  const [c] = await db
    .select()
    .from(candidates)
    .where(and(eq(candidates.id, candidateId), eq(candidates.workspaceId, workspaceId)));
  if (!c) return null;
  return {
    id: c.id,
    fullName: c.fullName,
    status: c.status,
    email: decField(c.emailEnc, aadCandidate(c.id, "email")),
    phone: decField(c.phoneEnc, aadCandidate(c.id, "phone")),
    city: c.city,
  };
}
export const contactAddress = (c: CandidateContact, ch: Channel): string | null =>
  ch === "email" ? c.email : c.phone;

/** Finds or creates the thread for one address on one channel (the thread follows the candidate when we know who it is). */
export async function ensureThread(
  db: Db,
  workspaceId: string,
  p: {
    channel: Channel;
    address: string;
    candidateId?: string | null;
    applicationId?: string | null;
    subject?: string | null;
  },
) {
  const idx = addressIdx(p.channel, p.address);
  const [existing] = await db
    .select()
    .from(commsThreads)
    .where(
      and(
        eq(commsThreads.workspaceId, workspaceId),
        eq(commsThreads.channel, p.channel),
        eq(commsThreads.addressIdx, idx),
      ),
    );
  if (existing) {
    if (!existing.candidateId && p.candidateId)
      await db
        .update(commsThreads)
        .set({ candidateId: p.candidateId })
        .where(eq(commsThreads.id, existing.id));
    return existing;
  }
  const id = uuidv7();
  const inserted = await db
    .insert(commsThreads)
    .values({
      id,
      workspaceId,
      candidateId: p.candidateId ?? null,
      applicationId: p.applicationId ?? null,
      channel: p.channel,
      addressIdx: idx,
      addressEnc: encryptText(addressForSend(p.channel, p.address), aadThread(id, "address")),
      subjectEnc: p.subject ? encryptText(p.subject.slice(0, 300), aadThread(id, "subject")) : null,
    })
    .onConflictDoNothing()
    .returning();
  if (inserted[0]) return inserted[0];
  const [again] = await db
    .select()
    .from(commsThreads)
    .where(
      and(
        eq(commsThreads.workspaceId, workspaceId),
        eq(commsThreads.channel, p.channel),
        eq(commsThreads.addressIdx, idx),
      ),
    );
  return again;
}

/** A Date as a SQL parameter inside a raw `sql` template (the driver does not take Date objects there). */
export const ts = (d: Date) => sql`${d.toISOString()}::timestamptz`;
