/**
 * Candidate sign-in foundation: magic link and 6 digit code, no password. One request creates one row holding the hash of the link
 * token and the hash of the code. A row is single use, expires after 15 minutes, locks after 5 wrong codes, and requests are rate
 * limited per email and per IP. Used by the careers site, the candidate portal and Magnet Forms in later phases.
 */
import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { and, count, desc, eq, gt, isNull, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { candidateLoginTokens } from "../db/schema";
import { appUrl } from "../env";
import { hmacHex } from "../security/signing";
import { sendLoginMessage } from "../messaging/login-message";

export const LOGIN_TTL_MS = 15 * 60 * 1000;
export const MAX_WRONG_CODES = 5;
export const LIMITS = { perEmailPerHour: 5, perIpPerHour: 20, cooldownMs: 30 * 1000 };

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;
export const normaliseEmail = (e: string) => e.trim().toLowerCase();
export const validEmail = (e: string) => EMAIL_RE.test(normaliseEmail(e)) && e.length <= 254;

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const codeHash = (email: string, code: string) => hmacHex("candidate-code-v1", `${email}:${code}`);

function safeEqualHex(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export type IssueResult =
  | { ok: true }
  | {
      ok: false;
      reason:
        "invalid_email" | "rate_limited_email" | "rate_limited_ip" | "cooldown" | "not_available";
      retryAfterSeconds?: number;
    };

export async function issueLogin(
  db: Db,
  rawEmail: string,
  opts: { ip?: string | null; now?: Date; next?: string } = {},
): Promise<IssueResult> {
  const email = normaliseEmail(rawEmail);
  if (!validEmail(email)) return { ok: false, reason: "invalid_email" };
  const now = opts.now ?? new Date();
  const hourAgo = new Date(now.getTime() - 60 * 60 * 1000);

  const [perEmail] = await db
    .select({ n: count() })
    .from(candidateLoginTokens)
    .where(and(eq(candidateLoginTokens.email, email), gt(candidateLoginTokens.createdAt, hourAgo)));
  if (perEmail.n >= LIMITS.perEmailPerHour)
    return { ok: false, reason: "rate_limited_email", retryAfterSeconds: 3600 };
  if (opts.ip) {
    const [perIp] = await db
      .select({ n: count() })
      .from(candidateLoginTokens)
      .where(
        and(eq(candidateLoginTokens.ip, opts.ip), gt(candidateLoginTokens.createdAt, hourAgo)),
      );
    if (perIp.n >= LIMITS.perIpPerHour)
      return { ok: false, reason: "rate_limited_ip", retryAfterSeconds: 3600 };
  }
  const [last] = await db
    .select({ at: candidateLoginTokens.createdAt })
    .from(candidateLoginTokens)
    .where(eq(candidateLoginTokens.email, email))
    .orderBy(desc(candidateLoginTokens.createdAt))
    .limit(1);
  if (last && now.getTime() - last.at.getTime() < LIMITS.cooldownMs)
    return {
      ok: false,
      reason: "cooldown",
      retryAfterSeconds: Math.ceil(
        (LIMITS.cooldownMs - (now.getTime() - last.at.getTime())) / 1000,
      ),
    };

  const token = randomBytes(32).toString("base64url");
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  // an older unused request for the same email stops working as soon as a new one is issued
  await db
    .update(candidateLoginTokens)
    .set({ consumedAt: now })
    .where(and(eq(candidateLoginTokens.email, email), isNull(candidateLoginTokens.consumedAt)));
  const [row] = await db
    .insert(candidateLoginTokens)
    .values({
      email,
      tokenHash: sha256(token),
      codeHash: codeHash(email, code),
      expiresAt: new Date(now.getTime() + LOGIN_TTL_MS),
      ip: opts.ip ?? null,
      createdAt: now,
    })
    .returning({ id: candidateLoginTokens.id });
  const link = new URL("/api/candidate/login-link", appUrl());
  link.searchParams.set("token", token);
  if (opts.next && opts.next.startsWith("/") && !opts.next.startsWith("//"))
    link.searchParams.set("next", opts.next);
  const sent = await sendLoginMessage({
    to: email,
    link: link.toString(),
    code,
    expiresInMinutes: LOGIN_TTL_MS / 60000,
  });
  if (!sent.sent) {
    // nothing went out: the request does not count against the person's limits and its link and code are dead
    await db.delete(candidateLoginTokens).where(eq(candidateLoginTokens.id, row.id));
    // an address on the opt-out list gets the same answer as any other (no one learns who opted out); every other reason is shown
    if (sent.reason === "opted_out") return { ok: true };
    return { ok: false, reason: "not_available" };
  }
  return { ok: true };
}

export type VerifyResult =
  { ok: true; email: string } | { ok: false; reason: "invalid" | "locked" };

/** Atomically use a row once. Returns the email or null when it was already used, expired or does not exist. */
async function consume(db: Db, where: ReturnType<typeof and>, now: Date): Promise<string | null> {
  const rows = await db
    .update(candidateLoginTokens)
    .set({ consumedAt: now })
    .where(
      and(where, isNull(candidateLoginTokens.consumedAt), gt(candidateLoginTokens.expiresAt, now)),
    )
    .returning({ email: candidateLoginTokens.email });
  return rows[0]?.email ?? null;
}

export async function verifyMagicLink(
  db: Db,
  token: string,
  now = new Date(),
): Promise<VerifyResult> {
  if (!token || token.length > 200) return { ok: false, reason: "invalid" };
  const email = await consume(db, eq(candidateLoginTokens.tokenHash, sha256(token)), now);
  return email ? { ok: true, email } : { ok: false, reason: "invalid" };
}

export async function verifyCode(
  db: Db,
  rawEmail: string,
  code: string,
  now = new Date(),
): Promise<VerifyResult> {
  const email = normaliseEmail(rawEmail);
  if (!validEmail(email) || !/^\d{6}$/.test(code)) return { ok: false, reason: "invalid" };
  const [row] = await db
    .select()
    .from(candidateLoginTokens)
    .where(
      and(
        eq(candidateLoginTokens.email, email),
        isNull(candidateLoginTokens.consumedAt),
        gt(candidateLoginTokens.expiresAt, now),
      ),
    )
    .orderBy(desc(candidateLoginTokens.createdAt))
    .limit(1);
  if (!row) return { ok: false, reason: "invalid" };
  if (row.attempts >= MAX_WRONG_CODES) return { ok: false, reason: "locked" };
  if (!safeEqualHex(row.codeHash, codeHash(email, code))) {
    // count the wrong guess in one statement so parallel guesses cannot beat the limit
    const [upd] = await db
      .update(candidateLoginTokens)
      .set({ attempts: sql`${candidateLoginTokens.attempts} + 1` })
      .where(eq(candidateLoginTokens.id, row.id))
      .returning({ attempts: candidateLoginTokens.attempts });
    return { ok: false, reason: upd && upd.attempts >= MAX_WRONG_CODES ? "locked" : "invalid" };
  }
  const used = await consume(db, eq(candidateLoginTokens.id, row.id), now);
  return used ? { ok: true, email: used } : { ok: false, reason: "invalid" };
}
