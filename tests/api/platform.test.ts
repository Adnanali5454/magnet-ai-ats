import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupTestDb } from "../helpers/setup-test-db";
import { aiApi, queueApi } from "../../src/server/api/platform-handlers";
import { health } from "../../src/server/api/handlers";
import { createSessionToken } from "../../src/server/security/session";
import { setUserRoles, upsertUser } from "../../src/server/services/bootstrap";
import { setMlClient, FakeMlClient } from "../../src/server/ml/client";
import { stopBoss } from "../../src/server/queue/boss";

const t = setupTestDb("platform");
let admin = "";
let viewer = "";

const req = (path: string, token: string, method = "GET", body?: unknown) =>
  new Request(`http://localhost:4100/api${path}`, {
    method,
    headers: { cookie: `magnet_session=${token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

beforeAll(async () => {
  await t.sql.unsafe("drop schema if exists pgboss cascade");
  const a = await upsertUser(t.db, { email: "admin@example.test", name: "Ada Admin" });
  await setUserRoles(t.db, t.workspaceId, a.id, ["magnet_admin"]);
  const v = await upsertUser(t.db, { email: "viewer@example.test", name: "Vik Viewer" });
  await setUserRoles(t.db, t.workspaceId, v.id, ["viewer"]);
  admin = createSessionToken(a.id);
  viewer = createSessionToken(v.id);
});
afterAll(async () => {
  setMlClient(undefined);
  await stopBoss(false);
});

describe("platform API", () => {
  it("is admin only", async () => {
    expect(
      (await queueApi(new Request("http://localhost:4100/api/queue/overview"), "overview")).status,
    ).toBe(401);
    expect((await queueApi(req("/queue/overview", viewer), "overview")).status).toBe(403);
    expect((await aiApi(req("/ai/settings", viewer), "settings")).status).toBe(403);
  });
  it("lists the schedules in plain words", async () => {
    const r = await queueApi(req("/queue/overview", admin), "overview");
    const j = (await r.json()) as { schedules: { name: string; human: string }[] };
    expect(j.schedules.find((s) => s.name === "digest.daily")?.human).toBe(
      "Every weekday at 9:00 IST",
    );
  });
  it("AI settings default to OpenAI, fall back to the labelled mock, save and test", async () => {
    delete process.env.OPENAI_API_KEY;
    const g = (await (await aiApi(req("/ai/settings", admin), "settings")).json()) as {
      config: { provider: string; models: Record<string, string> };
      provider: { label: string; mock: boolean };
    };
    expect(g.config.provider).toBe("openai");
    expect(g.provider.label).toBe("Mock AI (no key set)");
    const put = await aiApi(
      req("/ai/settings", admin, "PUT", { ...g.config, budgetUsdMonth: 25 }),
      "settings",
    );
    expect(put.status).toBe(200);
    const test = (await (await aiApi(req("/ai/test", admin, "POST", {}), "test")).json()) as {
      ok: boolean;
      meta: { mock: boolean };
    };
    expect(test.ok).toBe(true);
    expect(test.meta.mock).toBe(true);
  });
  it("rejects a cross-origin write", async () => {
    const r = new Request("http://localhost:4100/api/ai/settings", {
      method: "PUT",
      headers: {
        cookie: `magnet_session=${admin}`,
        origin: "http://evil.example.test",
        "content-type": "application/json",
      },
      body: "{}",
    });
    expect((await aiApi(r, "settings")).status).toBe(403);
  });
  it("health reports queue and ml without failing", async () => {
    setMlClient(new FakeMlClient());
    const h = (await (await health()).json()) as {
      status: string;
      ml: { status: string };
      queue: { status: string };
    };
    expect(h.status).toBe("ok");
    expect(h.ml.status).toBe("ok");
    expect(["no_worker", "ok", "unknown"]).toContain(h.queue.status);
  });
});
