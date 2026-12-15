/**
 * Throwaway databases for tests. Each suite (the folder under tests/) gets its own database magnet_test_<suite> on the same
 * Postgres server as development. Never point this at a shared or production server: the admin URL must be local and the name
 * must start with magnet_test_.
 */
import postgres from "postgres";

export const TEST_DB_PREFIX = "magnet_test_";

export function adminUrl(): string {
  return process.env.TEST_DATABASE_ADMIN_URL ?? "postgres://magnet:magnet@localhost:5433/postgres";
}

export function assertLocal(url: string) {
  const host = new URL(url).hostname;
  if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(host)) {
    throw new Error(
      `Refusing to run tests against a non-local database host (${host}). Tests only use the local docker Postgres.`,
    );
  }
}

export function testDbName(suite: string): string {
  if (!/^[a-z0-9_]+$/.test(suite)) throw new Error(`Bad suite name: ${suite}`);
  // MAGNET_TEST_PREFIX lets parallel worktrees run the same suites at the same time on their own databases (letters, digits, underscore)
  const extra = process.env.MAGNET_TEST_PREFIX ?? "";
  if (!/^[a-z0-9_]*$/.test(extra)) throw new Error("Bad MAGNET_TEST_PREFIX");
  return `${TEST_DB_PREFIX}${extra}${suite}`;
}

export function testDbUrl(suite: string): string {
  const u = new URL(adminUrl());
  u.pathname = `/${testDbName(suite)}`;
  return u.toString();
}

/** CREATE DATABASE if missing. */
export async function ensureTestDatabase(suite: string) {
  assertLocal(adminUrl());
  const name = testDbName(suite);
  const admin = postgres(adminUrl(), { max: 1, onnotice: () => {} });
  try {
    const rows = await admin`select 1 from pg_database where datname = ${name}`;
    if (rows.length === 0) await admin.unsafe(`create database "${name}"`);
  } finally {
    await admin.end();
  }
}
