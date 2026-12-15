/**
 * Creates the throwaway test databases once per run (CREATE DATABASE IF MISSING): one per folder under tests/, named
 * magnet_test_<suite>, on the local docker Postgres. Each suite resets its own database (tests/helpers/use-test-db.ts).
 */
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { ensureTestDatabase } from "./helpers/test-db";

export default async function setup() {
  const root = new URL(".", import.meta.url).pathname;
  const suites = readdirSync(root).filter(
    (n) => n !== "helpers" && /^[a-z0-9_]+$/.test(n) && statSync(join(root, n)).isDirectory(),
  );
  for (const s of suites) await ensureTestDatabase(s);
}
