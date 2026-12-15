import { describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import {
  auditLog,
  roles,
  settings,
  users,
  workspaces,
  aiCalls,
  connectors,
  connectorCredentials,
} from "../../src/server/db/schema";
import {
  bootstrap,
  rolesOfUser,
  setUserRoles,
  upsertUser,
} from "../../src/server/services/bootstrap";
import { writeAudit } from "../../src/server/services/audit";
import { getSetting, setSetting } from "../../src/server/services/settings";
import { decryptText, encryptText, isEncrypted } from "../../src/server/security/crypto";
import { DEMO_USERS } from "../../src/server/services/demo-data";

const t = setupTestDb("db");

describe("database foundation", () => {
  it("runs the migrations on a throwaway database with pgvector enabled", async () => {
    expect(new URL(t.url).pathname).toBe(`/magnet_test_${process.env.MAGNET_TEST_PREFIX ?? ""}db`);
    const ext = await t.sql`select extname from pg_extension where extname = 'vector'`;
    expect(ext).toHaveLength(1);
    const tables =
      await t.sql`select table_name from information_schema.tables where table_schema = 'public'`;
    const names = tables.map((r) => r.table_name);
    for (const n of [
      "workspaces",
      "users",
      "roles",
      "user_roles",
      "audit_log",
      "settings",
      "connectors",
      "connector_credentials",
      "ai_calls",
    ]) {
      expect(names).toContain(n);
    }
  });

  it("every table has a uuid id, created_at and updated_at", async () => {
    const cols = await t.sql`
      select table_name, array_agg(column_name::text) as cols
      from information_schema.columns where table_schema = 'public' and table_name <> '__drizzle_migrations' group by table_name`;
    expect(cols.length).toBeGreaterThanOrEqual(9);
    // transcript_segments are append-only rows (one per spoken segment): they carry an id but no updated_at
    const appendOnly = new Set(["transcript_segments"]);
    for (const r of cols) {
      expect(r.cols, r.table_name).toEqual(
        expect.arrayContaining(
          appendOnly.has(r.table_name) ? ["id"] : ["id", "created_at", "updated_at"],
        ),
      );
    }
    const idTypes =
      await t.sql`select distinct data_type from information_schema.columns where table_schema = 'public' and column_name = 'id'`;
    expect(idTypes.map((r) => r.data_type)).toEqual(["uuid"]);
  });

  it("seeds the Internal workspace and the seven roles, and bootstrap is idempotent", async () => {
    await bootstrap(t.db);
    await bootstrap(t.db);
    const ws = await t.db.select().from(workspaces);
    expect(ws).toHaveLength(1);
    expect(ws[0]).toMatchObject({ slug: "internal", name: "Internal", kind: "internal" });
    expect(await t.db.select().from(roles)).toHaveLength(7);
  });

  it("maps users by email (case insensitive) and replaces roles", async () => {
    const u = await upsertUser(t.db, { email: "Asha.Admin@Example.test", name: "Asha Admin" });
    expect(u.email).toBe("asha.admin@example.test");
    const again = await upsertUser(t.db, { email: "asha.admin@example.test", name: "Asha A" });
    expect(again.id).toBe(u.id);
    expect(u.entraObjectId).toBeNull();
    await setUserRoles(t.db, t.workspaceId, u.id, ["recruiter", "interviewer"]);
    expect((await rolesOfUser(t.db, t.workspaceId, u.id)).sort()).toEqual([
      "interviewer",
      "recruiter",
    ]);
    await setUserRoles(t.db, t.workspaceId, u.id, ["magnet_admin"]);
    expect(await rolesOfUser(t.db, t.workspaceId, u.id)).toEqual(["magnet_admin"]);
  });

  it("demo users are invented example.test addresses", () => {
    for (const d of DEMO_USERS) expect(d.email).toMatch(/@example\.test$/);
  });

  it("stores secret settings encrypted and reads them back decrypted", async () => {
    await setSetting(t.db, t.workspaceId, "smtp.password", "hunter2-not-real", { secret: true });
    await setSetting(t.db, t.workspaceId, "brand.name", "Magnet");
    const [raw] = await t.db.select().from(settings).where(eq(settings.key, "smtp.password"));
    expect(raw.isSecret).toBe(true);
    expect(isEncrypted(raw.value)).toBe(true);
    expect(raw.value).not.toContain("hunter2");
    expect(await getSetting(t.db, t.workspaceId, "smtp.password")).toBe("hunter2-not-real");
    expect(await getSetting(t.db, t.workspaceId, "brand.name")).toBe("Magnet");
    expect(await getSetting(t.db, t.workspaceId, "missing")).toBeNull();
    await setSetting(t.db, t.workspaceId, "brand.name", "Magnet 2");
    expect(await getSetting(t.db, t.workspaceId, "brand.name")).toBe("Magnet 2");
  });

  it("writes audit rows with secrets redacted", async () => {
    await writeAudit(t.db, {
      workspaceId: t.workspaceId,
      actorLabel: "system",
      action: "connector.updated",
      entityType: "connector",
      entityId: "c1",
      before: { enabled: false },
      after: { enabled: true, api_key: "should-not-be-stored" },
      ip: "127.0.0.1",
    });
    const [row] = await t.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "connector.updated"));
    expect(row.after).toEqual({ enabled: true, api_key: "[redacted]" });
    expect(row.ip).toBe("127.0.0.1");
    expect(JSON.stringify(row)).not.toContain("should-not-be-stored");
  });

  it("connector credentials and AI call tables accept rows", async () => {
    const [c] = await t.db
      .insert(connectors)
      .values({ workspaceId: t.workspaceId, type: "hris", name: "HRIS" })
      .returning();
    await t.db.insert(connectorCredentials).values({
      connectorId: c.id,
      key: "token",
      valueEncrypted: encryptText("tok", `cred:${c.id}:token`),
    });
    const [cred] = await t.db.select().from(connectorCredentials);
    expect(decryptText(cred.valueEncrypted, `cred:${c.id}:token`)).toBe("tok");
    await t.db.insert(aiCalls).values({
      task: "score",
      provider: "openai",
      model: "test-model",
      inputTokens: 10,
      outputTokens: 5,
      costUsd: "0.000123",
      latencyMs: 80,
      cacheHit: true,
    });
    const [call] = await t.db.select().from(aiCalls);
    expect(call.cacheHit).toBe(true);
    expect(call.costUsd).toBe("0.000123");
  });

  it("updated_at moves on update", async () => {
    const [u] = await t.db.select().from(users).where(eq(users.email, "asha.admin@example.test"));
    await new Promise((r) => setTimeout(r, 15));
    await t.db.update(users).set({ name: "Asha Renamed" }).where(eq(users.id, u.id));
    const [after] = await t.db.select().from(users).where(eq(users.id, u.id));
    expect(after.updatedAt.getTime()).toBeGreaterThan(u.updatedAt.getTime());
    await t.db.execute(sql`select 1`);
  });
});
