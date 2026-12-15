/**
 * Knock-out rules (plan 7.7): location, notice period, work authorisation, minimum experience, a specific skill, and the job's form
 * questions that carry an expected answer. Evaluated from structured facts, never by a model, so the result is exact and explainable:
 * pass, fail or unknown (a missing fact is unknown, never a fail). A fail is a flag for a person; nothing here changes a stage.
 */
import type { KnockoutResult, RubricKnockout } from "@/lib/screening";

export interface KnockoutFacts {
  city: string | null;
  totalExperienceMonths: number | null;
  noticePeriodDays: number | null;
  skills: string[];
  answers: { question: string; answer: string }[];
  /** resume text (redacted): used only to look for an explicit skill mention */
  text?: string;
}
export interface KnockoutOutcome {
  key: string;
  type: string;
  label: string;
  result: KnockoutResult;
  reason: string;
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9+#]+/g, " ")
    .trim();
const YES_RX =
  /^(yes|y|true|yeah|yep|i do|i have|i am|authori[sz]ed|citizen|permanent resident|ok|sure)\b/i;
const NEGATION = /\b(not|no|n't|never|without|cannot|can't|don't|dont|none)\b/i;
const CONDITIONAL =
  /\b(but|however|except|unless|if|sponsor(?:ship)?|need(?:s)? a visa|require(?:s)? a visa|pending)\b/i;
/** "no problem", "no worries", "no issues", "no restrictions": a polite or reassuring no that means yes. */
const BENIGN_NO =
  /^(?:no|not a|not any)\s+(?:problem|problems|worries|worry|issue|issues|concern|concerns|restriction|restrictions|hesitation|doubt|doubts|trouble)\b/i;
/** A negated need ("do not need sponsorship", "no restrictions", "without a visa"): says nothing against a yes. */
const NEGATED_NEED =
  /\b(?:do(?:es)? not|don'?t|dont|doesn'?t|will not|won'?t|never|no|not|without)\s+(?:(?:really|currently|now|longer|any|a|an|the|need|needs|require|requires|needing|requiring|have|for)\s+)*(?:sponsor\w*|visa|permit|restrictions?|conditions?|limitations?|issues?|problems?)\b/gi;
const AFFIRM_ANYWHERE =
  /\b(?:i am|i'm|i have|citizen|authori[sz]ed|permanent resident|eligible|entitled|yes)\b/i;
/** A question that asks whether the person needs something ("Do you require a visa?"): there, No is the good answer. */
export const REQUIRE_QUESTION =
  /\b(?:do|will|would|does)\s+you\s+(?:now\s+|currently\s+|ever\s+)?(?:require|need)\b|\b(?:require|need)s?\s+(?:a\s+|any\s+)?(?:visa|sponsor\w*)/i;
/**
 * yes | no | unclear. A clear yes wins over a negation later in the sentence ("Yes, I am authorised and do not need sponsorship"). A negation
 * only makes it a no when nothing affirms it. A conditional yes ("yes, but I need sponsorship") is unclear.
 */
export function yesNo(raw: string): "yes" | "no" | "unclear" {
  const t = raw.trim().replace(/\s+/g, " ");
  if (!t || /^(not sure|unsure|maybe|perhaps|i don'?t know|dont know|unknown)\b/i.test(t))
    return "unclear";
  if (BENIGN_NO.test(t)) return CONDITIONAL.test(t.replace(NEGATED_NEED, " ")) ? "unclear" : "yes";
  if (/^(no|nope|n|false|never|none)\b/i.test(t)) return "no";
  const stripped = t.replace(NEGATED_NEED, " ");
  if (YES_RX.test(t) && !/^(i do|i have|i am)\b/i.test(t))
    return CONDITIONAL.test(stripped) ? "unclear" : "yes";
  // "I do ..." / "I have ..." / "I am ...", or a statement that does not start with a yes word
  if (NEGATION.test(stripped)) return "no";
  if (/^(not|require|need)\b/i.test(t)) return "no";
  if (YES_RX.test(t) || AFFIRM_ANYWHERE.test(stripped))
    return CONDITIONAL.test(stripped) ? "unclear" : "yes";
  return "unclear";
}

function answerFor(facts: KnockoutFacts, rx: RegExp) {
  return facts.answers.find((a) => rx.test(a.question));
}

export function evaluateKnockout(ko: RubricKnockout, facts: KnockoutFacts): KnockoutOutcome {
  const base = { key: ko.key, type: ko.type, label: ko.label };
  const p = ko.params ?? {};
  switch (ko.type) {
    case "location": {
      const cities = ((p.cities as string[]) ?? []).map(norm).filter(Boolean);
      const remoteOk = !!p.remote_ok;
      const ans = answerFor(facts, /relocat|location|city|work from|based/i);
      if (!facts.city && !ans)
        return { ...base, result: "unknown", reason: "No city on the profile" };
      const have = norm(facts.city ?? "");
      if (have && cities.some((c) => have === c || have.includes(c) || c.includes(have)))
        return { ...base, result: "pass", reason: `Based in ${facts.city}` };
      if (ans && yesNo(ans.answer) === "yes")
        return {
          ...base,
          result: "pass",
          reason: "Said yes to the location or relocation question",
        };
      if (remoteOk) return { ...base, result: "pass", reason: "The role allows remote work" };
      if (!have) return { ...base, result: "unknown", reason: "No city on the profile" };
      return {
        ...base,
        result: "fail",
        reason: `Based in ${facts.city}, outside ${cities.join(", ") || "the listed cities"}`,
      };
    }
    case "notice_period": {
      const max = Number(p.max_days ?? 0);
      if (facts.noticePeriodDays == null)
        return { ...base, result: "unknown", reason: "Notice period not stated" };
      return facts.noticePeriodDays <= max
        ? {
            ...base,
            result: "pass",
            reason: `Notice period ${facts.noticePeriodDays} days (limit ${max})`,
          }
        : {
            ...base,
            result: "fail",
            reason: `Notice period ${facts.noticePeriodDays} days (limit ${max})`,
          };
    }
    case "min_experience": {
      const min = Math.round(Number(p.min_months ?? Number(p.min_years ?? 0) * 12));
      if (facts.totalExperienceMonths == null)
        return { ...base, result: "unknown", reason: "Total experience not stated" };
      const have = facts.totalExperienceMonths;
      const yrs = (m: number) => `${Math.round((m / 12) * 10) / 10} years`;
      return have >= min
        ? { ...base, result: "pass", reason: `${yrs(have)} of experience (minimum ${yrs(min)})` }
        : { ...base, result: "fail", reason: `${yrs(have)} of experience (minimum ${yrs(min)})` };
    }
    case "skill": {
      const skill = norm(String(p.skill ?? ""));
      if (!skill) return { ...base, result: "unknown", reason: "No skill set on the rule" };
      const has =
        facts.skills.some((s) => norm(s) === skill || norm(s).includes(skill)) ||
        new RegExp(`(^|\\W)${skill.replace(/[+#]/g, "\\$&")}(\\W|$)`, "i").test(facts.text ?? "");
      return has
        ? { ...base, result: "pass", reason: `${p.skill} appears on the profile` }
        : { ...base, result: "unknown", reason: `${p.skill} is not mentioned: ask to confirm` };
    }
    case "work_authorisation": {
      const a = answerFor(
        facts,
        /authori[sz]|right to work|work permit|visa|eligible to work|legally/i,
      );
      if (!a) return { ...base, result: "unknown", reason: "No answer about the right to work" };
      const t = a.answer.trim();
      const yn = yesNo(t);
      if (REQUIRE_QUESTION.test(a.question)) {
        // "Do you require sponsorship?": No is the good answer, Yes is for a person to look at
        if (yn === "no")
          return { ...base, result: "pass", reason: "Said they need no visa or sponsorship" };
        if (yn === "yes")
          return { ...base, result: "unknown", reason: "Said they need a visa or sponsorship" };
        return { ...base, result: "unknown", reason: "The answer is not a clear yes or no" };
      }
      if (yn === "yes") return { ...base, result: "pass", reason: "Confirmed the right to work" };
      if (yn === "no")
        return { ...base, result: "fail", reason: "Said they do not have the right to work" };
      return { ...base, result: "unknown", reason: "The answer is not a clear yes or no" };
    }
  }
}

/** Form questions of the job that carry an expected answer become knock-outs too. */
export function questionKnockouts(
  questions: { id?: string; question: string; knockoutExpected?: string }[],
): RubricKnockout[] {
  return questions
    .filter((q) => q.knockoutExpected)
    .map((q, i) => ({
      key: `q_${q.id ?? i}`,
      type: "skill" as const, // evaluated by evaluateQuestion below
      label: `${q.question} (expected: ${q.knockoutExpected})`,
      params: { question: q.question, expected: q.knockoutExpected },
    }));
}
export function evaluateQuestion(ko: RubricKnockout, facts: KnockoutFacts): KnockoutOutcome {
  const q = String(ko.params.question ?? "");
  const expected = norm(String(ko.params.expected ?? ""));
  const a = facts.answers.find((x) => norm(x.question) === norm(q));
  const base = { key: ko.key, type: "form_answer", label: ko.label };
  if (!a || !a.answer.trim()) return { ...base, result: "unknown", reason: "Not answered" };
  if (!expected)
    return { ...base, result: "unknown", reason: "No expected answer set on the rule" };
  const got = norm(a.answer);
  return got === expected || got.startsWith(expected + " ")
    ? { ...base, result: "pass", reason: `Answered "${a.answer.slice(0, 60)}"` }
    : {
        ...base,
        result: "fail",
        reason: `Answered "${a.answer.slice(0, 60)}", expected "${ko.params.expected}"`,
      };
}

export function evaluateAll(
  rules: RubricKnockout[],
  questions: { id?: string; question: string; knockoutExpected?: string }[],
  facts: KnockoutFacts,
): { outcomes: KnockoutOutcome[]; overall: KnockoutResult } {
  const outcomes = [
    ...rules.map((r) => evaluateKnockout(r, facts)),
    ...questionKnockouts(questions).map((r) => evaluateQuestion(r, facts)),
  ];
  const overall: KnockoutResult = outcomes.some((o) => o.result === "fail")
    ? "fail"
    : outcomes.some((o) => o.result === "unknown")
      ? "unknown"
      : "pass";
  return { outcomes, overall: outcomes.length ? overall : "pass" };
}
