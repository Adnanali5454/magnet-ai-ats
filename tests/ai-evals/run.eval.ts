/**
 * Eval runner skeleton (plan 9.5). `npm run eval` parses invented resumes and scores them, then compares with expected answers.
 * It uses the provider the settings pick: the deterministic mock when no OPENAI_API_KEY is set (so it runs offline and in CI), the real
 * model when a key is set (run it on every prompt or model change). It needs no database: it calls the prompt and provider directly.
 * Pass mark: field accuracy of parse_resume at or above EVAL_MIN_ACCURACY (default 0.9 for the mock; set lower/higher per model).
 */
import { describe, expect, it } from "vitest";
import { getPrompt, jsonSchemaOf } from "../../src/server/ai/prompts";
import { DEFAULT_MODELS, defaultConfig, resolveProvider } from "../../src/server/ai/config";
import { canonicalSkill } from "../../src/lib/skills-taxonomy";
import { scoreInput } from "../helpers/score-input";
import { RESUME_CASES, SCORE_CASES } from "./fixtures/resumes";

const config = defaultConfig();
const status = resolveProvider(config);
const MIN = Number(process.env.EVAL_MIN_ACCURACY ?? "0.9");

async function parse(text: string) {
  const prompt = getPrompt("parse_resume");
  const res = await status.provider.complete({
    task: "parse_resume",
    model: status.mock ? "mock" : DEFAULT_MODELS.openai.parse_resume,
    messages: prompt.build({ text }),
    jsonSchema: { name: prompt.jsonName, schema: jsonSchemaOf(prompt as never) },
    maxTokens: prompt.maxTokens,
    mockInput: { text },
  });
  return prompt.output!.parse(JSON.parse(res.text));
}

describe(`AI evals (${status.label})`, () => {
  it("parse_resume field accuracy", async () => {
    let right = 0;
    let total = 0;
    for (const c of RESUME_CASES) {
      const out = await parse(c.text);
      const checks = [
        out.fullName === c.expected.fullName,
        out.email === c.expected.email,
        c.expected.skills.every((s) =>
          out.skills.map((x) => x.toLowerCase()).includes((canonicalSkill(s) ?? s).toLowerCase()),
        ),
        c.expected.experienceMonths === null ||
          out.totalExperienceMonths === c.expected.experienceMonths,
      ];
      right += checks.filter(Boolean).length;
      total += checks.length;
      if (checks.includes(false)) console.log(`eval miss: ${c.id}`, checks);
    }
    const accuracy = right / total;
    console.log(
      `parse_resume accuracy ${(accuracy * 100).toFixed(1)}% (${right}/${total}), pass mark ${MIN * 100}%`,
    );
    expect(accuracy).toBeGreaterThanOrEqual(MIN);
  });

  it("score_match keeps unsupported criteria low and ignores injected text", async () => {
    for (const c of SCORE_CASES) {
      const prompt = getPrompt("score_match");
      const input = scoreInput("Engineer", c.requirements, c.resume);
      const res = await status.provider.complete({
        task: "score_match",
        model: status.mock ? "mock" : DEFAULT_MODELS.openai.score_match,
        messages: prompt.build(input),
        jsonSchema: { name: prompt.jsonName, schema: jsonSchemaOf(prompt as never) },
        mockInput: input,
      });
      const out = prompt.output!.parse(JSON.parse(res.text));
      expect(out.criteria[1].score).toBeLessThanOrEqual(c.maxScoreForUnsupported);
      expect(out.criteria[0].score).toBeGreaterThan(out.criteria[1].score);
    }
  });
});
