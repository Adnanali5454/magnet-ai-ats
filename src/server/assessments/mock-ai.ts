/**
 * Offline stand-ins for the two assessment AI tasks (no key, no network). They behave like a cautious model: a criterion only scores when a
 * keyword from it is found in the answer, the evidence is a quote from the answer, and nothing is ever decided. Deterministic.
 * Labelled "Mock AI (no key set)" in the UI by the gateway.
 */
import type { GradeAnswerInput, QuestionDraftInput } from "./prompts";

const STOP = new Set([
  "the",
  "and",
  "for",
  "with",
  "that",
  "this",
  "from",
  "into",
  "are",
  "was",
  "will",
  "have",
  "has",
  "your",
  "about",
  "what",
  "how",
  "why",
  "when",
  "does",
  "should",
  "would",
  "could",
]);
const words = (t: string) =>
  (t.toLowerCase().match(/[a-z0-9+#]{3,}/g) ?? []).filter((w) => !STOP.has(w));

export function mockGradeAnswer(i: GradeAnswerInput) {
  const answer = i.answerText;
  const sentences = answer.split(/(?<=[.!?\n])\s+/).filter((s) => s.trim());
  const have = new Set(words(answer));
  const criteria = i.rubric.map((r) => {
    const keys = [...new Set(words(`${r.label} ${r.description}`))];
    const hit = keys.filter((k) => have.has(k));
    const share = keys.length ? hit.length / keys.length : 0;
    const quote = hit.length
      ? (sentences.find((s) => hit.some((k) => s.toLowerCase().includes(k))) ?? "")
          .trim()
          .slice(0, 160)
      : "";
    // only a described point earns credit; a longer, specific answer earns a little more
    const score = quote ? Math.min(1, Math.round((0.35 + share * 0.65) * 100) / 100) : 0;
    return {
      key: r.key,
      score,
      evidence: quote ? [quote] : [],
      note: quote ? "Mentioned in the answer." : "Not found in the answer.",
    };
  });
  const got = criteria.filter((c) => c.score > 0).length;
  return {
    criteria,
    summary: `${got} of ${criteria.length} rubric points found in the answer. A person should read it before using this score.`,
    confidence: answer.trim().split(/\s+/).length < 15 ? 0.3 : 0.55,
  };
}

export function mockQuestionDraft(i: QuestionDraftInput) {
  const crit = i.criteria.length
    ? i.criteria
    : [{ label: "Core skill", description: "", keywords: [] as string[] }];
  const types = (i.types?.length ? i.types : ["mcq_single"]) as string[];
  const questions = Array.from({ length: i.count ?? 5 }, (_, n) => {
    const c = crit[n % crit.length];
    const type = types[n % types.length];
    const kw = (c.keywords?.[0] ?? c.label).toString();
    const choice = type === "mcq_single" || type === "mcq_multiple";
    return {
      type: type as "mcq_single",
      title: `${c.label}: question ${n + 1}`,
      prompt: choice
        ? `Which of these shows good practice in ${c.label.toLowerCase()} for a ${i.jobTitle}?`
        : `Describe how you would use ${kw} in your work as a ${i.jobTitle}. Give a real example.`,
      options: choice
        ? [
            { text: `Plan the work around ${kw} and check results`, correct: true },
            { text: `Skip ${kw} unless someone asks`, correct: false },
            { text: `Leave ${kw} to the last day`, correct: false },
            { text: `Ignore feedback about ${kw}`, correct: false },
          ]
        : [],
      rubric: choice
        ? []
        : [
            { label: `Explains ${kw}`, points: 5, description: `explains ${kw} clearly` },
            { label: "Gives a real example", points: 5, description: "example result outcome" },
          ],
      tags: [c.label.toLowerCase().slice(0, 30)],
      difficulty: (["easy", "medium", "hard"].includes(i.difficulty ?? "")
        ? i.difficulty
        : "medium") as "medium",
      explanation: `Tests: ${c.label}.`,
    };
  });
  return { questions };
}
