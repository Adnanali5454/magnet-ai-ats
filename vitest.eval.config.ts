import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

/** `npm run eval`: only tests/ai-evals/*.eval.ts, no database. */
export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: { environment: "node", include: ["tests/ai-evals/**/*.eval.ts"], testTimeout: 120_000 },
});
