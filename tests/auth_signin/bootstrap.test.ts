import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { setupTestDb } from "../helpers/setup-test-db";
import { setAllowedDomains } from "../../src/server/auth/policy";
import { completeStaffSignIn } from "../../src/server/auth/signin";
import { clearBridgeCache } from "../../src/server/hris/bridge";
import { rolesOfUser } from "../../src/server/services/bootstrap";
import { auditLog, users } from "../../src/server/db/schema";

const t = setupTestDb("auth_bootstrap");

beforeAll(async () => {
  for (const k of ["HRIS_URL", "HRIS_BRIDGE_KEY", "HRIS_BRIDGE_SECRET"])
    delete process.env[k];
  await setAllowedDomains(t.db, t.workspaceId, ["example.test"]);
});
afterEach(() => {
  delete process.env.MAGNET_BOOTSTRAP_ADMINS;
  clearBridgeCache();
});

describe("first admin before the HRIS bridge exists", () => {
  it("is refused when the allowlist is empty", async () => {
    const r = await completeStaffSignIn(t.db, { email: "first.admin@example.test" });
    expect(r.ok).toBe(false);
  });

  it("an allowlisted address becomes Magnet Admin, audited; others stay out", async () => {
    process.env.MAGNET_BOOTSTRAP_ADMINS = " First.Admin@example.test , other@example.test ";
    const r = await completeStaffSignIn(t.db, {
      email: "First.Admin@example.test",
      name: "First Admin",
    });
    expect(r).toMatchObject({ ok: true, roles: ["magnet_admin"] });
    const [u] = await t.db.select().from(users).where(eq(users.email, "first.admin@example.test"));
    expect(await rolesOfUser(t.db, t.workspaceId, u.id)).toEqual(["magnet_admin"]);
    const audit = await t.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "auth.bootstrap_admin"));
    expect(audit.length).toBe(1);
    const stranger = await completeStaffSignIn(t.db, { email: "stranger@example.test" });
    expect(stranger.ok).toBe(false);
  });

  it("the allowlist still needs the allowed domain", async () => {
    process.env.MAGNET_BOOTSTRAP_ADMINS = "evil@other.test";
    const r = await completeStaffSignIn(t.db, { email: "evil@other.test" });
    expect(r.ok).toBe(false);
  });

  it("is closed once the bridge is configured (roles come from HRIS only)", async () => {
    process.env.MAGNET_BOOTSTRAP_ADMINS = "late@example.test";
    process.env.HRIS_URL = "http://127.0.0.1:9";
    process.env.HRIS_BRIDGE_KEY = "k";
    process.env.HRIS_BRIDGE_SECRET = "s";
    process.env.HRIS_BRIDGE_RETRIES = "0";
    clearBridgeCache();
    const r = await completeStaffSignIn(t.db, { email: "late@example.test" });
    expect(r.ok).toBe(false);
    for (const k of [
      "HRIS_URL",
      "HRIS_BRIDGE_KEY",
      "HRIS_BRIDGE_SECRET",
      "HRIS_BRIDGE_RETRIES",
    ])
      delete process.env[k];
  });
});
