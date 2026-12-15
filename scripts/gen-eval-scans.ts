/**
 * Renders invented resumes to PNG pictures with Chrome (Playwright), as a stand-in for scans and phone photos. Output: tests/ai-evals/fixtures/scans/.
 * Run once; the pictures are committed. A second step (scripts/make-scan-variants.sh) makes JPEG, HEIC and image-only PDF copies with the ml container
 * and records the real magnet-ml /parse answers into scans.recorded.json. Needs: npx playwright install chromium (or Chrome), PW_CHANNEL=chrome.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import { expectedOf, makePersona, resumeLines, type Layout } from "../tests/helpers/resume-gen";

const OUT = join(import.meta.dirname, "../tests/ai-evals/fixtures/scans");
mkdirSync(OUT, { recursive: true });
const plan: {
  id: string;
  seed: number;
  idx: number;
  layout: Layout;
  tilt: number;
  font: string;
}[] = [
  ["classic", 0.0, "Georgia, serif"],
  ["pipe", 0.5, "Arial, sans-serif"],
  ["labelled", -0.6, "Times New Roman, serif"],
  ["messy", 0.8, "Verdana, sans-serif"],
  ["hindi", 0.0, "Arial, sans-serif"],
  ["hindi", -0.4, "Georgia, serif"],
  ["compact", 0.3, "Arial, sans-serif"],
  ["noisy", -0.2, "Georgia, serif"],
  ["classic", 1.1, "Courier New, monospace"],
  ["pipe", 0.0, "Georgia, serif"],
  ["fresher", 0.4, "Arial, sans-serif"],
  ["labelled", 0.0, "Arial, sans-serif"],
].map(([layout, tilt, font], i) => ({
  id: `scan${String(i + 1).padStart(2, "0")}`,
  seed: 900,
  idx: i,
  layout: layout as Layout,
  tilt: tilt as number,
  font: font as string,
}));

const browser = await chromium.launch({ channel: process.env.PW_CHANNEL || undefined });
const expected: Record<string, unknown> = {};
for (const p of plan) {
  const persona = makePersona(p.seed, p.idx);
  const lines = resumeLines(persona, p.layout, p.idx + 3);
  const html = `<!doctype html><meta charset="utf-8"><body style="margin:0;background:#f4f3ee"><div style="width:860px;margin:30px auto;padding:44px 52px;background:#fff;font:17px/1.45 ${p.font};color:#161616;transform:rotate(${p.tilt}deg);filter:contrast(0.92) blur(0.25px);box-shadow:0 0 18px #bbb">${lines
    .map(
      (l) =>
        `<div style="${l.kind === "name" ? "font-size:27px;font-weight:700" : l.kind === "heading" ? "font-weight:700;margin-top:8px;border-bottom:1px solid #999" : ""};min-height:1em">${l.text.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</div>`,
    )
    .join("")}</div>`;
  const page = await browser.newPage({
    viewport: { width: 960, height: 1250 },
    deviceScaleFactor: 1.6,
  });
  await page.setContent(html);
  await page.screenshot({ path: join(OUT, `${p.id}.png`), fullPage: true });
  await page.close();
  expected[p.id] = { layout: p.layout, ...expectedOf(persona) };
}
await browser.close();
writeFileSync(join(OUT, "expected.json"), JSON.stringify(expected, null, 1));
console.log(`wrote ${plan.length} pictures`);
