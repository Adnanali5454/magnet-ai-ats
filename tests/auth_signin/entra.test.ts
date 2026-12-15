import { generateKeyPairSync, createSign } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { setupTestDb } from "../helpers/setup-test-db";
import { startFakeBridge, type FakeBridge } from "../../scripts/fake-hris-bridge";
import { microsoftCallback, microsoftStart } from "../../src/server/api/auth-handlers";
import { session } from "../../src/server/api/handlers";
import { clearJwksCache } from "../../src/server/auth/entra";
import { setAllowedDomains, setRoleMapping } from "../../src/server/auth/policy";
import { GRACE_MS, completeStaffSignIn } from "../../src/server/auth/signin";
import { clearBridgeCache } from "../../src/server/hris/bridge";
import { auditLog, staffAccess, users } from "../../src/server/db/schema";
import { orgCacheSummary, refreshOrgCache } from "../../src/server/hris/org-cache";

const t = setupTestDb("auth_signin");
const TENANT = "11111111-2222-3333-4444-555555555555";
const CLIENT = "cccccccc-dddd-eeee-ffff-000000000000";
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1", use: "sig", alg: "RS256" };

const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
function jwt(claims: Record<string, unknown>, key = privateKey, kid = "k1") {
  const head = b64({ alg: "RS256", kid, typ: "JWT" });
  const body = b64(claims);
  const sig = createSign("RSA-SHA256").update(`${head}.${body}`).sign(key).toString("base64url");
  return `${head}.${body}.${sig}`;
}

let fb: FakeBridge;
let idToken = "";
const realFetch = globalThis.fetch;
beforeAll(async () => {
  fb = await startFakeBridge({ port: 0 });
  process.env.MS_CLIENT_ID = CLIENT;
  process.env.MS_TENANT_ID = TENANT;
  process.env.MS_CLIENT_SECRET = "test-secret";
  process.env.APP_URL = "http://localhost:4101";
  process.env.HRIS_URL = fb.url;
  process.env.HRIS_BRIDGE_KEY = "fake-key";
  process.env.HRIS_BRIDGE_SECRET = "fake-secret";
  process.env.HRIS_BRIDGE_RETRY_DELAY_MS = "5";
  process.env.HRIS_BRIDGE_RETRIES = "0";
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const u = String(input instanceof Request ? input.url : input);
    if (u.endsWith("/discovery/v2.0/keys")) return Response.json({ keys: [jwk] });
    if (u.endsWith("/oauth2/v2.0/token")) return Response.json({ id_token: idToken });
    return realFetch(input as RequestInfo, init);
  });
  await setAllowedDomains(t.db, t.workspaceId, ["example.test"]);
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await fb.close();
});
beforeEach(() => {
  clearJwksCache();
  clearBridgeCache();
  fb.mode = "ok";
});

const req = (url: string, cookie?: string) =>
  new Request(url, { headers: cookie ? { cookie } : {} });

/** Runs start, then the callback with a token built from the saved nonce. */
async function signIn(
  claimsOver: Record<string, unknown> = {},
  opts: { state?: string; key?: typeof privateKey; skipStart?: boolean } = {},
) {
  const start = await microsoftStart(req("http://localhost:4101/api/auth/microsoft?next=/jobs"));
  const loc = new URL(start.headers.get("location")!);
  const cookie = start.headers.get("set-cookie")!.split(";")[0];
  const state = loc.searchParams.get("state")!;
  expect(loc.searchParams.get("code_challenge_method")).toBe("S256");
  const payload = JSON.parse(
    Buffer.from(cookie.split("=")[1].split(".")[0], "base64url").toString(),
  );
  const now = Math.floor(Date.now() / 1000);
  idToken = jwt(
    {
      iss: `https://login.microsoftonline.com/${TENANT}/v2.0`,
      tid: TENANT,
      aud: CLIENT,
      exp: now + 600,
      nbf: now - 10,
      nonce: payload.nonce,
      oid: "oid-rohan",
      name: "Rohan R",
      preferred_username: "rohan.recruiter@example.test",
      ...claimsOver,
    },
    opts.key,
  );
  const cb = await microsoftCallback(
    req(
      `http://localhost:4101/api/auth/callback/microsoft?code=abc&state=${opts.state ?? state}`,
      opts.skipStart ? undefined : cookie,
    ),
  );
  return cb;
}
const dest = (r: Response) => r.headers.get("location");
const lastDenied = async () => {
  const rows = await t.db.select().from(auditLog).where(eq(auditLog.action, "auth.denied"));
  return (rows[rows.length - 1].after as { reason: string }).reason;
};

describe("Microsoft callback", () => {
  it("valid sign in: session cookie, roles from the bridge, oid stored, audited", async () => {
    const r = await signIn();
    expect(dest(r)).toBe("/jobs");
    const cookies = r.headers.getSetCookie();
    const sess = cookies.find((c) => c.startsWith("magnet_session="))!;
    const me = await (
      await session(req("http://localhost:4101/api/session", sess.split(";")[0]))
    ).json();
    expect(me.user).toMatchObject({ email: "rohan.recruiter@example.test", roles: ["recruiter"] });
    const [u] = await t.db
      .select()
      .from(users)
      .where(eq(users.email, "rohan.recruiter@example.test"));
    expect(u.entraObjectId).toBe("oid-rohan");
    const acts = (await t.db.select().from(auditLog)).map((a) => a.action);
    expect(acts).toContain("auth.sign_in");
    expect(acts).toContain("auth.roles_changed");
  });
  it.each([
    ["wrong tenant", { tid: "99999999-2222-3333-4444-555555555555" }, "token_wrong_tenant"],
    ["wrong issuer", { iss: "https://evil.example.com/v2.0" }, "token_wrong_issuer"],
    ["wrong audience", { aud: "someone-else" }, "token_wrong_audience"],
    ["expired", { exp: Math.floor(Date.now() / 1000) - 3600 }, "token_expired"],
    ["bad nonce", { nonce: "nope" }, "token_bad_nonce"],
    [
      "unverified email",
      { email: "rohan.recruiter@example.test", email_verified: false },
      "no_usable_email",
    ],
  ])("refuses %s", async (_n, over, reason) => {
    const r = await signIn(over);
    expect(dest(r)).toMatch(/^\/auth\?error=/);
    expect(r.headers.getSetCookie().some((c) => c.startsWith("magnet_session="))).toBe(false);
    expect(await lastDenied()).toBe(reason);
  });
  it("refuses a token signed by another key", async () => {
    const r = await signIn({}, { key: other.privateKey });
    expect(dest(r)).toMatch(/^\/auth\?error=/);
    expect(await lastDenied()).toBe("token_bad_signature");
  });
  it("refuses a bad state and a missing cookie", async () => {
    expect(dest(await signIn({}, { state: "forged" }))).toMatch(/error=microsoft_failed/);
    expect(await lastDenied()).toBe("bad_state");
    expect(dest(await signIn({}, { skipStart: true }))).toMatch(/error=expired/);
  });
  it("domain not allowed and unknown people get the same page", async () => {
    const a = await signIn({ preferred_username: "x@elsewhere.test" });
    expect(dest(a)).toBe("/no-access");
    expect(await lastDenied()).toBe("domain_not_allowed");
    const b = await signIn({ preferred_username: "ghost@example.test", oid: "oid-ghost" });
    expect(dest(b)).toBe("/no-access");
  });
  it("plain employee has no mapped role", async () => {
    expect(
      dest(await signIn({ preferred_username: "eve.employee@example.test", oid: "oid-eve" })),
    ).toBe("/no-access");
    expect(await lastDenied()).toBe("no_mapped_role");
  });
  it("same email, different Entra account is refused", async () => {
    expect(dest(await signIn({ oid: "oid-someone-else" }))).toBe("/no-access");
    expect(await lastDenied()).toBe("entra_account_mismatch");
  });
});

describe("fail closed and grace", () => {
  const input = { email: "rohan.recruiter@example.test", entraObjectId: "oid-rohan" };
  it("bridge down: allowed inside 24 hours of the last refresh (logged), refused after", async () => {
    fb.mode = "down";
    const [u] = await t.db.select().from(users).where(eq(users.email, input.email));
    const [acc] = await t.db.select().from(staffAccess).where(eq(staffAccess.userId, u.id));
    const ok = await completeStaffSignIn(t.db, {
      ...input,
      now: new Date(acc.rolesRefreshedAt!.getTime() + GRACE_MS - 60_000),
    });
    expect(ok).toMatchObject({ ok: true, grace: true, roles: ["recruiter"] });
    expect((await t.db.select().from(auditLog)).some((a) => a.action === "auth.bridge_grace")).toBe(
      true,
    );
    clearBridgeCache();
    const late = await completeStaffSignIn(t.db, {
      ...input,
      now: new Date(acc.rolesRefreshedAt!.getTime() + GRACE_MS + 60_000),
    });
    expect(late).toEqual({ ok: false, reason: "unavailable" });
  });
  it("bridge down for someone never seen: refused", async () => {
    fb.mode = "down";
    expect(await completeStaffSignIn(t.db, { email: "hari.hr@example.test" })).toEqual({
      ok: false,
      reason: "unavailable",
    });
  });
  it("editable mapping changes roles and is audited", async () => {
    await setRoleMapping(t.db, t.workspaceId, { recruiter: ["recruiter", "viewer"] });
    const r = await completeStaffSignIn(t.db, input);
    expect(r).toMatchObject({ ok: true, roles: ["recruiter", "viewer"] });
  });
});

describe("org cache", () => {
  it("copies the org from the bridge", async () => {
    const counts = await refreshOrgCache(t.db, t.workspaceId);
    expect(counts.departments).toBe(3);
    expect((await orgCacheSummary(t.db, t.workspaceId)).length).toBe(6);
  });
});
