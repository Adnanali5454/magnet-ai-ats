/** Local helper: create .env from .env.example with freshly generated dev secrets if there is no .env yet, then load it. */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

export function ensureEnvFile(path = ".env", examplePath = ".env.example") {
  // In a container or on a server the environment is already complete: never invent secrets there.
  if (!existsSync(path) && !process.env.DATABASE_URL) {
    let text = readFileSync(examplePath, "utf8");
    text = text.replace(
      /^APP_ENCRYPTION_KEY=.*$/m,
      `APP_ENCRYPTION_KEY=${randomBytes(32).toString("base64")}`,
    );
    text = text.replace(
      /^SESSION_SECRET=.*$/m,
      `SESSION_SECRET=${randomBytes(32).toString("base64")}`,
    );
    writeFileSync(path, text, { mode: 0o600 });
    console.log("Created .env with new local development secrets (git-ignored).");
  }
  if (existsSync(path)) process.loadEnvFile(path);
}
