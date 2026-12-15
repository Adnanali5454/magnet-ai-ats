/**
 * The questions of a pre-screen: 5 to 8, short, about the job and nothing else. They come from the job and its approved rubric, or a person writes
 * them. A question that touches a protected attribute (age, gender, marital status, religion, caste, health, family, photo ...) is refused, in the
 * generator and for questions a person types, using the same word list as the rubric check.
 */
import { z } from "zod";
import { PROTECTED_RX } from "../screening/rubric";
import { E } from "../ats/ctx";

export const QUESTION_KINDS = ["text", "yes_no", "number"] as const;
export const PrescreenQuestion = z.object({
  text: z.string().trim().min(8).max(300),
  kind: z.enum(QUESTION_KINDS).default("text"),
});
export type PrescreenQuestion = z.infer<typeof PrescreenQuestion>;
export interface StoredQuestion extends PrescreenQuestion {
  id: string;
}

export function assertSafeQuestions(qs: { text: string }[]) {
  if (qs.length < 5 || qs.length > 8) throw E.invalid("A pre-screen has 5 to 8 questions");
  for (const q of qs)
    if (PROTECTED_RX.test(q.text))
      throw E.invalid(
        "A question touches something we do not ask about (age, gender, marital status, religion, caste, health, family or looks). Reword it around the job.",
      );
}

export interface QuestionSource {
  title: string;
  locations: string[];
  skillsMust: string[];
  rubric: string[];
  noticeMatters: boolean;
}

/** Pure and deterministic: the same job gives the same questions. */
export function defaultQuestions(src: QuestionSource): PrescreenQuestion[] {
  const out: PrescreenQuestion[] = [];
  const place = src.locations.filter(Boolean)[0];
  out.push({
    text: place
      ? `Are you able to work from ${place} for this role? Please say yes or no, and where you are based now.`
      : `Where are you based now, and are you able to work from the location of this role?`,
    kind: "text",
  });
  out.push({
    text: `How many months of work or project experience do you have that relates to ${src.title}? A number is fine.`,
    kind: "number",
  });
  const skills = src.skillsMust.slice(0, 3);
  for (const s of skills)
    out.push({
      text: `Tell us about one piece of work where you used ${s}. What did you do and what was the result?`,
      kind: "text",
    });
  for (const c of src.rubric) {
    if (out.length >= 6) break;
    out.push({
      text: `Give one example that shows your strength in: ${c}.`,
      kind: "text",
    });
  }
  if (src.noticeMatters || out.length < 5)
    out.push({
      text: "When could you start, if we offered you the role? Tell us your notice period in days if you are working.",
      kind: "text",
    });
  out.push({ text: `Why do you want this ${src.title} role?`, kind: "text" });
  const safe = out.filter((q) => !PROTECTED_RX.test(q.text));
  while (safe.length < 5)
    safe.push({
      text: "Is there anything about your experience that you want us to know?",
      kind: "text",
    });
  return safe.slice(0, 8);
}
