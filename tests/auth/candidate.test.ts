import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { setupTestDb } from "../helpers/setup-test-db";
import {
  LIMITS,
  MAX_WRONG_CODES,
  issueLogin,
  verifyCode,
  verifyMagicLink,
} from "../../src/server/auth/candidate";
import { candidateLoginTokens } from "../../src/server/db/schema";
import { sentToConsole } from "../../src/server/messaging/login-message";
import {
  createCandidateToken,
  verifyCandidateToken,
} from "../../src/server/security/candidate-session";
import { createSessionToken, verifySessionToken } from "../../src/server/security/session";

const t = setupTestDb("auth");
let n = 0;
const fresh = () => `cand${++n}@example.test`;
const last = () => sentToConsole[sentToConsole.length - 1];
const token = () => new URL(last().link).searchParams.get("token")!;

describe("candidate login", () => {
  it("magic link works once", async () => {
    const e = fresh();
    expect((await issueLogin(t.db, e)).ok).toBe(true);
    expect(await verifyMagicLink(t.db, token())).toEqual({ ok: true, email: e });
    expect(await verifyMagicLink(t.db, token())).toEqual({ ok: false, reason: "invalid" });
  });
  it("code works once and only hashes are stored", async () => {
    const e = fresh();
    await issueLogin(t.db, e);
    const code = last().code;
    const [row] = await t.db
      .select()
      .from(candidateLoginTokens)
      .where(eq(candidateLoginTokens.email, e));
    expect(JSON.stringify(row)).not.toContain(code);
    expect(JSON.stringify(row)).not.toContain(token());
    expect((await verifyCode(t.db, e, code)).ok).toBe(true);
    expect((await verifyCode(t.db, e, code)).ok).toBe(false);
  });
  it("expires after 15 minutes", async () => {
    const e = fresh();
    await issueLogin(t.db, e);
    const later = new Date(Date.now() + 16 * 60 * 1000);
    expect((await verifyCode(t.db, e, last().code, later)).ok).toBe(false);
    expect((await verifyMagicLink(t.db, token(), later)).ok).toBe(false);
  });
  it("locks after wrong codes, even for the right one", async () => {
    const e = fresh();
    await issueLogin(t.db, e);
    const good = last().code;
    const bad = good === "000000" ? "111111" : "000000";
    let r;
    for (let i = 0; i < MAX_WRONG_CODES; i++) r = await verifyCode(t.db, e, bad);
    expect(r).toEqual({ ok: false, reason: "locked" });
    expect(await verifyCode(t.db, e, good)).toEqual({ ok: false, reason: "locked" });
  });
  it("a new request replaces the old one", async () => {
    const e = fresh();
    await issueLogin(t.db, e);
    const old = last();
    await issueLogin(t.db, e, { now: new Date(Date.now() + LIMITS.cooldownMs + 1000) });
    expect((await verifyCode(t.db, e, old.code)).ok).toBe(false);
  });
  it("rate limits per email (cooldown, hourly) and per IP", async () => {
    const e = fresh();
    const t0 = Date.now();
    expect((await issueLogin(t.db, e, { now: new Date(t0) })).ok).toBe(true);
    expect(await issueLogin(t.db, e, { now: new Date(t0 + 1000) })).toMatchObject({
      reason: "cooldown",
    });
    for (let i = 1; i < LIMITS.perEmailPerHour; i++)
      expect((await issueLogin(t.db, e, { now: new Date(t0 + i * 40_000) })).ok).toBe(true);
    expect(await issueLogin(t.db, e, { now: new Date(t0 + 300_000) })).toMatchObject({
      reason: "rate_limited_email",
    });
    for (let i = 0; i < LIMITS.perIpPerHour; i++)
      await issueLogin(t.db, fresh(), { ip: "203.0.113.9" });
    expect(await issueLogin(t.db, fresh(), { ip: "203.0.113.9" })).toMatchObject({
      reason: "rate_limited_ip",
    });
  });
  it("rejects bad emails", async () => {
    expect(await issueLogin(t.db, "nope")).toMatchObject({ reason: "invalid_email" });
  });
});

describe("session separation", () => {
  it("staff and candidate tokens do not verify as each other", () => {
    const c = createCandidateToken("x@example.test");
    const s = createSessionToken("00000000-0000-0000-0000-000000000000");
    expect(verifyCandidateToken(c)?.sub).toBe("x@example.test");
    expect(verifySessionToken(c)).toBeNull();
    expect(verifyCandidateToken(s)).toBeNull();
    expect(verifyCandidateToken(c, Date.now() + 8 * 86400_000)).toBeNull();
  });
});
