/**
 * Opt-out handling for capture. There is one list for the whole product: the communication hub's (comms_suppressions and its append only
 * ledger, comms/consent.ts). A STOP that capture reads on the WhatsApp number is written there, so the hub honours it too; a STOP the hub reads
 * stops capture drafts. What counts as STOP and START is decided in one place (comms/intent.ts). Rows that lived in the old capture list were
 * adopted by migration p6f_review_fixes. Only a hash of the number is ever kept in capture itself (`addressHash`, used for draft lookups).
 */
import { toE164 } from "../ai/rule-extract";
import type { Db } from "../db/client";
import { isSuppressed as hubIsSuppressed, recordOptIn, recordOptOut } from "../comms/consent";
import { sha } from "./common";

export type SuppressionChannel = "whatsapp" | "email" | "sms";

export function normaliseAddress(channel: SuppressionChannel, address: string): string {
  if (channel === "email") return address.trim().toLowerCase();
  const raw = address.trim();
  return toE164(raw.startsWith("+") ? raw : `+${raw}`) ?? raw.replace(/\D/g, "");
}

export const addressHash = (workspaceId: string, channel: SuppressionChannel, address: string) =>
  sha(`${workspaceId}|${channel}|${normaliseAddress(channel, address)}`);

export const isSuppressed = (
  db: Db,
  workspaceId: string,
  channel: SuppressionChannel,
  address: string,
  candidateId?: string | null,
) => hubIsSuppressed(db, workspaceId, { channel, address, candidateId });

/** A STOP read by capture: recorded in the hub ledger and suppression list for every channel, like a STOP the hub reads itself. */
export async function suppress(
  db: Db,
  workspaceId: string,
  channel: SuppressionChannel,
  address: string,
  opts: { keyword?: string | null; eventId?: string | null; candidateId?: string | null } = {},
) {
  await recordOptOut(db, {
    workspaceId,
    candidateId: opts.candidateId ?? null,
    channel: "all",
    address: { channel, value: normaliseAddress(channel, address) },
    keyword: opts.keyword ?? null,
    legalBasis: "withdrawal",
    source: "inbound_keyword",
    note: opts.eventId ? `capture event ${opts.eventId}` : null,
    actorLabel: "system:capture",
  });
}

/** A START (or UNSTOP) from a number that is on the list. It lifts the block; it does not record consent. */
export async function unsuppress(
  db: Db,
  workspaceId: string,
  channel: SuppressionChannel,
  address: string,
  opts: { keyword?: string | null; eventId?: string | null } = {},
) {
  await recordOptIn(db, {
    workspaceId,
    channel,
    address: { channel, value: normaliseAddress(channel, address) },
    keyword: opts.keyword ?? null,
    legalBasis: "request_of_the_person",
    source: "inbound_keyword",
    note: opts.eventId ? `capture event ${opts.eventId}` : null,
    actorLabel: "system:capture",
  });
}
