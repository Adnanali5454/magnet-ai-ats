/**
 * Light vs heavy magnet-ml parsing accuracy on the intake fixtures (name, email, phone, experience entries).
 * Input: output of `python ml/bench/bench.py record` for each container, saved as .eval-results/ml-recorded-light.json and
 * ml-recorded-heavy.json (see docs/ML.md). Set ML_A / ML_B to compare other recordings (for example `docling`, recorded with --mode heavy). Skipped when those files are missing. Extraction is the Mock AI (rule based), same as intake.eval.ts.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { getPrompt } from "../../src/server/ai/prompts";
import type { ParsedResume } from "../../src/server/ai/prompts";
import { MockProvider } from "../../src/server/ai/providers/mock";
import { assessDocument } from "../../src/server/intake/security";
import { normaliseProfile } from "../../src/server/intake/profile";
import { expectedOf, makePersona } from "../helpers/resume-gen";
import { scoreOne, summarise, type Expected } from "../helpers/eval-metrics";

const FX = join(__dirname, "fixtures");
const OUT = join(__dirname, "../../.eval-results");
const mock = new MockProvider();

type Rec = Record<
  string,
  { text: string; hidden?: never; metadata?: never; parser?: string; error?: string }
>;

async function extract(r: Rec[string], ocr: boolean): Promise<ParsedResume> {
  const a = assessDocument({ text: r.text ?? "", hidden: r.hidden, metadata: r.metadata });
  const prompt = getPrompt("parse_resume");
  const res = await mock.complete({
    task: "parse_resume",
    model: "mock",
    messages: prompt.build({ text: a.modelText }),
    mockInput: { text: a.modelText },
  });
  const p = normaliseProfile(prompt.output!.parse(JSON.parse(res.text)));
  if (ocr) {
    p.fieldConfidence.email = Math.min(p.fieldConfidence.email, 0.65);
    p.fieldConfidence.phone = Math.min(p.fieldConfidence.phone, 0.8);
  }
  return p;
}

async function score(rec: Rec) {
  const iexp = JSON.parse(readFileSync(join(FX, "intake/expected.json"), "utf8")) as Record<
    string,
    Expected & { layout: string }
  >;
  const sexp = JSON.parse(readFileSync(join(FX, "scans/expected.json"), "utf8")) as Record<
    string,
    Expected & { layout: string }
  >;
  sexp["legacy"] = { layout: "classic", ...expectedOf(makePersona(901, 1)) };
  const rows: { group: string; id: string; s: ReturnType<typeof scoreOne>; parser?: string }[] = [];
  for (const [file, e] of Object.entries(iexp)) {
    const r = rec[`intake/${file}`];
    if (!r) continue;
    rows.push({
      group: "files",
      id: file,
      s: scoreOne(await extract(r, false), e),
      parser: r.parser,
    });
  }
  for (const key of Object.keys(sexp)) {
    // scan01 to scan03 exist as png (clean source) and as jpg, heic, pdf (what was actually parsed): prefer the latter
    const cands = Object.keys(rec).filter((k) => k.startsWith(`scans/${key}.`));
    const pick = cands.find((k) => !k.endsWith(".png")) ?? cands[0];
    if (!pick) continue;
    rows.push({
      group: "scans",
      id: pick,
      s: scoreOne(await extract(rec[pick], !pick.endsWith(".doc")), sexp[key]),
      parser: rec[pick].parser,
    });
  }
  const by = (g?: string) => summarise(rows.filter((r) => !g || r.group === g).map((r) => r.s));
  return { all: by(), files: by("files"), scans: by("scans"), rows };
}

describe("light vs heavy parsing accuracy", () => {
  const A = process.env.ML_A ?? "light";
  const B = process.env.ML_B ?? "heavy";
  const light = join(OUT, `ml-recorded-${A}.json`);
  const heavy = join(OUT, `ml-recorded-${B}.json`);
  it.runIf(existsSync(light) && existsSync(heavy))("compares the two recordings", async () => {
    const L = await score(JSON.parse(readFileSync(light, "utf8")));
    const H = await score(JSON.parse(readFileSync(heavy, "utf8")));
    const diff = L.rows
      .map((l, i) => ({
        id: l.id,
        light: l.s,
        heavy: H.rows[i]?.s,
        lp: l.parser,
        hp: H.rows[i]?.parser,
      }))
      .filter((d) => d.heavy && JSON.stringify(d.light) !== JSON.stringify(d.heavy))
      .map((d) => ({ id: d.id, lp: d.lp, hp: d.hp, light: d.light.all3, heavy: d.heavy!.all3 }));
    const res = {
      light: { all: L.all, files: L.files, scans: L.scans },
      heavy: { all: H.all, files: H.files, scans: H.scans },
      differing: diff,
    };
    writeFileSync(join(OUT, `ml-compare-${A}-vs-${B}.json`), JSON.stringify(res, null, 1));
    console.log(JSON.stringify(res, null, 1));
    expect(H.all.resumes).toBeGreaterThan(0);
  });
});
