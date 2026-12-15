import { getPrompt } from "../../src/server/ai/prompts";

/** Builds a score_match input from the older {criterion, weight} list some tests use. */
export function scoreInput(
  jobTitle: string,
  requirements: { criterion: string; weight: number }[],
  resumeText: string,
) {
  return getPrompt("score_match").input.parse({
    jobTitle,
    criteria: requirements.map((r, i) => ({
      key: `c${i + 1}`,
      label: r.criterion,
      weight: r.weight,
    })),
    resumeText,
  });
}
