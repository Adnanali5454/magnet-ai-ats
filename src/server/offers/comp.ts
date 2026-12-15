/** Pay inside an offer: validated, encrypted at rest (aad = offer id), and shown only to roles with the compensation privilege. */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { decryptText, encryptText } from "../security/crypto";
import { COMPONENT_KINDS, compProblem, type Compensation } from "@/lib/offers";

export const CompInput = z.object({
  currency: z.string().length(3).default("INR"),
  annual_ctc: z.number().positive().max(1_000_000_000),
  components: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(60),
        kind: z.enum(COMPONENT_KINDS).default("earning"),
        annual: z.number().min(0).max(1_000_000_000),
      }),
    )
    .min(1)
    .max(30),
  joining_bonus: z.number().min(0).max(1_000_000_000).optional(),
  notes: z.string().max(500).optional(),
});
export type CompInputT = z.input<typeof CompInput>;

export const aadComp = (offerId: string) => `offer:${offerId}:comp`;
export const aadLetter = (offerId: string) => `offer:${offerId}:letter`;
export const aadCounters = (offerId: string) => `offer:${offerId}:counters`;

export function checkComp(c: Compensation): string | null {
  return compProblem(c);
}

export const encryptComp = (offerId: string, c: Compensation) =>
  encryptText(JSON.stringify(c), aadComp(offerId));

export function decryptComp(offerId: string, enc: string | null): Compensation | null {
  if (!enc) return null;
  return JSON.parse(decryptText(enc, aadComp(offerId))) as Compensation;
}

export const encryptLetter = (offerId: string, text: string) =>
  encryptText(text, aadLetter(offerId));
export const decryptLetter = (offerId: string, enc: string | null): string | null =>
  enc ? decryptText(enc, aadLetter(offerId)) : null;

/**
 * Fingerprint of the letter text that goes to HRIS and into the audit trail. A plain SHA-256 of a letter that has a small set of
 * possible values (name, designation, a salary band) can be guessed offline; this is an HMAC with a key derived from APP_ENCRYPTION_KEY and
 * bound to the offer id. The prefix is the key version: a new key scheme gets "hm2:" and old values keep verifying.
 */
export const LETTER_HASH_VERSION = "hm1";
function letterKey(): Buffer {
  const base = process.env.APP_ENCRYPTION_KEY;
  if (!base) throw new Error("APP_ENCRYPTION_KEY is not set (see .env.example)");
  return createHmac("sha256", Buffer.from(base.trim(), "base64"))
    .update(`magnet:letter-hash:${LETTER_HASH_VERSION}`)
    .digest();
}
export const letterDigest = (offerId: string, text: string) =>
  `${LETTER_HASH_VERSION}:${createHmac("sha256", letterKey()).update(`${offerId}\n${text}`).digest("hex")}`;
/** True when `stored` is the digest of `text`. Hashes written before the HMAC (64 hex characters of plain SHA-256) still verify. */
export function letterHashMatches(offerId: string, text: string, stored: string | null): boolean {
  if (!stored) return false;
  const same = (a: string, b: string) => {
    const x = Buffer.from(a);
    const y = Buffer.from(b);
    return x.length === y.length && timingSafeEqual(x, y);
  };
  if (/^[0-9a-f]{64}$/.test(stored))
    return same(stored, createHash("sha256").update(text).digest("hex"));
  return same(stored, letterDigest(offerId, text));
}

export interface Counter {
  at: string;
  by: "candidate" | "staff";
  note: string;
}
export function readCounters(offerId: string, enc: string | null): Counter[] {
  if (!enc) return [];
  return JSON.parse(decryptText(enc, aadCounters(offerId))) as Counter[];
}
export const writeCounters = (offerId: string, list: Counter[]) =>
  encryptText(JSON.stringify(list), aadCounters(offerId));
