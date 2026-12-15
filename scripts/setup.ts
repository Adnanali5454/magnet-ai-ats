/** npm run setup: create .env if missing, apply migrations, seed the roles and the Internal workspace. Idempotent. */
import { ensureEnvFile } from "./env-file";
ensureEnvFile();
const { createDb } = await import("../src/server/db/client");
const { runMigrations } = await import("../src/server/db/migrate");
const { databaseUrl } = await import("../src/server/env");
const { bootstrap } = await import("../src/server/services/bootstrap");

const { db, sql } = createDb(databaseUrl(), 1);
await runMigrations(db);
const ws = await bootstrap(db);
await sql.end();
console.log(
  `Ready. Workspace "${ws.name}" and the seven roles exist. Start the app with: npm run dev (http://localhost:4100)`,
);
