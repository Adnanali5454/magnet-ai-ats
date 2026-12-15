/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { setupTestDb } from "../helpers/setup-test-db";
import { handleMcpRequest } from "../../src/server/mcp/http";
import { createApiKey } from "../../src/server/rest/keys";
import { upsertUser, setUserRoles } from "../../src/server/services/bootstrap";
import { resetRateLimits } from "../../src/server/rest/limits";
import { listStaticTools } from "../../src/server/mcp/registry";
import "../../src/server/mcp/tools";
import { saveSettings } from "../../src/server/connectors/instance";
import { connectors } from "../../src/server/db/schema";
import { eq } from "drizzle-orm";
import { readFileSync, readdirSync } from "node:fs";

const t = setupTestDb("integrations");
let adminKey = "",
  readOnlyKey = "",
  recruiterKey = "";

beforeAll(async () => {
  const a = await upsertUser(t.db, { email: "asha.admin@example.test", name: "Asha Admin" });
  await setUserRoles(t.db, t.workspaceId, a.id, ["magnet_admin"]);
  const r = await upsertUser(t.db, { email: "rohan.rec@example.test", name: "Rohan" });
  await setUserRoles(t.db, t.workspaceId, r.id, ["recruiter"]);
  adminKey = (
    await createApiKey(
      t.db,
      t.workspaceId,
      { userId: a.id, label: "a" },
      { name: "admin rw", scopes: ["read", "write"], rateLimitPerMin: 1000 },
    )
  ).plaintext;
  readOnlyKey = (
    await createApiKey(
      t.db,
      t.workspaceId,
      { userId: a.id, label: "a" },
      { name: "admin ro", scopes: ["read"], rateLimitPerMin: 1000 },
    )
  ).plaintext;
  recruiterKey = (
    await createApiKey(
      t.db,
      t.workspaceId,
      { userId: r.id, label: "r" },
      { name: "rec", scopes: ["read", "write"], rateLimitPerMin: 1000 },
    )
  ).plaintext;
});

let id = 0;
async function rpc(
  key: string | null,
  method: string,
  params?: unknown,
  accept = "application/json, text/event-stream",
) {
  resetRateLimits();
  const res = await handleMcpRequest(
    new Request("http://localhost:4100/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept,
        ...(key ? { authorization: `Bearer ${key}` } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
    }),
  );
  const text = await res.text();
  const data =
    text.startsWith("event:") || text.includes("\ndata:")
      ? text
          .split("\n")
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(5))
          .pop()!
      : text;
  return { res, body: data ? JSON.parse(data) : null };
}
const init = {
  protocolVersion: "2025-06-18",
  capabilities: {},
  clientInfo: { name: "test", version: "1" },
};
const call = (key: string | null, name: string, args: unknown = {}) =>
  rpc(key, "tools/call", { name, arguments: args });
const textOf = (b: any) => JSON.parse(b.result.content[0].text);

describe("MCP /mcp", () => {
  it("refuses without a key and with a bad key, pointing at discovery", async () => {
    const a = await rpc(null, "initialize", init);
    expect(a.res.status).toBe(401);
    expect(a.res.headers.get("www-authenticate")).toMatch(/resource_metadata/);
    expect((await rpc("mgk_wrong", "tools/list")).res.status).toBe(401);
  });
  it("initialises and lists read tools for a read key, write tools only with write scope", async () => {
    const i = await rpc(adminKey, "initialize", init);
    expect(i.body.result.serverInfo.name).toBe("magnet");
    const ro = (await rpc(readOnlyKey, "tools/list")).body.result.tools.map((x: any) => x.name);
    const rw = (await rpc(adminKey, "tools/list")).body.result.tools.map((x: any) => x.name);
    expect(ro).toContain("magnet_whoami");
    expect(ro).not.toContain("connectors_set_enabled");
    expect(rw).toContain("connectors_set_enabled");
    expect(rw).toContain("connector_console_messaging_send_test");
  });
  it("magnet_whoami works with a key (also for clients that only accept JSON)", async () => {
    const r = await call(adminKey, "magnet_whoami");
    expect(textOf(r.body).user.email).toBe("asha.admin@example.test");
    const plain = await rpc(
      adminKey,
      "tools/call",
      { name: "magnet_whoami", arguments: {} },
      "application/json",
    );
    expect(plain.res.headers.get("content-type")).toContain("application/json");
    expect(textOf(plain.body).key.name).toBe("admin rw");
  });
  it("connectors_list and api_keys_info obey the person's role; secrets never appear", async () => {
    const list = textOf((await call(adminKey, "connectors_list")).body);
    expect(list.connectors.length).toBeGreaterThan(15);
    const keys = await call(adminKey, "api_keys_info");
    expect(JSON.stringify(keys.body)).not.toContain(adminKey);
    const denied = await call(recruiterKey, "api_keys_info");
    expect(denied.body.result.isError).toBe(true);
    expect(
      textOf((await call(recruiterKey, "connectors_list")).body).connectors.length,
    ).toBeGreaterThan(15);
  });
  it("connectors_test runs the stubbed test; write tools default to dry run", async () => {
    await saveSettings(
      t.db,
      t.workspaceId,
      "slack",
      { userId: null, label: "t" },
      { credentials: { bot_token: "xoxb-1234567890-abcdefgh" } },
    );
    vi.stubGlobal(
      "fetch",
      async () => new Response(JSON.stringify({ ok: true, team: "T" }), { status: 200 }),
    );
    const tested = textOf((await call(adminKey, "connectors_test", { connector: "slack" })).body);
    expect(tested.ok).toBe(true);
    const dry = textOf(
      (await call(adminKey, "connectors_set_enabled", { connector: "slack", enabled: true })).body,
    );
    expect(dry.dry_run).toBe(true);
    const [row] = await t.db.select().from(connectors).where(eq(connectors.type, "slack"));
    expect(row.enabled).toBe(false);
    const real = textOf(
      (
        await call(adminKey, "connectors_set_enabled", {
          connector: "slack",
          enabled: true,
          dry_run: false,
        })
      ).body,
    );
    expect(real.done).toBe(true);
    vi.unstubAllGlobals();
    const [after] = await t.db.select().from(connectors).where(eq(connectors.type, "slack"));
    expect(after.enabled).toBe(true);
  });
  it("every registered tool is documented in docs/mcp-tools and write tools take dry_run", () => {
    const docs = readdirSync("docs/mcp-tools")
      .map((f) => readFileSync(`docs/mcp-tools/${f}`, "utf8"))
      .join("\n");
    for (const tool of listStaticTools().filter((x) => !x.name.startsWith("connector_")))
      expect(docs, tool.name).toContain(`\`${tool.name}\``);
    for (const tool of listStaticTools().filter((x) => x.scope === "magnet:write"))
      expect(Object.keys(tool.input!.shape), tool.name).toContain("dry_run");
  });
});
