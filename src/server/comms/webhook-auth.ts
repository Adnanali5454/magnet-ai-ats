/** Who may call a provider webhook: a per workspace and provider token in the address (the capability) plus an optional HMAC of the body. */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { appUrl, isProduction } from "../env";

function key(): Buffer {
  const base = process.env.APP_ENCRYPTION_KEY;
  if (!base) throw new Error("APP_ENCRYPTION_KEY is not set (see .env.example)");
  return Buffer.from(base.trim(), "base64");
}

/** Deterministic, so nothing extra is stored; change `COMMS_WEBHOOK_EPOCH` to rotate every address at once. */
export function webhookToken(workspaceId: string, provider: string): string {
  const epoch = process.env.COMMS_WEBHOOK_EPOCH ?? "1";
  return createHmac("sha256", key())
    .update(`magnet:comms-webhook:${epoch}:${workspaceId}:${provider}`)
    .digest("base64url")
    .slice(0, 32);
}
const safeEq = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};
export const tokenMatches = (workspaceId: string, provider: string, token: string) =>
  safeEq(webhookToken(workspaceId, provider), token);

export const webhookUrl = (workspaceId: string, provider: string) =>
  `${appUrl()}/hooks/comms/${workspaceId}/${provider}/${webhookToken(workspaceId, provider)}`;

const SIG_HEADERS = [
  "x-signature",
  "x-hub-signature-256",
  "x-gupshup-signature",
  "x-magnet-signature",
];
const TS_HEADERS = [
  "x-magnet-timestamp",
  "x-timestamp",
  "x-signature-timestamp",
  "x-gupshup-timestamp",
];
/** A signed request older (or newer) than this is refused: a captured request cannot be replayed later. Events are also stored once by id. */
export const HOOK_TOLERANCE_SECONDS = 300;
const hmac = (secret: string, data: string) =>
  createHmac("sha256", secret).update(data).digest("hex");

/**
 * Checks the signature of a webhook body: a hex HMAC-SHA256 (an optional "sha256=" prefix is allowed).
 *  - No secret: refused in production and whenever `required` is set (the connector is switched on), so an unsigned hook is never accepted by
 *    accident. Only a development setup with nothing switched on lets it through.
 *  - A timestamp header (x-magnet-timestamp, x-timestamp, ...) must be within five minutes of now, and then the signature covers
 *    "<timestamp>.<body>" so the timestamp cannot be swapped. `timestamped` makes the header mandatory (the inbound email hook).
 *  - Without a timestamp header the signature covers the body alone (providers that send no timestamp); replays of those are harmless
 *    because every event is stored once by its id.
 */
export function signatureOk(
  rawBody: string,
  headers: Headers,
  secret: string | undefined,
  opts: { required?: boolean; timestamped?: boolean; nowMs?: number } = {},
): boolean {
  if (!secret) return !(isProduction() || opts.required);
  const got = SIG_HEADERS.map((h) => headers.get(h)).find(Boolean);
  if (!got) return false;
  const tsRaw = TS_HEADERS.map((h) => headers.get(h)).find(Boolean) ?? null;
  const sig = got.replace(/^sha256=/i, "").toLowerCase();
  if (tsRaw === null) {
    if (opts.timestamped) return false;
    return safeEq(sig, hmac(secret, rawBody));
  }
  const n = Number(tsRaw);
  if (!Number.isFinite(n) || n <= 0) return false;
  const ms = n > 1e12 ? n : n * 1000; // seconds or milliseconds
  if (Math.abs((opts.nowMs ?? Date.now()) - ms) > HOOK_TOLERANCE_SECONDS * 1000) return false;
  return safeEq(sig, hmac(secret, `${tsRaw}.${rawBody}`));
}
export const signBody = (rawBody: string, secret: string, timestamp?: string | number) =>
  hmac(secret, timestamp === undefined ? rawBody : `${timestamp}.${rawBody}`);

/**
 * Providers that cannot sign their callbacks (Gupshup and MSG91) may use a secret in the callback address instead: `?wt=<secret>`. The secret is
 * made here, shown once, and only its SHA-256 is stored (a connector credential), so a database read cannot recover it. Rotating replaces it at
 * once. It is compared in constant time. A connector with a signing secret keeps requiring the signature: the address secret never weakens that.
 */
export const URL_TOKEN_PROVIDERS = ["gupshup", "msg91"] as const;
export const URL_TOKEN_PARAM = "wt";
/** The header name the hook handler sets from the query string (any value the caller sent under this name is dropped first). */
export const URL_TOKEN_HEADER = "x-magnet-url-token";
export const newUrlToken = () => randomBytes(32).toString("base64url");
export const hashUrlToken = (t: string) => createHash("sha256").update(t).digest("hex");
export function urlTokenOk(presented: string | null | undefined, storedHash: string | undefined) {
  if (!presented || !storedHash) return false;
  return safeEq(hashUrlToken(presented), storedHash);
}
