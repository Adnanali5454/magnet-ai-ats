import { afterAll, beforeAll } from "vitest";
import { createDb, type Db } from "../../src/server/db/client";
import { runMigrations } from "../../src/server/db/migrate";
import { bootstrap } from "../../src/server/services/bootstrap";
import { assertLocal, ensureTestDatabase, testDbUrl } from "./test-db";
import postgres from "postgres";

export interface TestDb {
  db: Db;
  sql: postgres.Sql;
  workspaceId: string;
  url: string;
}

/**
 * Call at the top of a test file. Resets the suite database (drop schema, migrate, seed roles and the Internal workspace) before
 * the tests and points DATABASE_URL at it so app code under test uses it too. The suite is the folder name under tests/.
 */
export function setupTestDb(suite: string): TestDb {
  const state = {} as TestDb;
  beforeAll(async () => {
    const url = testDbUrl(suite);
    assertLocal(url);
    await ensureTestDatabase(suite);
    process.env.DATABASE_URL = url;
    const { db, sql } = createDb(url, 4);
    await sql.unsafe(
      "drop schema if exists public cascade; drop schema if exists drizzle cascade; create schema public;",
    );
    await runMigrations(db);
    const ws = await bootstrap(db);
    Object.assign(state, { db, sql, workspaceId: ws.id, url });
  });
  afterAll(async () => {
    const { closeDb } = await import("../../src/server/db/client");
    await closeDb();
    await state.sql?.end({ timeout: 2 });
  });
  return state;
}
