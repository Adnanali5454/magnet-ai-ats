import { afterEach, describe, expect, it, vi } from "vitest";
import { setupTestDb } from "../helpers/setup-test-db";
import { cookieFor } from "../helpers/as-user";
import { allDefinitions } from "../../src/server/connectors/registry";
import "../../src/server/connectors/definitions";
import { CONNECTOR_GROUPS } from "../../src/server/connectors/types";
import { maskBody, maskHeaders, maskText, maskUrl } from "../../src/server/connectors/mask";
import {
  connectorDetail,
  disconnect,
  listConnectors,
  runTest,
  saveSettings,
  setEnabled,
} from "../../src/server/connectors/instance";
import { runConnectorAction } from "../../src/server/connectors/actions";
import { runHealthChecks } from "../../src/server/connectors/health";
import { auditLog, connectorCredentials, integrationLogs } from "../../src/server/db/schema";
import { handleAdminApi } from "../../src/server/api/integrations";
import { sendOpsAlert } from "../../src/server/monitoring/alerts";

const t = setupTestDb("integrations");
const actor = { userId: null, label: "test" };
const SECRET = "sk_live_supersecretvalue123456";

// minimal settings that let each connector's test() reach its first fetch
const FIXTURE: Record<
  string,
  { config?: Record<string, unknown>; credentials?: Record<string, string> }
> = {
  hris: {
    config: { baseUrl: "https://hr.example.test" },
    credentials: { bridge_key: "k1", bridge_secret: SECRET },
  },
  microsoft_365: {
    config: { tenantId: "tenant-1", clientId: "client-1" },
    credentials: { client_secret: SECRET },
  },
  google_workspace: {
    config: { clientId: "client-1" },
    credentials: { client_secret: SECRET, refresh_token: "rt-" + SECRET },
  },
  gupshup: { config: { appName: "MagnetApp" }, credentials: { api_key: SECRET } },
  msg91: { credentials: { authkey: SECRET } },
  spur: { config: { baseUrl: "https://spur.example.test/ping" }, credentials: { api_key: SECRET } },
  slack: { credentials: { bot_token: "xoxb-1234567890-" + SECRET } },
  telegram: { credentials: { bot_token: "123456789:AAH" + "x".repeat(32) } },
  mailchimp: { credentials: { api_key: "abcdef0123456789-us21" } },
  meta: { credentials: { access_token: "EAA" + "A".repeat(30) } },
  linkedin: { credentials: { access_token: SECRET } },
  composio: { credentials: { api_key: SECRET } },
  power_automate: {
    credentials: { flow_url: "https://prod.example.test/workflows/abc?sig=" + SECRET },
  },
  lms: { config: { baseUrl: "https://lms.example.test" }, credentials: { api_key: SECRET } },
  judge0: {
    config: { baseUrl: "https://judge0.example.test" },
    credentials: { auth_token: SECRET },
  },
  // live mode, so that the connection test makes its one call (fixture mode makes none)
  livekit_agents: {
    config: { url: "wss://livekit.example.test", liveCalls: true },
    credentials: { api_key: "APIkeyExample", api_secret: SECRET },
  },
};
const NO_FETCH = new Set([
  "console_messaging",
  "speech_to_text",
  "distribution_engine",
  "zapier_make_n8n",
  "excel_online",
  "google_sheets",
  "sigmo",
  "custom_webhook",
  "bgv_sandbox",
  "digilocker",
]);

function stub(
  status: number,
  body: unknown = {
    ok: true,
    access_token: "tok_" + SECRET,
    value: [{ displayName: "Org" }],
    email: "a@example.test",
    name: "Acme",
    result: { username: "bot" },
    team: "T",
  },
) {
  const fn = vi.fn(
    async () =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      }),
  );
  vi.stubGlobal("fetch", fn);
  return fn;
}
afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.CONNECTOR_TIMEOUT_MS;
});

describe("definitions", () => {
  it("registers every required connector with a valid group and complete metadata", () => {
    const defs = allDefinitions();
    const ids = defs.map((d) => d.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const want of [
      "hris",
      "microsoft_365",
      "google_workspace",
      "composio",
      "gupshup",
      "msg91",
      "spur",
      "mailchimp",
      "meta",
      "power_automate",
      "excel_online",
      "google_sheets",
      "lms",
      "distribution_engine",
      "linkedin",
      "zapier_make_n8n",
      "slack",
      "telegram",
      "sigmo",
      "custom_webhook",
      "console_messaging",
    ])
      expect(ids, want).toContain(want);
    for (const d of defs) {
      expect(CONNECTOR_GROUPS).toContain(d.group);
      expect(d.description.length).toBeGreaterThan(10);
      expect(d.description + (d.availabilityNote ?? "")).not.toContain("—");
    }
    expect(defs.find((d) => d.id === "sigmo")!.availabilityNote).toMatch(/Waiting for API docs/);
  });
  it("lists everything as not set up on a fresh workspace, except always-ready ones", async () => {
    const list = await listConnectors(t.db, t.workspaceId);
    expect(list.find((c) => c.id === "slack")!.status).toBe("not_set_up");
    expect(list.every((c) => ["not_set_up", "off"].includes(c.status))).toBe(true);
  });
  it("LinkedIn shows permission rows; approval ones wait for access until the scope is granted", async () => {
    const d = await connectorDetail(t.db, t.workspaceId, "linkedin");
    expect(d.permissions.map((p) => p.scope)).toEqual([
      "w_member_social",
      "w_organization_social",
      "r_organization_social",
      "r_ads_leadgen_automation",
    ]);
    expect(d.permissions.filter((p) => p.needsApproval && !p.granted)).toHaveLength(3);
  });
});

describe("masking", () => {
  it("masks secrets by key, shape, query string and known value", () => {
    expect(maskText(`Authorization: Bearer abcdefghijklmnop`)).not.toContain("abcdefghijklmnop");
    expect(maskUrl("https://x.example.test/a?access_token=abc123&ok=1")).toContain("ok=1");
    expect(maskUrl("https://x.example.test/a?access_token=abc123")).not.toContain("abc123");
    expect(
      maskUrl("https://api.telegram.org/bot123456789:AAHsecretsecretsecretsecretsecret12/getMe"),
    ).not.toContain("AAHsecret");
    expect(
      maskBody(JSON.stringify({ client_secret: "zzz", name: "n", nested: { api_key: "k" } })),
    ).not.toMatch(/zzz|"k"/);
    expect(maskHeaders({ Authorization: "Bearer abc", Accept: "x" }).authorization).toBe(
      "[masked]",
    );
    expect(maskText("plain mysecretvalue1 here", ["mysecretvalue1"])).not.toContain(
      "mysecretvalue1",
    );
  });
});

describe("test() against stubbed fetch", () => {
  for (const def of allDefinitions().filter((d) => !NO_FETCH.has(d.id))) {
    it(`${def.id}: success, 401 and timeout`, async () => {
      const fx = FIXTURE[def.id];
      expect(fx, `fixture for ${def.id}`).toBeTruthy();
      await saveSettings(t.db, t.workspaceId, def.id, actor, fx);
      const ok = stub(200);
      const r1 = await runTest(t.db, t.workspaceId, def.id);
      expect(r1.ok, r1.message).toBe(true);
      expect(ok).toHaveBeenCalled();
      stub(401);
      const r2 = await runTest(t.db, t.workspaceId, def.id);
      expect(r2.ok).toBe(false);
      expect(r2.message).toMatch(/refused|HTTP 401|reject/i);
      process.env.CONNECTOR_TIMEOUT_MS = "40";
      vi.stubGlobal("fetch", () => new Promise(() => {}));
      const r3 = await runTest(t.db, t.workspaceId, def.id);
      expect(r3.ok).toBe(false);
      expect(r3.message).toMatch(/timed out/i);
    });
  }
  it("never leaves a secret in the stored logs or errors", async () => {
    const rows = await t.db.select().from(integrationLogs);
    expect(rows.length).toBeGreaterThan(20);
    const blob = JSON.stringify(rows);
    expect(blob).not.toContain(SECRET);
    expect(blob).not.toContain("AAH" + "x".repeat(32));
    const list = await listConnectors(t.db, t.workspaceId);
    expect(JSON.stringify(list)).not.toContain(SECRET);
  });
  it("stores credentials encrypted and never returns them from the detail call", async () => {
    const stored = await t.db.select().from(connectorCredentials);
    expect(stored.length).toBeGreaterThan(5);
    expect(stored.every((s) => s.valueEncrypted.startsWith("enc:v1:"))).toBe(true);
    const d = await connectorDetail(t.db, t.workspaceId, "slack");
    expect(JSON.stringify(d)).not.toContain("xoxb-1234");
    expect(d.credentialFields.find((c) => c.key === "bot_token")!.isSet).toBe(true);
  });
  it("sigmo cannot be switched on and says it is waiting", async () => {
    await expect(setEnabled(t.db, t.workspaceId, "sigmo", true, actor)).rejects.toThrow(
      /Waiting for API docs/,
    );
    const r = await runTest(t.db, t.workspaceId, "sigmo");
    expect(r.ok).toBe(false);
  });
});

describe("on, off, audit and roles", () => {
  it("switching on runs the test, shows ok, and writes audit rows; off sets the chip to off", async () => {
    stub(200);
    await setEnabled(t.db, t.workspaceId, "slack", true, actor);
    let list = await listConnectors(t.db, t.workspaceId);
    expect(list.find((c) => c.id === "slack")!.status).toBe("ok");
    await setEnabled(t.db, t.workspaceId, "slack", false, actor);
    list = await listConnectors(t.db, t.workspaceId);
    expect(list.find((c) => c.id === "slack")!.status).toBe("off");
    const audits = await t.db.select().from(auditLog);
    expect(audits.map((a) => a.action)).toEqual(
      expect.arrayContaining([
        "connector.enabled",
        "connector.disabled",
        "connector.settings_changed",
      ]),
    );
    expect(JSON.stringify(audits)).not.toContain(SECRET);
  });
  it("refuses to switch on a connector with missing credentials, and disconnect clears them", async () => {
    await disconnect(t.db, t.workspaceId, "mailchimp", actor);
    await expect(setEnabled(t.db, t.workspaceId, "mailchimp", true, actor)).rejects.toThrow(
      /Fill in first/,
    );
    const d = await connectorDetail(t.db, t.workspaceId, "mailchimp");
    expect(d.credentialFields.every((c) => !c.isSet)).toBe(true);
  });
  it("only a Magnet Admin can change connectors; a recruiter can view; a viewer sees nothing", async () => {
    const admin = await cookieFor("asha.admin@example.test", "magnet_admin");
    const rec = await cookieFor("rohan.rec@example.test", "recruiter");
    const viewer = await cookieFor("vik.viewer@example.test", "viewer");
    const call = (cookie: string, method: string, path: string, body?: unknown) =>
      handleAdminApi(
        new Request(`http://localhost:4100${path}`, {
          method,
          headers: { cookie, "content-type": "application/json" },
          body: body ? JSON.stringify(body) : undefined,
        }),
      );
    expect((await call(rec, "GET", "/api/connectors")).status).toBe(200);
    expect((await call(viewer, "GET", "/api/connectors")).status).toBe(403);
    expect(
      (await call(rec, "PUT", "/api/connectors/slack", { config: { channel: "#x" } })).status,
    ).toBe(403);
    expect((await call(rec, "POST", "/api/connectors/slack/disable")).status).toBe(403);
    expect((await call(rec, "GET", "/api/developer/keys")).status).toBe(403);
    expect((await call("", "GET", "/api/connectors")).status).toBe(401);
    const put = await call(admin, "PUT", "/api/connectors/slack", {
      config: { channel: "#hiring" },
    });
    expect(put.status).toBe(200);
    expect((await put.json()).config.channel).toBe("#hiring");
    const bad = await call(admin, "PUT", "/api/connectors/slack", { credentials: { nope: "x" } });
    expect(bad.status).toBe(400);
    const summary = await (await call(rec, "GET", "/api/connectors/summary")).json();
    expect(summary.total).toBe(allDefinitions().length);
  });
});

describe("actions, health and alerts", () => {
  it("write actions default to dry run and are refused when the connector is off", async () => {
    const dry = await runConnectorAction(
      t.db,
      t.workspaceId,
      "console_messaging",
      "send_test",
      {},
      { dryRun: true },
    );
    expect(dry).toMatchObject({ dryRun: true, logged: false });
    await expect(
      runConnectorAction(
        t.db,
        t.workspaceId,
        "console_messaging",
        "send_test",
        {},
        { dryRun: false },
      ),
    ).rejects.toThrow(/switched off/);
    await setEnabled(t.db, t.workspaceId, "console_messaging", true, actor);
    expect(
      await runConnectorAction(
        t.db,
        t.workspaceId,
        "console_messaging",
        "send_test",
        {},
        { dryRun: false },
      ),
    ).toMatchObject({ logged: true });
  });
  it("the health monitor flags a broken connector and sendOpsAlert falls back to the log", async () => {
    stub(200);
    await setEnabled(t.db, t.workspaceId, "slack", true, actor);
    stub(401);
    const s = await runHealthChecks(t.db);
    expect(s.broken).toBeGreaterThanOrEqual(1);
    const list = await listConnectors(t.db, t.workspaceId);
    expect(list.find((c) => c.id === "slack")!.status).toBe("error");
    expect(list.find((c) => c.id === "slack")!.lastError).toMatch(/refused/);
    const a = await sendOpsAlert("test", "hello", { db: t.db, workspaceId: t.workspaceId });
    expect(a).toMatchObject({ delivered: false, via: "log" });
  });
});
