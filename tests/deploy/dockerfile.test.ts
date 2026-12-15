import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/** The runtime image only copies some folders. Any source file that imports a file outside src/ must have it copied too (it broke the first real deploy test). */
function walk(dir: string, out: string[] = []) {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(n)) out.push(p);
  }
  return out;
}

describe("Dockerfile runtime copy list", () => {
  const dockerfile = readFileSync("Dockerfile", "utf8");
  it("copies every file that src imports from outside src", () => {
    const missing: string[] = [];
    for (const f of walk("src")) {
      for (const m of readFileSync(f, "utf8").matchAll(/from "(\.{1,2}\/[^"]+)"/g)) {
        const target = resolve(join(f, ".."), m[1]);
        const rel = target.slice(resolve(".").length + 1);
        if (rel.startsWith("src/") || rel.startsWith("src")) continue;
        if (!dockerfile.includes(rel)) missing.push(`${f} imports ${rel}`);
      }
    }
    expect(missing).toEqual([]);
  });
  it("creates the writable files folder for the node user", () => {
    expect(dockerfile).toMatch(/mkdir -p \/data\/files && chown node:node \/data\/files/);
  });
});
