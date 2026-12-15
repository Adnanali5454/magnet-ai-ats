import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { startFakeBridge, type FakeBridge } from "../../scripts/fake-hris-bridge";
import {
  BridgeError,
  bridge,
  clearBridgeCache,
  safeBridgeOrigin,
} from "../../src/server/hris/bridge";
import { mapRoles, DEFAULT_ROLE_MAPPING } from "../../src/server/auth/policy";

let fb: FakeBridge;
beforeAll(async () => {
  fb = await startFakeBridge({ port: 0 });
});
afterAll(() => fb.close());
beforeEach(() => {
  process.env.HRIS_URL = fb.url;
  process.env.HRIS_BRIDGE_KEY = "fake-key";
  process.env.HRIS_BRIDGE_SECRET = "fake-secret";
  process.env.HRIS_BRIDGE_RETRY_DELAY_MS = "5";
  process.env.HRIS_BRIDGE_TIMEOUT_MS = "300";
  fb.mode = "ok";
  fb.failFirst = 0;
  fb.calls.length = 0;
  clearBridgeCache();
});

const code = async (p: Promise<unknown>) =>
  await p.then(
    () => null,
    (e: BridgeError) => e.code,
  );

describe("bridge client", () => {
  it("reads all four routes", async () => {
    expect((await bridge.access("Rohan.Recruiter@example.test")).roles).toEqual([
      "recruiter",
      "employee",
    ]);
    expect((await bridge.org()).departments.length).toBe(3);
    expect((await bridge.policies("conduct")).policies[0].id).toBe("code-of-conduct");
    expect((await bridge.health()).service_user).toBe("Magnet Service");
  });
  it("unknown people get found:false", async () => {
    expect((await bridge.access("nobody@example.test")).found).toBe(false);
  });
  it("caches for 5 minutes", async () => {
    await bridge.access("asha.admin@example.test");
    await bridge.access("asha.admin@example.test");
    expect(fb.calls.filter((c) => c.path === "access").length).toBe(1);
  });
  it("401 and 403 are not retried", async () => {
    process.env.HRIS_BRIDGE_SECRET = "wrong";
    expect(await code(bridge.org())).toBe("unauthorized");
    process.env.HRIS_BRIDGE_SECRET = "fake-secret";
    fb.mode = "forbidden";
    expect(await code(bridge.org())).toBe("forbidden");
  });
  it("retries 5xx then succeeds, and gives up when down", async () => {
    fb.failFirst = 2;
    expect((await bridge.org()).companies.length).toBe(1);
    fb.mode = "down";
    clearBridgeCache();
    expect(await code(bridge.org())).toBe("unavailable");
  });
  it("times out", async () => {
    fb.mode = "slow";
    fb.slowMs = 900;
    process.env.HRIS_BRIDGE_RETRIES = "0";
    expect(await code(bridge.org())).toBe("timeout");
    delete process.env.HRIS_BRIDGE_RETRIES;
  });
  it("not configured", async () => {
    delete process.env.HRIS_URL;
    expect(await code(bridge.org())).toBe("not_configured");
  });
  it("SSRF rules", () => {
    expect(safeBridgeOrigin("https://hr.example.com/x")).toBe("https://hr.example.com");
    expect(safeBridgeOrigin("http://localhost:4199")).toBe("http://localhost:4199");
    for (const bad of [
      "http://hr.example.com",
      "https://u:p@hr.example.com",
      "https://169.254.169.254",
      "https://10.0.0.5",
      "ftp://x.com",
      "nope",
    ])
      expect(() => safeBridgeOrigin(bad)).toThrow(BridgeError);
  });
});

describe("role mapping", () => {
  it("maps with the default table", () => {
    expect(mapRoles(["system_manager", "employee"], DEFAULT_ROLE_MAPPING)).toEqual([
      "magnet_admin",
    ]);
    expect(mapRoles(["recruiter", "hiring_manager"], DEFAULT_ROLE_MAPPING)).toEqual([
      "recruiter",
      "hiring_manager",
    ]);
    expect(mapRoles(["employee", "unknown"], DEFAULT_ROLE_MAPPING)).toEqual([]);
  });
});
