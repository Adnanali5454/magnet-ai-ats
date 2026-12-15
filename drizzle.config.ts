import { defineConfig } from "drizzle-kit";

// Schema lives in src/server/db/schema/*.ts; migrations are committed under drizzle/.
//   npm run db:generate   generate a migration after changing the schema
//   npm run db:migrate    apply migrations to DATABASE_URL (npm run setup does this too)
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/server/db/schema/index.ts",
  out: "./drizzle",
  dbCredentials: { url: process.env.DATABASE_URL ?? "" },
  strict: true,
});
