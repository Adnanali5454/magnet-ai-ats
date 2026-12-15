/**
 * Field encryption helpers: AES-256-GCM with a versioned envelope.
 *
 *   enc:v1:<keyId>:<iv base64url>:<tag base64url>:<ciphertext base64url>
 *
 * - Key: APP_ENCRYPTION_KEY, 32 random bytes as base64 (openssl rand -base64 32).
 * - Rotation: put the new key in APP_ENCRYPTION_KEY and the old ones, comma separated, in APP_ENCRYPTION_KEYS_PREVIOUS.
 *   New writes use the current key; reads find the key by its id. `reencrypt` moves a value to the current key.
 * - `aad` (optional) binds a value to its place (for example "connector_credentials:<id>:api_key") so a ciphertext copied to another
 *   row does not decrypt.
 * - Errors never contain keys or plaintext.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

const PREFIX = "enc:v1:";

export class EncryptionConfigError extends Error {}
export class DecryptionError extends Error {}

interface KeyRing {
  currentId: string;
  keys: Map<string, Buffer>;
}

function parseKey(raw: string, label: string): Buffer {
  const buf = Buffer.from(raw.trim(), "base64");
  if (buf.length !== 32) {
    throw new EncryptionConfigError(
      `${label} must be 32 random bytes encoded as base64 (openssl rand -base64 32)`,
    );
  }
  return buf;
}

export function keyId(key: Buffer): string {
  return createHash("sha256").update(key).digest("hex").slice(0, 8);
}

function loadKeyRing(): KeyRing {
  const current = process.env.APP_ENCRYPTION_KEY;
  if (!current) throw new EncryptionConfigError("APP_ENCRYPTION_KEY is not set (see .env.example)");
  const currentKey = parseKey(current, "APP_ENCRYPTION_KEY");
  const keys = new Map<string, Buffer>();
  const currentId = keyId(currentKey);
  keys.set(currentId, currentKey);
  for (const [i, raw] of (process.env.APP_ENCRYPTION_KEYS_PREVIOUS ?? "").split(",").entries()) {
    if (!raw.trim()) continue;
    const k = parseKey(raw, `APP_ENCRYPTION_KEYS_PREVIOUS entry ${i + 1}`);
    keys.set(keyId(k), k);
  }
  return { currentId, keys };
}

export function encryptionConfigured(): boolean {
  try {
    loadKeyRing();
    return true;
  } catch {
    return false;
  }
}

export function isEncrypted(value: unknown): value is string {
  return typeof value === "string" && value.startsWith(PREFIX);
}

const b64 = (b: Buffer) => b.toString("base64url");

export function encryptText(plain: string, aad?: string): string {
  const ring = loadKeyRing();
  const key = ring.keys.get(ring.currentId)!;
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  if (aad) cipher.setAAD(Buffer.from(aad, "utf8"));
  const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return `${PREFIX}${ring.currentId}:${b64(iv)}:${b64(cipher.getAuthTag())}:${b64(ct)}`;
}

export function decryptText(envelope: string, aad?: string): string {
  if (!isEncrypted(envelope)) throw new DecryptionError("Value is not an encrypted envelope");
  const parts = envelope.slice(PREFIX.length).split(":");
  if (parts.length !== 4) throw new DecryptionError("Malformed encrypted envelope");
  const [id, iv, tag, ct] = parts;
  const key = loadKeyRing().keys.get(id);
  if (!key) throw new DecryptionError(`No key available for key id ${id}`);
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
    if (aad) decipher.setAAD(Buffer.from(aad, "utf8"));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([
      decipher.update(Buffer.from(ct, "base64url")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    throw new DecryptionError(
      "Could not decrypt value (wrong key, wrong context or tampered data)",
    );
  }
}

/** Decrypt with the old key it was written with and encrypt again with the current key. */
export function reencrypt(envelope: string, aad?: string): string {
  return encryptText(decryptText(envelope, aad), aad);
}

/** Show a secret safely in logs and screens: never the value, only that it is set. */
export function redact(value: string | null | undefined): string {
  return value ? "[set]" : "[empty]";
}
