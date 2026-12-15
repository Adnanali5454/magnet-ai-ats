/**
 * Standard Webhooks signing (https://www.standardwebhooks.com): headers webhook-id, webhook-timestamp, webhook-signature = "v1,<base64 hmac>"
 * where hmac = HMAC-SHA256(secret bytes, `${id}.${timestamp}.${body}`). Secrets look like `whsec_<base64>`.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export function newSecret(): string {
  return `whsec_${randomBytes(24).toString("base64")}`;
}

const keyBytes = (secret: string) =>
  Buffer.from(
    secret.startsWith("whsec_") ? secret.slice(6) : secret,
    secret.startsWith("whsec_") ? "base64" : "utf8",
  );

export function signStandardWebhook(
  secret: string,
  id: string,
  timestampSec: number,
  body: string,
): Record<string, string> {
  const sig = createHmac("sha256", keyBytes(secret))
    .update(`${id}.${timestampSec}.${body}`)
    .digest("base64");
  return {
    "webhook-id": id,
    "webhook-timestamp": String(timestampSec),
    "webhook-signature": `v1,${sig}`,
  };
}

/** Receiver side (used by tests and docs): true when any listed signature matches and the timestamp is within the tolerance. */
export function verifyStandardWebhook(
  secret: string,
  headers: Record<string, string>,
  body: string,
  toleranceSec = 300,
  nowSec = Math.floor(Date.now() / 1000),
): boolean {
  const id = headers["webhook-id"],
    ts = Number(headers["webhook-timestamp"]),
    sigs = headers["webhook-signature"];
  if (!id || !ts || !sigs || Math.abs(nowSec - ts) > toleranceSec) return false;
  const expected = Buffer.from(
    signStandardWebhook(secret, id, ts, body)["webhook-signature"].slice(3),
    "base64",
  );
  return sigs.split(" ").some((s) => {
    const [v, b64] = s.split(",");
    if (v !== "v1" || !b64) return false;
    const got = Buffer.from(b64, "base64");
    return got.length === expected.length && timingSafeEqual(got, expected);
  });
}

export function hmacHex(secret: string, body: string): string {
  return createHmac("sha256", secret).update(body).digest("hex");
}
