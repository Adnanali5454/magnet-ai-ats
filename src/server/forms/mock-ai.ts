/** Deterministic mock for the forms AI tasks, so the feature runs and is tested offline. Labelled "Mock AI" in the UI. */
import type { FormDraftOutput, FormKnockoutOutput, FormSummaryOutput } from "./prompts";

type Q = FormDraftOutput["questions"][number];
const q = (type: Q["type"], title: string, extra: Partial<Q> = {}): Q => ({
  type,
  title,
  description: null,
  required: false,
  options: [],
  consentPurpose: null,
  fills: null,
  ...extra,
});

export function mockFormDraft(i: {
  description: string;
  jobTitle: string;
  maxQuestions: number;
}): FormDraftOutput {
  const d = i.description.toLowerCase();
  const qs: Q[] = [
    q("short_text", "What is your full name?", { required: true, fills: "full_name" }),
    q("email", "What is your email?", { required: true, fills: "email" }),
    q("phone", "Your phone number with country code", { required: true, fills: "phone" }),
  ];
  const has = (re: RegExp) => re.test(d);
  if (has(/resume|cv/))
    qs.push(q("file_upload", "Upload your resume", { required: true, fills: "resume" }));
  if (has(/city|location|where/))
    qs.push(q("short_text", "Which city do you live in?", { fills: "city" }));
  if (has(/experience|years/))
    qs.push(
      q("number", "How many years of experience do you have?", { fills: "experience_years" }),
    );
  if (has(/notice/))
    qs.push(q("number", "What is your notice period in days?", { fills: "notice_period_days" }));
  if (has(/relocat|on.?site|office/))
    qs.push(q("yes_no", "Can you work from our office?", { required: true }));
  if (has(/portfolio|github|website/)) qs.push(q("website", "Link to your portfolio or GitHub"));
  if (has(/linkedin/)) qs.push(q("website", "Your LinkedIn profile", { fills: "linkedin" }));
  if (has(/skill|tool|stack/))
    qs.push(
      q("multiple_choice", "Which of these do you use?", {
        options: ["Spreadsheets", "Design tools", "Code", "Sales tools"],
      }),
    );
  if (has(/availab|start|join/)) qs.push(q("date", "When can you start?"));
  if (has(/rate|rating|score/))
    qs.push(q("rating", "How would you rate your comfort with this role?"));
  if (has(/why|motivat|cover/))
    qs.push(q("long_text", "Why do you want this role?", { fills: "cover_note" }));
  qs.push(
    q("legal", "Your data", {
      required: true,
      consentPurpose: "processing",
      description: "I agree that you keep my answers to consider me for this role.",
    }),
  );
  return {
    title: i.jobTitle ? `Apply: ${i.jobTitle}` : "Application form",
    welcomeMessage: "It takes a few minutes. We save your answers as you go.",
    questions: qs.slice(0, i.maxQuestions),
    endingTitle: "Thank you",
    endingMessage: "We have your answers. A person will read them and get in touch.",
  };
}

export function mockFormKnockouts(i: {
  jobTitle: string;
  criteria: { label: string; description: string }[];
  existing: string[];
  count: number;
}): FormKnockoutOutput {
  const base: FormKnockoutOutput["suggestions"] = [
    {
      question: "Are you allowed to work in India?",
      type: "yes_no",
      options: [],
      passes: "yes",
      reason: "Work authorisation is a must for every role.",
    },
    {
      question: "Can you work from our office?",
      type: "yes_no",
      options: [],
      passes: "yes",
      reason: "The role is on site.",
    },
    {
      question: "What is your notice period in days?",
      type: "number",
      options: [],
      passes: "60",
      reason: "We need someone within two months.",
    },
    {
      question: "How many years of relevant experience do you have?",
      type: "number",
      options: [],
      passes: "2",
      reason: "The role needs at least two years.",
    },
  ];
  const fromCriteria = i.criteria.slice(0, 3).map((c) => ({
    question: `Do you have hands-on experience with ${c.label.toLowerCase()}?`,
    type: "yes_no" as const,
    options: [],
    passes: "yes",
    reason: `Matches the criterion "${c.label}".`,
  }));
  const have = new Set(i.existing.map((e) => e.toLowerCase()));
  return {
    suggestions: [...fromCriteria, ...base]
      .filter((s) => !have.has(s.question.toLowerCase()))
      .slice(0, i.count),
  };
}

const POS =
  /\b(great|good|clear|helpful|fast|friendly|respectful|smooth|easy|love|excellent|thanks|nice)\b/i;
const NEG =
  /\b(slow|bad|confusing|rude|ghost|late|unclear|poor|hard|long|never|worst|waste|ignored)\b/i;
const STOP = new Set(
  "about after again also because been before being could does from have into just like more most much only other over same some such than that their them then there these they this very want what when where which while with would your were was and the for are not you".split(
    " ",
  ),
);
export function mockFormSummary(i: {
  formTitle: string;
  question: string;
  answers: { id: string; text: string }[];
}): FormSummaryOutput {
  const counts = new Map<string, string[]>();
  let positive = 0;
  let negative = 0;
  for (const a of i.answers) {
    if (NEG.test(a.text)) negative++;
    else if (POS.test(a.text)) positive++;
    for (const w of new Set(a.text.toLowerCase().match(/[a-z]{4,}/g) ?? [])) {
      if (STOP.has(w)) continue;
      counts.set(w, [...(counts.get(w) ?? []), a.id]);
    }
  }
  const themes = [...counts.entries()]
    .filter(([, ids]) => ids.length >= 2)
    .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
    .slice(0, 6)
    .map(([label, ids]) => ({ label, count: ids.length, exampleIds: ids.slice(0, 3) }));
  const n = i.answers.length;
  return {
    summary: n
      ? `${n} answers. ${
          themes.length
            ? `Most mention ${themes
                .slice(0, 3)
                .map((t) => t.label)
                .join(", ")}.`
            : "No theme repeats yet."
        }`
      : "No answers yet.",
    themes,
    sentiment: { positive, neutral: Math.max(0, n - positive - negative), negative },
  };
}
