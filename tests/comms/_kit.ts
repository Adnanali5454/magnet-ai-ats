/* eslint-disable @typescript-eslint/no-explicit-any */
/** Helpers for communication hub tests: people, candidates with consent, a stub provider, provider switches, a fetch stub, recorded fixtures. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { eq } from "drizzle-orm";
import type { TestDb } from "../helpers/setup-test-db";
import type { Actor } from "../../src/server/ats/ctx";
import { consents, commsSettings } from "../../src/server/db/schema";
import { registerConnector } from "../../src/server/connectors/registry";
import { saveSettings, setEnabled } from "../../src/server/connectors/instance";
import { ProviderError } from "../../src/server/comms/providers/types";
import { makeActors, newCandidate, openJob } from "../ats/_kit";

export { makeActors, newCandidate, openJob };
export const FIXTURES = join(__dirname, "..", "fixtures", "comms");
export const fixture = <T = any>(p: string): T =>
  JSON.parse(readFileSync(join(FIXTURES, p), "utf8"));

/** A provider that lives in memory. It remembers each client reference once, like a provider that honours references. */
export const stub = {
  calls: [] as { provider: string; channel: string; to: string; ref: string; body: string }[],
  unique: new Set<string>(),
  mode: "ok" as "ok" | "permanent" | "temporary",
  failFor: new Set<string>(),
  delayMs: 0,
  reset() {
    this.calls = [];
    this.unique = new Set();
    this.mode = "ok";
    this.failFor = new Set();
    this.delayMs = 0;
  },
};
let seq = 0;
function stubChannel(provider: string) {
  return async (_ctx: any, m: any) => {
    const ref = String(m.params?.clientRef ?? "");
    if (stub.delayMs) await new Promise((r) => setTimeout(r, stub.delayMs));
    if (stub.mode === "permanent" || stub.failFor.has(provider))
      throw new ProviderError("number is not on WhatsApp", true, "invalid_number");
    if (stub.mode === "temporary") throw new ProviderError("provider busy", false, "503");
    stub.calls.push({ provider, channel: m.channel, to: m.to[0], ref, body: m.body ?? "" });
    stub.unique.add(ref);
    return { providerMessageId: `${provider}-${ref || ++seq}` };
  };
}
for (const id of ["stub_a", "stub_b"]) {
  registerConnector({
    id,
    name: id,
    group: "Messaging",
    icon: "terminal",
    description: "test provider",
    availability: "live",
    endpointsVerified: true,
    auth: "internal",
    noCredentialsNeeded: true,
    configSchema: z.object({}),
    credentials: [],
    channels: { email: stubChannel(id), whatsapp: stubChannel(id), sms: stubChannel(id) },
    async test() {
      return { ok: true, message: "ok" };
    },
  });
}

export async function useProviders(
  t: TestDb,
  actor: Actor,
  order: Partial<Record<"email" | "whatsapp" | "sms", string[]>>,
  caps: Record<string, { perMinute: number; perDay: number }> = {},
) {
  for (const id of new Set(Object.values(order).flat()))
    await setEnabled(t.db, t.workspaceId, id, true, actor);
  await t.db.delete(commsSettings);
  await t.db.insert(commsSettings).values({
    workspaceId: t.workspaceId,
    failover: order,
    quietHours: { enabled: false, start: "21:00", end: "09:00", timezone: "Asia/Kolkata" },
    rateCaps: caps,
  });
}

export async function connect(
  t: TestDb,
  actor: Actor,
  type: string,
  config: Record<string, unknown>,
  credentials: Record<string, string>,
) {
  await saveSettings(t.db, t.workspaceId, type, actor, { config, credentials });
  // switching on runs the connection test, which calls the provider; the tests that use this stub fetch first
  await setEnabled(t.db, t.workspaceId, type, true, actor);
}

export async function giveConsent(t: TestDb, candidateId: string, ...purposes: string[]) {
  for (const purpose of purposes)
    await t.db.insert(consents).values({
      workspaceId: t.workspaceId,
      candidateId,
      purpose,
      channel: "manual",
      given: true,
      givenAt: new Date(),
      source: "test",
    });
}

let n = 0;
/** A candidate with an email, a phone and (by default) consent for WhatsApp and SMS. */
export async function person(
  t: TestDb,
  P: Record<string, Actor>,
  over: { consent?: string[]; name?: string; email?: string | null; phone?: string | null } = {},
) {
  n++;
  const c = await newCandidate(P.recruiter, {
    fullName: over.name ?? `Hub Person ${n}`,
    email: over.email === null ? undefined : (over.email ?? `hub${n}-${Date.now()}@example.test`),
    phone:
      over.phone === null ? undefined : (over.phone ?? `97${String(10000000 + n).slice(0, 8)}`),
  } as any);
  await giveConsent(t, c.id, ...(over.consent ?? ["whatsapp", "sms"]));
  return c;
}

/** Replace global fetch for one test; returns the recorded calls and a restore function. */
export function stubFetch(
  handler: (
    url: string,
    init: RequestInit,
  ) => { status?: number; body?: unknown } | Promise<{ status?: number; body?: unknown }>,
) {
  const real = globalThis.fetch;
  const calls: { url: string; init: RequestInit }[] = [];
  globalThis.fetch = (async (url: any, init: RequestInit = {}) => {
    calls.push({ url: String(url), init });
    const r = await handler(String(url), init);
    return new Response(typeof r.body === "string" ? r.body : JSON.stringify(r.body ?? {}), {
      status: r.status ?? 200,
      headers: { "content-type": "application/json" },
    });
  }) as any;
  return { calls, restore: () => (globalThis.fetch = real) };
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export async function settingsRow(t: TestDb) {
  const [r] = await t.db
    .select()
    .from(commsSettings)
    .where(eq(commsSettings.workspaceId, t.workspaceId));
  return r;
}
