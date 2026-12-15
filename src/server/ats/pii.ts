/**
 * Personal fields: encrypted at rest (AES-256-GCM envelope, security/crypto.ts) with the row id bound as aad, plus a blind index
 * (HMAC-SHA256 of the normalised value) for exact match on email and phone without decrypting every row.
 * Blind index key: BLIND_INDEX_KEY if set (base64, 32 bytes), otherwise derived from APP_ENCRYPTION_KEY. Changing the key means
 * re-running the blind index rebuild (scripts/ats-reindex.ts, planned with intake); lookups by exact match fail until then.
 */
import { createHmac } from "node:crypto";
import { decryptText, encryptText, isEncrypted } from "../security/crypto";

function indexKey(): Buffer {
  const explicit = process.env.BLIND_INDEX_KEY;
  const base = explicit ?? process.env.APP_ENCRYPTION_KEY;
  if (!base) throw new Error("APP_ENCRYPTION_KEY is not set (see .env.example)");
  return createHmac("sha256", Buffer.from(base.trim(), "base64"))
    .update("magnet:blind-index:v1")
    .digest();
}

export const normalizeEmail = (v: string) => v.trim().toLowerCase();
/**
 * One address per mailbox for duplicate and self-referral checks: lower case, "+tag" removed from the local part, and for Gmail the dots
 * (and googlemail.com is gmail.com). "Asha.Rao+jobs@gmail.com" and "asharao@googlemail.com" are the same person.
 */
export function canonicalEmail(v: string): string {
  const e = normalizeEmail(v);
  const at = e.lastIndexOf("@");
  if (at < 1) return e;
  let local = e.slice(0, at).split("+")[0];
  let domain = e.slice(at + 1);
  if (domain === "googlemail.com") domain = "gmail.com";
  if (domain === "gmail.com") local = local.replace(/\./g, "");
  return `${local}@${domain}`;
}
/** Digits only, last 10 kept when longer, so +91 98765 43210, 098765 43210 and 9876543210 all match. */
export function normalizePhone(v: string): string {
  const d = v.replace(/\D+/g, "");
  return d.length > 10 ? d.slice(-10) : d.replace(/^0+/, "");
}
export function normalizeLink(v: string): string {
  try {
    const u = new URL(/^https?:\/\//i.test(v) ? v : `https://${v}`);
    return `${u.hostname.replace(/^www\./, "")}${u.pathname.replace(/\/+$/, "")}`.toLowerCase();
  } catch {
    return v.trim().toLowerCase();
  }
}
export function normalizeIdentity(kind: "email" | "phone" | "link", v: string) {
  return kind === "email"
    ? normalizeEmail(v)
    : kind === "phone"
      ? normalizePhone(v)
      : normalizeLink(v);
}

export function blindIndex(kind: "email" | "phone" | "link", value: string): string {
  return createHmac("sha256", indexKey())
    .update(`${kind}:${normalizeIdentity(kind, value)}`)
    .digest("hex");
}

export const encField = (plain: string | null | undefined, aad: string): string | null =>
  plain == null || plain === "" ? null : encryptText(plain, aad);
export function decField(stored: string | null | undefined, aad: string): string | null {
  if (!stored) return null;
  return isEncrypted(stored) ? decryptText(stored, aad) : stored;
}

export const aadCandidate = (id: string, field: string) => `candidate:${id}:${field}`;
export const aadIdentity = (id: string) => `candidate_identity:${id}`;
export const aadNote = (id: string) => `note:${id}`;
