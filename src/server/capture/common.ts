/** Shared bits of the capture channels (docs/CAPTURE.md). */
import { and, eq } from "drizzle-orm";
import { createHash } from "node:crypto";
import type { Db } from "../db/client";
import { getSql } from "../db/client";
import { sources } from "../db/schema";

export const CHANNELS = ["mailbox", "meta", "linkedin", "whatsapp", "paste", "sheets"] as const;
export type Channel = (typeof CHANNELS)[number];
export const isChannel = (v: unknown): v is Channel =>
  typeof v === "string" && (CHANNELS as readonly string[]).includes(v);

export const CHANNEL_LABEL: Record<Channel, string> = {
  mailbox: "Jobs mailbox",
  meta: "Meta Lead Ads",
  linkedin: "LinkedIn",
  whatsapp: "WhatsApp CVs",
  paste: "Paste capture",
  sheets: "Sheets sync",
};

/** The source (channel) every captured application is counted under. Created on first use. */
export const SOURCE_FOR: Record<Channel, { key: string; name: string; kind: string }> = {
  mailbox: { key: "email_inbox", name: "Jobs mailbox", kind: "other" },
  meta: { key: "meta_lead_ads", name: "Meta Lead Ads", kind: "social" },
  linkedin: { key: "linkedin_comment", name: "LinkedIn comment", kind: "social" },
  whatsapp: { key: "whatsapp_cv", name: "WhatsApp CV", kind: "social" },
  paste: { key: "paste", name: "Pasted by a recruiter", kind: "manual" },
  sheets: { key: "sheet_sync", name: "Sheet sync", kind: "import" },
};

export async function ensureCaptureSource(db: Db, workspaceId: string, channel: Channel) {
  const s = SOURCE_FOR[channel];
  const find = () =>
    db
      .select()
      .from(sources)
      .where(and(eq(sources.workspaceId, workspaceId), eq(sources.key, s.key)));
  const [have] = await find();
  if (have) return have;
  await db
    .insert(sources)
    .values({ workspaceId, key: s.key, name: s.name, kind: s.kind })
    .onConflictDoNothing();
  return (await find())[0];
}

/** An error that retrying cannot fix (bad data, a rule). The event goes to the dead-letter view at once. */
export class PermanentError extends Error {}

export const sha = (s: string | Uint8Array) => createHash("sha256").update(s).digest("hex");

/** Turn any text into something isCampaign accepts (letters, digits, dot, dash, underscore; up to 60). */
export function safeCampaign(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const c = v
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^[^a-zA-Z0-9]+/, "")
    .slice(0, 60)
    .replace(/-+$/, "");
  return c || null;
}

/**
 * Spreadsheet formula injection: a text cell that starts with = + - @ (or a tab or carriage return, which some programs skip before reading
 * the formula) is run as a formula by Excel and Google Sheets. A leading single quote makes it plain text. Use for every cell of any
 * sheet or CSV that Magnet writes. Numbers and empty values pass unchanged.
 */
export function safeCell<T>(v: T): T | string {
  return typeof v === "string" && /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
}

export const asString = (v: unknown, max = 500): string | undefined =>
  typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined;

/**
 * Serialises work for one person across processes (a Postgres advisory lock on a reserved connection), so two events for the same
 * e-mail or phone never both create a new candidate.
 */
export async function withPersonLock<T>(
  workspaceId: string,
  keys: (string | undefined)[],
  fn: () => Promise<T>,
): Promise<T> {
  const ids = [...new Set(keys.filter((k): k is string => !!k).map((k) => k.toLowerCase()))].sort();
  if (!ids.length) return fn();
  const conn = await getSql().reserve();
  const pairs = ids.map((k) => {
    const h = createHash("sha256").update(`${workspaceId}|${k}`).digest();
    return [h.readInt32BE(0), h.readInt32BE(4)] as const;
  });
  try {
    for (const [a, b] of pairs) await conn`select pg_advisory_lock(${a}, ${b})`;
    return await fn();
  } finally {
    for (const [a, b] of pairs.reverse())
      await conn`select pg_advisory_unlock(${a}, ${b})`.catch(() => undefined);
    conn.release();
  }
}
