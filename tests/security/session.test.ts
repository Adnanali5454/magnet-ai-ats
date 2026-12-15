import { describe, expect, it } from "vitest";
import {
  createSessionToken,
  readCookie,
  verifySessionToken,
} from "../../src/server/security/session";
import { assertDevLoginSafe, devLoginEnabled } from "../../src/server/security/dev-login";
import { redactSecrets } from "../../src/server/services/audit";
import { uuidv7 } from "../../src/server/db/id";

describe("session cookie", () => {
  it("verifies a good token and rejects tampered or expired ones", () => {
    const t = createSessionToken("user-1");
    expect(verifySessionToken(t)?.uid).toBe("user-1");
    const [body, sig] = t.split(".");
    const forged = Buffer.from(JSON.stringify({ uid: "admin", exp: 9999999999 })).toString(
      "base64url",
    );
    expect(verifySessionToken(`${forged}.${sig}`)).toBeNull();
    expect(verifySessionToken(`${body}.x${sig}`)).toBeNull();
    expect(verifySessionToken(createSessionToken("u", Date.now() - 100_000_000, 10))).toBeNull();
    expect(verifySessionToken(undefined)).toBeNull();
    expect(verifySessionToken("garbage")).toBeNull();
  });

  it("reads a named cookie", () => {
    expect(readCookie("a=1; magnet_session=abc%3D; b=2", "magnet_session")).toBe("abc=");
    expect(readCookie(null, "x")).toBeUndefined();
  });
});

function setEnv(k: string, v: string | undefined) {
  if (v === undefined) delete process.env[k];
  else process.env[k] = v;
}

describe("dev login safety", () => {
  const withEnv = (env: Record<string, string | undefined>, fn: () => void) => {
    const saved = {
      NODE_ENV: process.env.NODE_ENV,
      MAGNET_DEV_LOGIN: process.env.MAGNET_DEV_LOGIN,
    };
    for (const [k, v] of Object.entries(env)) setEnv(k, v);
    try {
      fn();
    } finally {
      for (const [k, v] of Object.entries(saved)) setEnv(k, v);
    }
  };

  it("is enabled only outside production and only when switched on", () => {
    withEnv({ NODE_ENV: "development", MAGNET_DEV_LOGIN: "on" }, () =>
      expect(devLoginEnabled()).toBe(true),
    );
    withEnv({ NODE_ENV: "development", MAGNET_DEV_LOGIN: undefined }, () =>
      expect(devLoginEnabled()).toBe(false),
    );
    withEnv({ NODE_ENV: "development", MAGNET_DEV_LOGIN: "off" }, () =>
      expect(devLoginEnabled()).toBe(false),
    );
    withEnv({ NODE_ENV: "production", MAGNET_DEV_LOGIN: "on" }, () =>
      expect(devLoginEnabled()).toBe(false),
    );
  });

  it("refuses to start in production with the dev login switched on", () => {
    withEnv({ NODE_ENV: "production", MAGNET_DEV_LOGIN: "on" }, () =>
      expect(() => assertDevLoginSafe()).toThrow(/Refusing to start/),
    );
    withEnv({ NODE_ENV: "production", MAGNET_DEV_LOGIN: "true" }, () =>
      expect(() => assertDevLoginSafe()).toThrow(),
    );
    withEnv({ NODE_ENV: "production", MAGNET_DEV_LOGIN: undefined }, () =>
      expect(() => assertDevLoginSafe()).not.toThrow(),
    );
    withEnv({ NODE_ENV: "production", MAGNET_DEV_LOGIN: "off" }, () =>
      expect(() => assertDevLoginSafe()).not.toThrow(),
    );
    withEnv({ NODE_ENV: "development", MAGNET_DEV_LOGIN: "on" }, () =>
      expect(() => assertDevLoginSafe()).not.toThrow(),
    );
  });
});

describe("helpers", () => {
  it("uuidv7 is version 7, unique and time ordered", () => {
    const a = uuidv7(1_700_000_000_000);
    const b = uuidv7(1_700_000_001_000);
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(a < b).toBe(true);
    expect(uuidv7()).not.toBe(uuidv7());
  });

  it("redacts secret looking keys in audit data", () => {
    expect(
      redactSecrets({
        name: "x",
        api_key: "k",
        nested: { password: "p", ok: 1 },
        list: [{ token: "t" }],
      }),
    ).toEqual({
      name: "x",
      api_key: "[redacted]",
      nested: { password: "[redacted]", ok: 1 },
      list: [{ token: "[redacted]" }],
    });
  });
});
