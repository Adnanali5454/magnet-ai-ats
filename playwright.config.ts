import { defineConfig } from "@playwright/test";

// Runs against the dev server on port 4100 (started automatically unless one is already running).
// Needs the local database: docker compose up -d && npm run setup
export default defineConfig({
  testDir: "./e2e",
  timeout: 60_000,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:4100",
    trace: "retain-on-failure",
    // PW_CHANNEL=chrome uses the installed Google Chrome instead of the downloaded Chromium
    channel: process.env.PW_CHANNEL || undefined,
  },
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        command: "npm run dev",
        url: "http://localhost:4100/api/health",
        reuseExistingServer: true,
        timeout: 120_000,
        env: {
          MAGNET_DEV_LOGIN: "on",
          // E2E_STANDIN=on points the server at the local HRIS stand-in (scripts/fake-hris-bridge.ts, port 4199)
          ...(process.env.E2E_STANDIN === "on"
            ? {
                HRIS_URL: "http://127.0.0.1:4199",
                HRIS_BRIDGE_KEY: "fake-key",
                HRIS_BRIDGE_SECRET: "fake-secret",
                HRIS_WEBHOOK_SECRET: "whsec_dGVzdC1zZWNyZXQtZm9yLXRoZS1zdGFuZC1pbg==",
              }
            : {}),
        },
      },
});
