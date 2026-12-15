/** npm run seed:perf: one job with 2,000 invented cards for the pipeline speed check. Dev only; refuses production. */
import { ensureEnvFile } from "./env-file";
ensureEnvFile();

if (process.env.NODE_ENV === "production") {
  console.error("seed-perf refuses to run with NODE_ENV=production.");
  process.exit(1);
}
const { createDb } = await import("../src/server/db/client");
const { databaseUrl } = await import("../src/server/env");
const { rolesOfUser, bootstrap } = await import("../src/server/services/bootstrap");
const { seedPerfPipeline } = await import("../src/server/services/demo-ats");
const { users } = await import("../src/server/db/schema");
const { eq } = await import("drizzle-orm");

const { db, sql } = createDb(databaseUrl(), 2);
const ws = await bootstrap(db);
const email = "rohan.recruiter@example.test";
const [u] = await db.select().from(users).where(eq(users.email, email));
if (!u) {
  console.error("Run npm run seed:demo first.");
  process.exit(1);
}
const actor = {
  db,
  workspaceId: ws.id,
  userId: u.id,
  email,
  name: u.name,
  roles: await rolesOfUser(db, ws.id, u.id),
  label: email,
};
const r = await seedPerfPipeline(db, ws.id, actor, Number(process.argv[2] ?? 2000));
console.log(`Perf job ${r.jobId} with ${r.cards} cards.`);
await sql.end();
