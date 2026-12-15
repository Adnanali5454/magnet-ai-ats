/** Prints a signed session cookie value for a seeded user (dev and e2e only). For checks against a production build where the dev sign-in is off. */
import { ensureEnvFile } from "./env-file";
ensureEnvFile();
if (process.env.NODE_ENV === "production") {
  console.error("Refusing to run with NODE_ENV=production.");
  process.exit(1);
}
const { createDb } = await import("../src/server/db/client");
const { databaseUrl } = await import("../src/server/env");
const { createSessionToken } = await import("../src/server/security/session");
const { users } = await import("../src/server/db/schema");
const { eq } = await import("drizzle-orm");
const email = process.argv[2] ?? "asha.admin@example.test";
const { db, sql } = createDb(databaseUrl(), 1);
const [u] = await db.select().from(users).where(eq(users.email, email));
if (!u) {
  console.error(`No user ${email}. Run npm run seed:demo first.`);
  process.exit(1);
}
console.log(createSessionToken(u.id));
await sql.end();
