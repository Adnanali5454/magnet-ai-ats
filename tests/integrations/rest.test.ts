/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import { cookieFor } from "../helpers/as-user";
import { handleApiV1 } from "../../src/server/rest/router";
import { createApiKey, hashKey, revokeApiKey, rotateApiKey } from "../../src/server/rest/keys";
import {
  rateLimit,
  resetRateLimits,
  encodeCursor,
  decodeCursor,
} from "../../src/server/rest/limits";
import { buildOpenApi } from "../../src/server/rest/openapi";
import { apiKeys, auditLog, users } from "../../src/server/db/schema";
import { handleAdminApi } from "../../src/server/api/integrations";
import { upsertUser } from "../../src/server/services/bootstrap";
import { setUserRoles } from "../../src/server/services/bootstrap";

const t = setupTestDb("integrations");
let adminId = "";
let readKey = "",
  writeKey = "",
  keyId = "";

const v1 = (path: string, key?: string, init: RequestInit = {}) =>
  handleApiV1(
    new Request(`http://localhost:4100/api/v1${path}`, {
      ...init,
      headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), ...(init.headers as object) },
    }),
  );

beforeAll(async () => {
  const u = await upsertUser(t.db, { email: "asha.admin@example.test", name: "Asha Admin" });
  await setUserRoles(t.db, t.workspaceId, u.id, ["magnet_admin"]);
  adminId = u.id;
  const actor = { userId: u.id, label: u.email };
  const r = await createApiKey(t.db, t.workspaceId, actor, { name: "reader", scopes: ["read"] });
  readKey = r.plaintext;
  keyId = r.key.id;
  writeKey = (
    await createApiKey(t.db, t.workspaceId, actor, {
      name: "writer",
      scopes: ["read", "write"],
      rateLimitPerMin: 3,
    })
  ).plaintext;
});

describe("API keys", () => {
  it("are shown once, stored hashed, and carry a prefix", async () => {
    expect(readKey).toMatch(/^mgk_[A-Za-z0-9_-]{40,}$/);
    const [row] = await t.db.select().from(apiKeys).where(eq(apiKeys.id, keyId));
    expect(row.keyHash).toBe(hashKey(readKey));
    expect(JSON.stringify(row)).not.toContain(readKey);
    expect(readKey.startsWith(row.prefix)).toBe(true);
  });
  it("authenticate, record last use, and reject unknown keys", async () => {
    expect((await v1("/whoami")).status).toBe(401);
    expect((await v1("/whoami", "mgk_nope")).status).toBe(401);
    const res = await v1("/whoami", readKey);
    expect(res.status).toBe(200);
    const b = await res.json();
    expect(b.data.user.email).toBe("asha.admin@example.test");
    expect(b.data.key.scopes).toEqual(["read"]);
    expect(res.headers.get("x-request-id")).toBeTruthy();
    const [row] = await t.db.select().from(apiKeys).where(eq(apiKeys.id, keyId));
    expect(row.lastUsedAt).not.toBeNull();
  });
  it("enforce scopes: a read key cannot call write routes (none exist yet, so a POST is 404/405 after auth)", async () => {
    const res = await v1("/users", readKey, { method: "POST", body: "{}" });
    expect([404, 405]).toContain(res.status);
  });
  it("rotate replaces the secret at once, revoke stops it, and both are audited", async () => {
    const tmp = await createApiKey(
      t.db,
      t.workspaceId,
      { userId: adminId, label: "x" },
      { name: "tmp", scopes: ["read"] },
    );
    expect((await v1("/whoami", tmp.plaintext)).status).toBe(200);
    const rot = await rotateApiKey(t.db, t.workspaceId, tmp.key.id, {
      userId: adminId,
      label: "x",
    });
    expect((await v1("/whoami", tmp.plaintext)).status).toBe(401);
    expect((await v1("/whoami", rot!.plaintext)).status).toBe(200);
    await revokeApiKey(t.db, t.workspaceId, tmp.key.id, { userId: adminId, label: "x" });
    expect((await v1("/whoami", rot!.plaintext)).status).toBe(401);
    const actions = (await t.db.select().from(auditLog)).map((a) => a.action);
    expect(actions).toEqual(
      expect.arrayContaining(["api_key.created", "api_key.rotated", "api_key.revoked"]),
    );
  });
  it("a disabled acting user locks the key", async () => {
    const u = await upsertUser(t.db, { email: "gone@example.test", name: "Gone" });
    const k = await createApiKey(
      t.db,
      t.workspaceId,
      { userId: u.id, label: "g" },
      { name: "g", scopes: ["read"] },
    );
    expect((await v1("/whoami", k.plaintext)).status).toBe(200);
    await t.db.update(users).set({ active: false }).where(eq(users.id, u.id));
    expect((await v1("/whoami", k.plaintext)).status).toBe(401);
  });
  it("the Developer API creates a key for admins only and returns the plaintext once", async () => {
    const admin = await cookieFor("asha.admin@example.test", "magnet_admin");
    const rec = await cookieFor("rohan.rec@example.test", "recruiter");
    const mk = (cookie: string, method: string, path: string, body?: unknown) =>
      handleAdminApi(
        new Request(`http://localhost:4100${path}`, {
          method,
          headers: { cookie, "content-type": "application/json" },
          body: body ? JSON.stringify(body) : undefined,
        }),
      );
    expect(
      (await mk(rec, "POST", "/api/developer/keys", { name: "n", scopes: ["read"] })).status,
    ).toBe(403);
    const created = await (
      await mk(admin, "POST", "/api/developer/keys", { name: "from ui", scopes: ["read"] })
    ).json();
    expect(created.plaintext).toMatch(/^mgk_/);
    const list = await (await mk(admin, "GET", "/api/developer/keys")).json();
    expect(JSON.stringify(list)).not.toContain(created.plaintext);
  });
});

describe("rate limit, pagination, errors", () => {
  it("limits per key and answers 429 with retry-after in the error envelope", async () => {
    resetRateLimits();
    const codes: number[] = [];
    let last: Response | undefined;
    for (let i = 0; i < 5; i++) {
      last = await v1("/whoami", writeKey);
      codes.push(last.status);
    }
    expect(codes).toEqual([200, 200, 200, 429, 429]);
    expect(last!.headers.get("retry-after")).toBeTruthy();
    expect(await last!.json()).toMatchObject({ error: { code: "rate_limited" } });
    expect(rateLimit("x", 1).ok).toBe(true);
    expect(rateLimit("x", 1).ok).toBe(false);
    expect(rateLimit("x", 1, Date.now() + 61_000).ok).toBe(true);
  });
  it("pages users with a cursor", async () => {
    resetRateLimits();
    for (let i = 0; i < 4; i++)
      await upsertUser(t.db, { email: `p${i}@example.test`, name: `P${i}` });
    const first = await (await v1("/users?limit=2", readKey)).json();
    expect(first.data).toHaveLength(2);
    expect(first.next_cursor).toBeTruthy();
    const second = await (await v1(`/users?limit=2&cursor=${first.next_cursor}`, readKey)).json();
    expect(second.data[0].id).not.toBe(first.data[0].id);
    expect(second.data[0].id > first.data[1].id).toBe(true);
    expect(decodeCursor(encodeCursor("018f0000-0000-7000-8000-000000000000"))).toBe(
      "018f0000-0000-7000-8000-000000000000",
    );
    expect(decodeCursor("garbage")).toBeNull();
  });
  it("uses one error envelope for bad input, unknown routes and bad ids", async () => {
    resetRateLimits();
    const bad = await v1("/users?limit=1000", readKey);
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({
      error: { code: "invalid_request" },
      request_id: expect.any(String),
    });
    const nf = await v1("/nothing", readKey);
    expect(nf.status).toBe(404);
    expect((await v1("/users/not-a-uuid", readKey)).status).toBe(404);
    expect((await v1("/workspaces", readKey).then((r) => r.json())).data[0].slug).toBe("internal");
  });
});

describe("idempotency", () => {
  it("stores the response of a POST and replays it for the same key, rejects a different body", async () => {
    const { defineRoute } = await import("../../src/server/rest/router");
    const { z } = await import("zod");
    let runs = 0;
    defineRoute({
      method: "POST",
      path: "/_test/echo",
      operationId: "testEcho",
      summary: "test",
      tag: "Test",
      scope: "write",
      body: z.object({ n: z.number() }),
      response: z.object({ n: z.number(), run: z.number() }),
      async handler({ body }) {
        runs++;
        return { status: 201, data: { n: (body as { n: number }).n, run: runs } };
      },
    });
    resetRateLimits();
    const post = (key: string | null, n: number, k = writeKey) =>
      v1("/_test/echo", k, {
        method: "POST",
        headers: { "content-type": "application/json", ...(key ? { "idempotency-key": key } : {}) },
        body: JSON.stringify({ n }),
      });
    const a = await post("abc", 1);
    expect(a.status).toBe(201);
    const b = await post("abc", 1);
    expect(b.status).toBe(201);
    expect(b.headers.get("idempotent-replayed")).toBe("true");
    expect((await b.json()).data.run).toBe(1);
    expect(runs).toBe(1);
    const c = await post("abc", 2);
    expect(c.status).toBe(409);
    resetRateLimits();
    await post(null, 3);
    await post(null, 3);
    expect(runs).toBe(3);
    expect((await v1("/_test/echo", readKey, { method: "POST", body: "{}" })).status).toBe(403); // read key
  });
});

describe("OpenAPI", () => {
  it("is a valid 3.1 document generated from the routes, served without a key", async () => {
    const res = await v1("/openapi.json");
    expect(res.status).toBe(200);
    const doc = await res.json();
    expect(doc.openapi).toBe("3.1.0");
    expect(Object.keys(doc.paths)).toEqual(
      expect.arrayContaining(["/whoami", "/workspaces", "/users", "/users/{id}"]),
    );
    const ids = new Set<string>();
    for (const [path, ops] of Object.entries<any>(doc.paths)) {
      for (const [method, op] of Object.entries<any>(ops)) {
        expect(["get", "post", "put", "patch", "delete"]).toContain(method);
        expect(ids.has(op.operationId), op.operationId).toBe(false);
        ids.add(op.operationId);
        expect(op.responses["401"]).toBeTruthy();
        expect(op.security).toEqual([{ bearerAuth: [expect.any(String)] }]);
        for (const p of path.match(/\{(\w+)\}/g) ?? [])
          expect(op.parameters.some((x: any) => x.name === p.slice(1, -1) && x.in === "path")).toBe(
            true,
          );
      }
    }
    expect(doc.paths["/users"].get.parameters.map((p: any) => p.name)).toEqual(
      expect.arrayContaining(["limit", "cursor"]),
    );
    expect(doc.components.schemas.Error.required).toContain("request_id");
    expect(buildOpenApi().info.title).toBe("Magnet API");
    expect(JSON.stringify(doc)).not.toContain("—");
    // $refs resolve
    for (const m of JSON.stringify(doc).matchAll(/"\$ref":"#\/components\/schemas\/(\w+)"/g))
      expect(doc.components.schemas[m[1]]).toBeTruthy();
  });
});
