/**
 * Small signed payloads (HMAC-SHA256) with a key derived per purpose from SESSION_SECRET. Different labels give different keys, so a
 * token made for one purpose (the staff session, the candidate session, the sign-in state cookie) never verifies as another.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

function derivedKey(label: string): Buffer {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32)
    throw new Error("SESSION_SECRET must be set to at least 32 characters (see .env.example)");
  return createHmac("sha256", s).update(`magnet:${label}`).digest();
}

const mac = (label: string, data: string) =>
  createHmac("sha256", derivedKey(label)).update(data).digest("base64url");

export function signPayload(label: string, payload: object): string {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${body}.${mac(label, body)}`;
}

/** Returns the payload when the signature is valid and `exp` (seconds since epoch) has not passed, otherwise null. */
export function verifyPayload<T extends { exp: number }>(
  label: string,
  token: string | undefined | null,
  now = Date.now(),
): T | null {
  if (!token) return null;
  const [body, sig] = token.split(".");
  if (!body || !sig) return null;
  const expected = Buffer.from(mac(label, body));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as T;
    if (typeof p.exp !== "number" || p.exp * 1000 < now) return null;
    return p;
  } catch {
    return null;
  }
}

export function hmacHex(label: string, data: string): string {
  return createHmac("sha256", derivedKey(label)).update(data).digest("hex");
}
