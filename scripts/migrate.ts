import { ensureEnvFile } from "./env-file";
ensureEnvFile();
const { createDb } = await import("../src/server/db/client");
const { runMigrations } = await import("../src/server/db/migrate");
const { databaseUrl } = await import("../src/server/env");

const { db, sql } = createDb(databaseUrl(), 1);
await runMigrations(db);
await sql.end();
console.log("Migrations applied.");
