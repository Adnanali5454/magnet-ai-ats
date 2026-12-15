import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

describe("deploy/init-env.sh", () => {
  const out = join(mkdtempSync(join(tmpdir(), "magnet-env-")), ".env");
  it("writes a private production .env with fresh secrets and no development sign-in", () => {
    execFileSync("deploy/init-env.sh", ["--out", out, "--app-url", "https://magnet.example.test/"]);
    const text = readFileSync(out, "utf8");
    expect(statSync(out).mode & 0o777).toBe(0o600);
    const get = (k: string) => new RegExp(`^${k}=(.*)$`, "m").exec(text)?.[1] ?? "";
    expect(get("APP_URL")).toBe("https://magnet.example.test");
    expect(get("MAGNET_DEV_LOGIN")).toBe("off");
    expect(get("DB_PASSWORD")).toMatch(/^[0-9a-f]{48}$/);
    expect(Buffer.from(get("APP_ENCRYPTION_KEY"), "base64").length).toBe(32);
    expect(Buffer.from(get("BLIND_INDEX_KEY"), "base64").length).toBe(32);
    expect(get("APP_ENCRYPTION_KEY")).not.toBe(get("SESSION_SECRET"));
    expect(text).not.toMatch(/^[A-Z_]+=@@/m);
  });
  it("refuses to overwrite an existing file", () => {
    const r = spawnSync("deploy/init-env.sh", ["--out", out]);
    expect(r.status).not.toBe(0);
  });
});
