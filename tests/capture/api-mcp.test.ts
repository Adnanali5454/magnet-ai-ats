/* eslint-disable @typescript-eslint/no-explicit-any */
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { setupTestDb } from "../helpers/setup-test-db";
import { auditLog, captureDrafts, captureEvents } from "../../src/server/db/schema";
import { handleApiV1 } from "../../src/server/rest/router";
import { handleMcpRequest } from "../../src/server/mcp/http";
import { createApiKey } from "../../src/server/rest/keys";
import { resetRateLimits } from "../../src/server/rest/limits";
import { buildOpenApi } from "../../src/server/rest/openapi";
import { createDraft } from "../../src/server/capture/drafts";
import { recordEvent } from "../../src/server/capture/ledger";
import { overrideHandler, processEvent } from "../../src/server/capture/process";
import { PermanentError } from "../../src/server/capture/common";
import { EVENT_CATALOGUE } from "../../src/server/webhooks/events";
import { fx, installFetch, ready, type Ready } from "./_kit";
import type { Actor } from "../../src/server/ats/ctx";

const t = setupTestDb("capture");
let R: Ready;
const keys: Record<string, string> = {};
let rpc = 0;

beforeAll(async () => {
  R = await ready(t);
  process.env.MAGNET_CAPTURE_INLINE = "off";
  for (const k of ["admin", "recruiter", "coordinator", "interviewer", "agency", "viewer"] as const)
    keys[k] = (
      await createApiKey(
        t.db,
        t.workspaceId,
        { userId: (R.P[k] as Actor).userId!, label: k },
        { name: k, scopes: ["read", "write"], rateLimitPerMin: 100000 },
      )
    ).plaintext;
});
afterEach(() => {
  overrideHandler("paste", null);
  vi.unstubAllGlobals();
});

const v1 = async (key: string, method: string, path: string, body?: unknown) => {
  resetRateLimits();
  const res = await handleApiV1(
    new Request(`http://localhost:4100/api/v1${path}`, {
      method,
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  return { status: res.status, body: (await res.json()) as any };
};
const mcp = async (key: string, name: string, args: unknown = {}) => {
  resetRateLimits();
  const res = await handleMcpRequest(
    new Request("http://localhost:4100/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: ++rpc,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    }),
  );
  const text = await res.text();
  const b = JSON.parse(
    text.includes("data:")
      ? text
          .split("\n")
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(5))
          .pop()!
      : text,
  );
  return { isError: !!b.result?.isError, out: b.result?.content?.[0]?.text as string };
};
const json = (r: { out: string }) => JSON.parse(r.out);
const mcpList = async (key: string) => {
  resetRateLimits();
  const res = await handleMcpRequest(
    new Request("http://localhost:4100/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++rpc, method: "tools/list" }),
    }),
  );
  const text = await res.text();
  return JSON.parse(
    text.includes("data:")
      ? text
          .split("\n")
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(5))
          .pop()!
      : text,
  ).result.tools as any[];
};

describe("REST /api/v1/capture", () => {
  it("is in the OpenAPI document", () => {
    const paths = Object.keys((buildOpenApi() as any).paths);
    for (const p of [
      "/capture/dashboard",
      "/capture/events",
      "/capture/events/{id}/retry",
      "/capture/events/{id}/replay",
      "/capture/replay/failed",
      "/capture/replay/raw",
      "/capture/dead-letters",
      "/capture/channels/{channel}",
      "/capture/mailbox/poll",
      "/capture/meta/backfill",
      "/capture/linkedin/share-kit",
      "/capture/paste",
      "/capture/sheets",
      "/capture/sheets/{id}/run",
      "/capture/drafts",
      "/capture/drafts/{id}/decide",
    ])
      expect(paths, p).toContain(p);
  });
  it("Magnet Admin, Recruiter and Coordinator see the dashboard; others get 403; only admin and recruiter change things", async () => {
    for (const k of ["admin", "recruiter", "coordinator"])
      expect((await v1(keys[k], "GET", "/capture/dashboard")).status, k).toBe(200);
    for (const k of ["interviewer", "agency", "viewer"]) {
      expect((await v1(keys[k], "GET", "/capture/dashboard")).status, k).toBe(403);
      expect((await v1(keys[k], "GET", "/capture/events")).status, k).toBe(403);
    }
    expect(
      (
        await v1(keys.coordinator, "PUT", "/capture/channels/whatsapp", {
          config: { keyword: "CV" },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await v1(keys.viewer, "POST", "/capture/paste", {
          text: "A B, a.b@example.test",
          consent_confirmed: true,
        })
      ).status,
    ).toBe(403);
  });
  it("events carry no payload and no contact details; retry and replay work and respect dry_run", async () => {
    overrideHandler("paste", async () => {
      throw new PermanentError("Nothing usable");
    });
    const rec = await recordEvent(t.db, {
      workspaceId: t.workspaceId,
      channel: "paste",
      externalId: "api-1",
      payload: { email: "secret.person@example.test", phone: "+919876500099" },
    });
    await processEvent(t.db, rec.id);
    const list = await v1(keys.recruiter, "GET", "/capture/events?status=dead&channel=paste");
    expect(list.status).toBe(200);
    expect(JSON.stringify(list.body)).not.toMatch(/secret\.person|9876500099|payload/);
    const dead = await v1(keys.recruiter, "GET", "/capture/dead-letters");
    expect(
      dead.body.data.events.some((e: any) => e.id === rec.id && e.last_error === "Nothing usable"),
    ).toBe(true);
    expect((await v1(keys.recruiter, "GET", `/capture/events/${rec.id}`)).body.data.status).toBe(
      "dead",
    );
    expect(
      (await v1(keys.recruiter, "GET", "/capture/events/not-a-uuid")).status,
    ).toBeGreaterThanOrEqual(400);
    overrideHandler("paste", async () => ({ status: "done", result: {} }));
    expect(
      (await v1(keys.recruiter, "POST", `/capture/events/${rec.id}/retry`, { dry_run: true })).body
        .data,
    ).toMatchObject({ dry_run: true });
    expect(
      (await v1(keys.recruiter, "POST", `/capture/events/${rec.id}/retry`, {})).body.data,
    ).toMatchObject({ status: "done" });
    expect(
      (await v1(keys.recruiter, "POST", `/capture/events/${rec.id}/replay`, {})).body.data,
    ).toMatchObject({ replayed: false });
    expect(
      (await v1(keys.recruiter, "POST", "/capture/replay/failed", { dry_run: true })).body.data
        .dry_run,
    ).toBe(true);
    const logs = await t.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "capture.event_retried"));
    expect(logs.length).toBeGreaterThan(0);
  });
  it("channel settings merge, validate and audit; secrets never appear", async () => {
    const dry = await v1(keys.admin, "PUT", "/capture/channels/mailbox", {
      config: { aliasPrefix: "careers", staffDomains: ["staff.example.test"] },
      dry_run: true,
    });
    expect(dry.body.data).toMatchObject({ dry_run: true });
    expect(
      (await v1(keys.admin, "GET", "/capture/channels/mailbox")).body.data.config.aliasPrefix,
    ).toBe("jobs");
    const real = await v1(keys.admin, "PUT", "/capture/channels/mailbox", {
      config: { aliasPrefix: "careers" },
    });
    expect(real.status).toBe(200);
    expect(
      (await v1(keys.admin, "GET", "/capture/channels/mailbox")).body.data.config,
    ).toMatchObject({ aliasPrefix: "careers", provider: "microsoft" });
    expect(
      (
        await v1(keys.admin, "PUT", "/capture/channels/mailbox", {
          config: { aliasPrefix: "Bad Prefix!" },
        })
      ).status,
    ).toBeGreaterThanOrEqual(400);
    expect((await v1(keys.admin, "PUT", "/capture/channels/nope", { config: {} })).status).toBe(
      400,
    );
    const meta = await v1(keys.admin, "GET", "/capture/channels/meta");
    expect(meta.body.data.setup).toMatchObject({
      callback_url: expect.stringContaining("/api/hooks/capture/meta"),
      token_set: true,
      app_secret_set: true,
      verify_token_set: true,
    });
    expect(JSON.stringify(meta.body)).not.toMatch(
      /EAAtesttoken|app-secret-for-tests|verify-token-for-tests/,
    );
  });
  it("Meta backfill dry run counts without saving; paste and sheets use the same dry_run rule", async () => {
    installFetch([
      {
        test: /graph\.facebook\.com\/v21\.0\/7000000000001\/leads/,
        respond: () => fx("meta-leads-page.json"),
      },
    ]);
    const bf = await v1(keys.recruiter, "POST", "/capture/meta/backfill", {
      dry_run: true,
      since: "2026-10-19T00:00:00Z",
    });
    expect(bf.body.data).toMatchObject({ dry_run: true, fetched: 2 });
    expect(
      await t.db.select().from(captureEvents).where(eq(captureEvents.externalId, "90000000002")),
    ).toHaveLength(0);
    const text = "Ojas Pillai, ojas.pillai@example.test, +91 98765 44444";
    const prev = await v1(keys.recruiter, "POST", "/capture/paste/preview", { text });
    expect(prev.body.data.count).toBe(1);
    // an API key can never assert consent and save: that is a person's click in the web app
    const pasteBefore = (
      await t.db.select().from(captureEvents).where(eq(captureEvents.channel, "paste"))
    ).length;
    const keySave = await v1(keys.recruiter, "POST", "/capture/paste", {
      text,
      consent_confirmed: true,
    });
    expect(keySave.status).toBe(403);
    expect(keySave.body.error.message).toMatch(/web app/);
    expect(
      await t.db.select().from(captureEvents).where(eq(captureEvents.channel, "paste")),
    ).toHaveLength(pasteBefore);
    expect(
      (
        await v1(keys.recruiter, "POST", "/capture/paste", {
          text,
          consent_confirmed: true,
          dry_run: true,
        })
      ).body.data,
    ).toMatchObject({ dry_run: true });
    const sync = await v1(keys.recruiter, "POST", "/capture/sheets", {
      provider: "google_sheets",
      name: "API sheet",
      sheet_ref: "sheet-api",
      direction: "import",
      dry_run: true,
    });
    expect(sync.body.data.dry_run).toBe(true);
    const made = await v1(keys.recruiter, "POST", "/capture/sheets", {
      provider: "google_sheets",
      name: "API sheet",
      sheet_ref: "sheet-api",
      direction: "import",
    });
    expect(made.status).toBe(201);
    expect((await v1(keys.recruiter, "GET", "/capture/sheets")).body.data.syncs).toHaveLength(1);
    expect(
      (await v1(keys.recruiter, "DELETE", `/capture/sheets/${made.body.data.id}`)).body.data,
    ).toEqual({ deleted: true });
  });
  it("a LinkedIn share kit comes from the API, and an API key can read drafts but never approve one", async () => {
    const kit = await v1(keys.recruiter, "POST", "/capture/linkedin/share-kit", {
      job_id: R.job.id,
    });
    expect(kit.status).toBe(200);
    expect(kit.body.data.link.url).toContain("/j/");
    const id = (await createDraft(t.db, {
      workspaceId: t.workspaceId,
      channel: "whatsapp",
      to: "+919876500098",
      template: "whatsapp_cv_prompt",
    }))!;
    const drafts = await v1(keys.coordinator, "GET", "/capture/drafts");
    expect(drafts.body.data.drafts.some((d: any) => d.id === id)).toBe(true);
    const approve = await v1(keys.admin, "POST", `/capture/drafts/${id}/decide`, {
      decision: "approve",
    });
    expect(approve.status).toBe(403);
    expect(approve.body.error.message).toMatch(/signed-in web app/);
    expect(
      (await t.db.select().from(captureDrafts).where(eq(captureDrafts.id, id)))[0].status,
    ).toBe("draft");
  });
});

describe("MCP capture tools", () => {
  it("lists the capture tools and none of them can approve a message", async () => {
    resetRateLimits();
    const res = await handleMcpRequest(
      new Request("http://localhost:4100/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${keys.admin}`,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++rpc, method: "tools/list" }),
      }),
    );
    const text = await res.text();
    const names: string[] = JSON.parse(
      text.includes("data:")
        ? text
            .split("\n")
            .filter((l) => l.startsWith("data:"))
            .map((l) => l.slice(5))
            .pop()!
        : text,
    ).result.tools.map((x: any) => x.name);
    for (const n of [
      "capture_dashboard",
      "capture_events",
      "capture_dead_letters",
      "capture_event_retry",
      "capture_replay_failed",
      "capture_replay_raw",
      "capture_channel_save",
      "capture_mailbox_poll",
      "leads_meta_backfill",
      "leads_linkedin_capture",
      "capture_linkedin_share_kit",
      "capture_linkedin_share",
      "capture_paste",
      "capture_sheet_create",
      "capture_sheet_run",
      "capture_drafts_list",
    ])
      expect(names, n).toContain(n);
    expect(names.some((n) => /draft.*(approve|decide|send)/.test(n))).toBe(false);
  });
  it("reads work, writes default to dry_run, and the same roles apply", async () => {
    expect(json(await mcp(keys.recruiter, "capture_dashboard")).channels).toHaveLength(6);
    expect((await mcp(keys.viewer, "capture_dashboard")).isError).toBe(true);
    const text = "Pia Sen, pia.sen@example.test";
    const dflt = json(await mcp(keys.recruiter, "capture_paste", { text }));
    expect(dflt).toMatchObject({ dry_run: true });
    expect(
      await t.db.select().from(captureEvents).where(eq(captureEvents.kind, "line")),
    ).toHaveLength(0);
    // an agent cannot assert consent: the tool takes no such argument and refuses to save even if one is sent
    const tool = (await mcpList(keys.recruiter)).find((x: any) => x.name === "capture_paste");
    expect(JSON.stringify(tool.inputSchema)).not.toMatch(/consent/);
    const real = await mcp(keys.recruiter, "capture_paste", {
      text,
      consent_confirmed: true,
      dry_run: false,
    });
    expect(real.isError).toBe(true);
    expect(real.out).toMatch(/web app/);
    expect(
      await t.db.select().from(captureEvents).where(eq(captureEvents.kind, "line")),
    ).toHaveLength(0);
    installFetch([
      {
        test: /graph\.facebook\.com\/v21\.0\/7000000000001\/leads/,
        respond: () => fx("meta-leads-page.json"),
      },
    ]);
    expect(
      json(await mcp(keys.recruiter, "leads_meta_backfill", { since: "2026-10-19T00:00:00Z" })),
    ).toMatchObject({ dry_run: true, fetched: 2 });
    expect(
      json(
        await mcp(keys.recruiter, "leads_meta_backfill", {
          since: "2026-10-19T00:00:00Z",
          dry_run: false,
        }),
      ),
    ).toMatchObject({ recorded: 2 });
    expect((await mcp(keys.coordinator, "leads_meta_backfill", { dry_run: false })).isError).toBe(
      true,
    );
    const kit = json(await mcp(keys.recruiter, "capture_linkedin_share_kit", { job_id: R.job.id }));
    expect(kit.share_window_url).toContain("linkedin.com");
    const li = json(
      await mcp(keys.recruiter, "leads_linkedin_capture", {
        text: "Quin Ray quin.ray@example.test",
        job_id: R.job.id,
        consent_confirmed: true,
      }),
    );
    expect(li).toMatchObject({ dry_run: true });
    const ch = json(await mcp(keys.admin, "capture_channel_get", { channel: "meta" }));
    expect(ch.setup.token_set).toBe(true);
  });
  it("connector actions for the capture connectors are tools too, and writes are dry by default", async () => {
    installFetch([
      {
        test: /graph\.facebook\.com\/v21\.0\/7000000000001\/leads/,
        respond: () => fx("meta-leads-page.json"),
      },
    ]);
    const tool = json(
      await mcp(keys.admin, "connector_meta_backfill_leads", {
        input: { since: "2026-10-19T00:00:00Z" },
      }),
    );
    expect(tool).toMatchObject({ dry_run: true, fetched: 2 });
    const li = await mcp(keys.admin, "connector_linkedin_share_post", {
      input: { text: "We are hiring a Backend Engineer", as: "member" },
    });
    expect(li.isError).toBe(true); // LinkedIn is not connected in this workspace: a plain reason, nothing posted
    expect(li.out).toMatch(/w_member_social|switched off/);
  });
});

describe("webhook events", () => {
  it("the capture events are in the catalogue", () => {
    for (const e of ["lead.received", "lead.failed", "capture.event_dead", "capture.draft_created"])
      expect(EVENT_CATALOGUE).toContain(e);
  });
});
