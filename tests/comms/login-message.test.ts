/* eslint-disable @typescript-eslint/no-explicit-any */
/** Candidate sign-in messages through the Communication hub's e-mail channel: delivered, limits kept, and never a pretend send. */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import { commsMessages, candidateLoginTokens, connectors } from "../../src/server/db/schema";
import { LIMITS, issueLogin, verifyCode } from "../../src/server/auth/candidate";
import { recordOptOut } from "../../src/server/comms/consent";
import { candidateLoginRequest } from "../../src/server/api/candidate-handlers";
import { sendCandidateMessage } from "../../src/server/messaging/candidate-message";
import { sentToConsole } from "../../src/server/messaging/login-message";
import { resetGuards } from "../../src/server/careers/guards";
import { makeActors, stub, useProviders } from "./_kit";

const t = setupTestDb("comms_login");
let n = 0;
const fresh = () => `signin${++n}-${Date.now()}@example.test`;
const env = (k: string, v: string | undefined) =>
  v === undefined ? delete process.env[k] : (process.env[k] = v);
const saved = { p: process.env.LOGIN_MESSAGE_PROVIDER, n: process.env.NODE_ENV };

beforeAll(async () => {
  const P: any = await makeActors(t);
  await useProviders(t, P.admin, { email: ["stub_a"] });
});
afterEach(() => {
  env("LOGIN_MESSAGE_PROVIDER", saved.p);
  env("NODE_ENV", saved.n);
  stub.reset();
  resetGuards();
});

describe("the e-mail login provider", () => {
  it("delivers the link and the code as plain text through the hub's e-mail channel, and the code works", async () => {
    env("LOGIN_MESSAGE_PROVIDER", "email");
    const e = fresh();
    expect(await issueLogin(t.db, e)).toEqual({ ok: true });
    expect(stub.calls).toHaveLength(1);
    const c = stub.calls[0];
    expect(c).toMatchObject({ provider: "stub_a", channel: "email", to: e });
    const code = /code is (\d{6})/.exec(c.body)![1];
    expect(c.body).toContain("/api/candidate/login-link?token=");
    expect(c.body).not.toMatch(/<[a-z]/i);
    // nothing was queued or stored in the clear
    const stored = await t.db.select().from(commsMessages);
    expect(JSON.stringify(stored)).not.toContain(code);
    expect(await verifyCode(t.db, e, code)).toEqual({ ok: true, email: e });
  });

  it("is the default in production and keeps every rate limit", async () => {
    env("LOGIN_MESSAGE_PROVIDER", undefined);
    env("NODE_ENV", "production");
    const e = fresh();
    const before = sentToConsole.length;
    expect((await issueLogin(t.db, e)).ok).toBe(true);
    expect(stub.calls).toHaveLength(1);
    expect(sentToConsole.length).toBe(before);
    // cooldown, then the hourly limit per address
    expect(await issueLogin(t.db, e)).toMatchObject({ ok: false, reason: "cooldown" });
    let now = Date.now();
    for (let i = 0; i < LIMITS.perEmailPerHour - 1; i++) {
      now += LIMITS.cooldownMs + 1;
      expect((await issueLogin(t.db, e, { now: new Date(now) })).ok).toBe(true);
    }
    now += LIMITS.cooldownMs + 1;
    expect(await issueLogin(t.db, e, { now: new Date(now) })).toMatchObject({
      ok: false,
      reason: "rate_limited_email",
    });
  });

  it("respects a full opt-out but not a marketing opt-out", async () => {
    env("LOGIN_MESSAGE_PROVIDER", "email");
    const stopped = fresh();
    await recordOptOut(t.db, {
      workspaceId: t.workspaceId,
      channel: "all",
      address: { channel: "email", value: stopped },
      source: "recruiter",
    } as any);
    expect(await issueLogin(t.db, stopped)).toEqual({ ok: true });
    expect(stub.calls).toHaveLength(0);
    const promos = fresh();
    await recordOptOut(t.db, {
      workspaceId: t.workspaceId,
      channel: "marketing",
      address: { channel: "email", value: promos },
      source: "recruiter",
    } as any);
    expect(await issueLogin(t.db, promos)).toEqual({ ok: true });
    expect(stub.calls).toHaveLength(1);
  });

  it("falls to the next e-mail provider when the first refuses", async () => {
    env("LOGIN_MESSAGE_PROVIDER", "email");
    const P: any = await makeActors(t);
    await useProviders(t, P.admin, { email: ["stub_a", "stub_b"] });
    stub.failFor.add("stub_a");
    expect((await issueLogin(t.db, fresh())).ok).toBe(true);
    expect(stub.calls.map((c) => c.provider)).toEqual(["stub_b"]);
    await useProviders(t, P.admin, { email: ["stub_a"] });
  });
});

describe("no e-mail channel: never a pretend send", () => {
  it("production without a provider fails clearly, leaves no usable code and answers 503", async () => {
    env("NODE_ENV", "production");
    env("LOGIN_MESSAGE_PROVIDER", undefined);
    await t.db.update(connectors).set({ enabled: false });
    const e = fresh();
    expect(await issueLogin(t.db, e)).toEqual({ ok: false, reason: "not_available" });
    const rows = await t.db
      .select()
      .from(candidateLoginTokens)
      .where(eq(candidateLoginTokens.email, e));
    expect(rows).toHaveLength(0);
    // the console provider is refused in production even when someone sets it
    env("LOGIN_MESSAGE_PROVIDER", "console");
    expect(await issueLogin(t.db, fresh())).toEqual({ ok: false, reason: "not_available" });
    const res = await candidateLoginRequest(
      new Request("http://localhost/api/candidate/login", {
        method: "POST",
        body: JSON.stringify({ email: fresh() }),
      }),
    );
    expect(res.status).toBe(503);
    expect(((await res.json()) as any).error).toMatch(/cannot send sign-in messages/);
    await t.db.update(connectors).set({ enabled: true });
  });

  it("sendCandidateMessage says why nothing went out", async () => {
    env("NODE_ENV", "production");
    env("LOGIN_MESSAGE_PROVIDER", undefined);
    process.env.CANDIDATE_MESSAGE_PROVIDER = "console";
    try {
      const r = await sendCandidateMessage({
        channel: "email",
        to: fresh(),
        body: "Hello",
        template: "x",
        workspaceId: t.workspaceId,
      });
      expect(r).toMatchObject({ sent: false, provider: "console", reason: "no_provider" });
    } finally {
      delete process.env.CANDIDATE_MESSAGE_PROVIDER;
    }
    // default in production: e-mail through the hub; WhatsApp is not carried here
    const mail = await sendCandidateMessage({
      channel: "email",
      to: fresh(),
      body: "Hello there",
      template: "x",
      workspaceId: t.workspaceId,
    });
    expect(mail).toMatchObject({ sent: true, provider: "email" });
    expect(stub.calls.at(-1)?.body).toBe("Hello there");
    const wa = await sendCandidateMessage({
      channel: "whatsapp",
      to: "+919800000001",
      body: "Hi",
      template: "x",
      workspaceId: t.workspaceId,
    });
    expect(wa).toMatchObject({ sent: false, reason: "channel_not_supported" });
  });
});
