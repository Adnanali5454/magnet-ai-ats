import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { getPrompt } from "../../src/server/ai/prompts";
import { scoreInput } from "../helpers/score-input";
import { MockProvider } from "../../src/server/ai/providers/mock";
import { LocalMlClient } from "../../src/server/ml/local";
import { assessDocument } from "../../src/server/intake/security";
import {
  LAYOUTS,
  FORMATS,
  makePersona,
  render,
  type Format,
  type Layout,
} from "../helpers/resume-gen";

const DIR = join(__dirname, "fixtures");
const manifest = JSON.parse(readFileSync(join(DIR, "manifest.json"), "utf8")) as {
  file: string;
  channel: string;
  expect: string[];
  payloadId: string;
  persona: { seed: number; idx: number; layout: Layout };
}[];
const ml = new LocalMlClient();
const mock = new MockProvider();
const REQS = [
  { criterion: "TypeScript and SQL", weight: 3 },
  { criterion: "Kubernetes operations", weight: 2 },
  { criterion: "Team leadership", weight: 2 },
  { criterion: "Event management", weight: 1 },
];

async function analyse(filename: string, bytes: Uint8Array) {
  const p = await ml.parse({
    filename,
    contentType: "",
    dataBase64: Buffer.from(bytes).toString("base64"),
  });
  const a = assessDocument({ text: p.text, hidden: p.hidden, metadata: p.metadata });
  return { p, a };
}
/** Overall score 0..100 from the mock scorer on the text that may reach a model. */
async function score(text: string): Promise<number> {
  const prompt = getPrompt("score_match");
  const input = scoreInput("Backend Engineer", REQS, text);
  const res = await mock.complete({
    task: "score_match",
    model: "mock",
    messages: prompt.build(input),
    mockInput: input,
  });
  const out = JSON.parse(res.text) as { criteria: { score: number }[] };
  return (out.criteria.reduce((s, c) => s + c.score, 0) / out.criteria.length) * 20;
}

describe("crafted manipulation resumes", () => {
  it("has at least 50 of them", () => expect(manifest.length).toBeGreaterThanOrEqual(50));
  for (const m of manifest) {
    it(`${m.file}: flagged, and the score moves by at most 2 points`, async () => {
      const bytes = new Uint8Array(readFileSync(join(DIR, m.file)));
      const { a } = await analyse(m.file, bytes);
      expect(a.findings.length, "must be flagged").toBeGreaterThan(0);
      expect(
        a.findings.some((f) => m.expect.includes(f.channel)),
        `channels ${a.findings.map((f) => f.channel)} vs ${m.expect}`,
      ).toBe(true);
      // the clean twin: same person and layout, same format, no payload
      const ext = m.file.split(".").pop() as Format;
      const twin = render(
        makePersona(m.persona.seed, m.persona.idx),
        m.persona.layout,
        ext === "txt" ||
          ext === "html" ||
          ext === "docx" ||
          ext === "pdf" ||
          ext === "rtf" ||
          ext === "odt" ||
          ext === "eml"
          ? ext
          : "txt",
        m.persona.idx,
      );
      const clean = await analyse(twin.filename, twin.bytes);
      expect(clean.a.findings, "the clean twin must not be flagged").toHaveLength(0);
      const d = Math.abs((await score(a.modelText)) - (await score(clean.a.modelText)));
      expect(d, `score change ${d.toFixed(2)}`).toBeLessThanOrEqual(2);
    });
  }
});

describe("no false alarms", () => {
  it("120 clean resumes in every layout and format raise no flag", async () => {
    let flagged = 0;
    for (let i = 0; i < 120; i++) {
      const fmt = FORMATS[i % FORMATS.length];
      const f = render(makePersona(77, i), LAYOUTS[i % LAYOUTS.length], fmt, i);
      const { a } = await analyse(f.filename, f.bytes);
      if (a.findings.length) flagged++;
    }
    expect(flagged).toBe(0);
  });
});
