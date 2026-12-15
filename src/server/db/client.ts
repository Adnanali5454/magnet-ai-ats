import postgres from "postgres";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import * as schema from "./schema";
import { databaseUrl } from "../env";

export type Db = PostgresJsDatabase<typeof schema>;

export function createDb(url: string, max = 10): { db: Db; sql: postgres.Sql } {
  const sql = postgres(url, { max, onnotice: () => {} });
  return { db: drizzle(sql, { schema }), sql };
}

let shared: { db: Db; sql: postgres.Sql } | undefined;

/** The shared app connection pool (created on first use from DATABASE_URL). */
export function getDb(): Db {
  shared ??= createDb(databaseUrl());
  return shared.db;
}

export function getSql(): postgres.Sql {
  shared ??= createDb(databaseUrl());
  return shared.sql;
}

export async function closeDb() {
  await shared?.sql.end({ timeout: 2 });
  shared = undefined;
}

export { schema };
