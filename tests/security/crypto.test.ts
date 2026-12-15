import { afterEach, describe, expect, it } from "vitest";
import {
  DecryptionError,
  EncryptionConfigError,
  decryptText,
  encryptText,
  encryptionConfigured,
  isEncrypted,
  keyId,
  reencrypt,
  redact,
} from "../../src/server/security/crypto";

const KEY_A = Buffer.alloc(32, 7).toString("base64");
const KEY_B = Buffer.alloc(32, 9).toString("base64");

afterEach(() => {
  process.env.APP_ENCRYPTION_KEY = KEY_A;
  delete process.env.APP_ENCRYPTION_KEYS_PREVIOUS;
});

describe("field encryption", () => {
  it("round trips text, including unicode, with a versioned envelope", () => {
    const env = encryptText("Candidate note: café ✓");
    expect(env.startsWith("enc:v1:")).toBe(true);
    expect(isEncrypted(env)).toBe(true);
    expect(env).not.toContain("caf");
    expect(decryptText(env)).toBe("Candidate note: café ✓");
  });

  it("uses a fresh nonce every time", () => {
    expect(encryptText("same")).not.toBe(encryptText("same"));
  });

  it("binds a value to its context with aad", () => {
    const env = encryptText("secret", "settings:ws1:smtp");
    expect(decryptText(env, "settings:ws1:smtp")).toBe("secret");
    expect(() => decryptText(env, "settings:ws1:other")).toThrow(DecryptionError);
    expect(() => decryptText(env)).toThrow(DecryptionError);
  });

  it("detects tampering", () => {
    const parts = encryptText("hello").split(":");
    parts[5] = Buffer.from("tampered").toString("base64url");
    expect(() => decryptText(parts.join(":"))).toThrow(DecryptionError);
  });

  it("rotates keys: old key still decrypts, reencrypt moves to the new key", () => {
    const old = encryptText("rotate me");
    process.env.APP_ENCRYPTION_KEYS_PREVIOUS = KEY_A;
    process.env.APP_ENCRYPTION_KEY = KEY_B;
    expect(decryptText(old)).toBe("rotate me");
    const moved = reencrypt(old);
    expect(moved.split(":")[2]).toBe(keyId(Buffer.from(KEY_B, "base64")));
    delete process.env.APP_ENCRYPTION_KEYS_PREVIOUS;
    expect(decryptText(moved)).toBe("rotate me");
    expect(() => decryptText(old)).toThrow(DecryptionError);
  });

  it("refuses a missing or short key and never leaks key or plaintext in errors", () => {
    delete process.env.APP_ENCRYPTION_KEY;
    expect(encryptionConfigured()).toBe(false);
    expect(() => encryptText("x")).toThrow(EncryptionConfigError);
    process.env.APP_ENCRYPTION_KEY = Buffer.alloc(16, 1).toString("base64");
    expect(() => encryptText("x")).toThrow(/32 random bytes/);
    process.env.APP_ENCRYPTION_KEY = KEY_A;
    const env = encryptText("top secret value");
    try {
      decryptText(env, "wrong");
    } catch (e) {
      expect(String((e as Error).message)).not.toContain("top secret value");
      expect(String((e as Error).message)).not.toContain(KEY_A);
    }
  });

  it("redact never shows the value", () => {
    expect(redact("abc")).toBe("[set]");
    expect(redact("")).toBe("[empty]");
    expect(redact(null)).toBe("[empty]");
  });
});
