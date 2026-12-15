/* eslint-disable @typescript-eslint/no-explicit-any */
/** Test kit for the capture channels: fetch router (no real provider is ever called), connector setup, signed Meta webhooks, a ready workspace. */
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { vi } from "vitest";
import type { TestDb } from "../helpers/setup-test-db";
import { makeActors, openJob } from "../ats/_kit";
import { setupIntake } from "../helpers/intake-kit";
import { saveSettings, setEnabled } from "../../src/server/connectors/instance";
import "../../src/server/connectors/definitions";
import { setConfig } from "../../src/server/capture/settings";
import { resetGuards } from "../../src/server/careers/guards";
import type { Actor } from "../../src/server/ats/ctx";
import { eq } from "drizzle-orm";
import { captureDrafts } from "../../src/server/db/schema";
import { createDraft } from "../../src/server/capture/drafts";

export const fx = (name: string): any =>
  JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));

export interface Route {
  test: RegExp;
  method?: string;
  respond(
    url: URL,
    init: RequestInit | undefined,
    m: RegExpMatchArray,
  ): Response | object | Promise<Response | object>;
}
export interface FetchLog {
  calls: { url: string; method: string; headers: Record<string, string>; body?: string }[];
}
const toRes = (r: Response | object) =>
  r instanceof Response
    ? r
    : new Response(JSON.stringify(r), {
        status: 200,
        headers: { "content-type": "application/json" },
      });

/** Replace global fetch with a router. Unknown URLs answer 404 so a forgotten stub fails loudly, never reaching a real host. */
export function installFetch(routes: Route[]): FetchLog {
  const log: FetchLog = { calls: [] };
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    );
    const method = (init?.method ?? "GET").toUpperCase();
    log.calls.push({
      url: url.href,
      method,
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: typeof init?.body === "string" ? init.body : undefined,
    });
    for (const r of routes) {
      const m = url.href.match(r.test);
      if (m && (!r.method || r.method === method)) return toRes(await r.respond(url, init, m));
    }
    return new Response(JSON.stringify({ error: "no stub" }), { status: 404 });
  });
  return log;
}

export const SECRET = "app-secret-for-tests-0123456789";
export const VERIFY = "verify-token-for-tests";
export const sign = (raw: string, secret = SECRET) =>
  `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`;

const sys = { userId: null as string | null, label: "test" };

/** Save settings, then switch the connector on with a stubbed healthy provider. */
export async function enableConnector(
  t: TestDb,
  type: string,
  input: { config?: Record<string, unknown>; credentials?: Record<string, string> },
) {
  const prev = (globalThis as any).fetch;
  vi.stubGlobal(
    "fetch",
    async () =>
      new Response(
        JSON.stringify({
          id: "1",
          name: "Test",
          value: [{ displayName: "x" }],
          access_token: "tok",
          email: "x@example.test",
        }),
        { status: 200 },
      ),
  );
  try {
    await saveSettings(t.db, t.workspaceId, type, sys, input);
    await setEnabled(t.db, t.workspaceId, type, true, sys);
  } finally {
    vi.stubGlobal("fetch", prev);
  }
}

export const META_CREDS = {
  access_token: "EAAtesttoken000000000000000000",
  app_secret: SECRET,
  verify_token: VERIFY,
};

export interface Ready {
  P: Record<string, Actor>;
  job: { id: string; code: string };
  formId: string;
}
let counter = 0;
/** Actors, an open job, intake with temp storage, inline capture processing, Meta connected with one mapped form. */
export async function ready(t: TestDb, opts: { meta?: boolean } = {}): Promise<Ready> {
  process.env.MAGNET_CAPTURE_INLINE = "on";
  process.env.MAGNET_SCREENING_INLINE = "off";
  setupIntake();
  resetGuards();
  const P = (await makeActors(t)) as Record<string, Actor>;
  const job = (await openJob(P.admin, { title: `Capture Role ${++counter}` })) as any;
  const formId = "7000000000001";
  if (opts.meta !== false) {
    await enableConnector(t, "meta", {
      config: { pageId: "1000000000001", appId: "1" },
      credentials: META_CREDS,
    });
    await setConfig(t.db, t.workspaceId, "meta", {
      defaultJobId: job.id,
      forms: { [formId]: { name: "Backend form", jobId: job.id, mapping: {} } },
    });
  }
  return { P, job: { id: job.id, code: job.code }, formId };
}

/** A plain text resume. The phone number comes from the e-mail address so two invented people never share one. */
export const phoneOf = (email: string) => {
  let h = 0;
  for (const c of email) h = (h * 31 + c.charCodeAt(0)) % 90_000_000;
  return `+91 9${String(10_000_000 + h).padStart(8, "0")}`;
};
export const RESUME = (name: string, email: string, extra = "") =>
  Buffer.from(
    `${name}\n${email}\n${phoneOf(email)}\nBengaluru\n\nSenior Backend Engineer at Acme Events (2019 to present)\nBuilt TypeScript and Node services, Postgres and SQL.\n${extra}\n`,
  );

export const iso = (d: Date) => d.toISOString();

/** The consent prompt was sent to this WhatsApp number (digits, with or without +): its CV now counts as an answer to it. */
export async function promptSent(t: TestDb, phone: string) {
  const id = await createDraft(t.db, {
    workspaceId: t.workspaceId,
    channel: "whatsapp",
    to: phone.startsWith("+") ? phone : `+${phone}`,
    template: "whatsapp_cv_prompt",
  });
  if (!id) throw new Error("number is suppressed");
  await t.db
    .update(captureDrafts)
    .set({ status: "sent", decidedAt: new Date() })
    .where(eq(captureDrafts.id, id));
  return id;
}
