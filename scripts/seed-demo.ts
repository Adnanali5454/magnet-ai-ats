/** npm run seed:demo: invented users and roles for local development. Refuses production. Safe to run again. */
import { ensureEnvFile } from "./env-file";
ensureEnvFile();

if (process.env.NODE_ENV === "production") {
  console.error("seed-demo refuses to run with NODE_ENV=production.");
  process.exit(1);
}

const { createDb } = await import("../src/server/db/client");
const { runMigrations } = await import("../src/server/db/migrate");
const { databaseUrl } = await import("../src/server/env");
const { bootstrap, setUserRoles, upsertUser } = await import("../src/server/services/bootstrap");
const { DEMO_USERS } = await import("../src/server/services/demo-data");

const { db, sql } = createDb(databaseUrl(), 1);
await runMigrations(db);
const ws = await bootstrap(db);
for (const d of DEMO_USERS) {
  const u = await upsertUser(db, { email: d.email, name: d.name });
  await setUserRoles(db, ws.id, u.id, d.roles);
}
const { seedAtsDemo } = await import("../src/server/services/demo-ats");
const demo = await seedAtsDemo(db, ws.id);
const { seedSearchAskDemo } = await import("../src/server/services/demo-search");
const extras = await seedSearchAskDemo(db, ws.id);
await sql.end();
if (!demo.skipped)
  console.log(
    `Seeded ${demo.jobs} jobs, ${demo.candidates} candidates and ${demo.applications} applications.`,
  );
if (!extras.skipped)
  console.log(
    `Search and Ask Magnet demo: ${extras.embedded} search vectors, ${extras.aiCalls} invented AI calls for the usage page.`,
  );
console.log(
  `Seeded ${DEMO_USERS.length} invented users (example.test addresses). Sign in with the dev login on /auth.`,
);
