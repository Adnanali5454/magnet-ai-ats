/**
 * Magnet Forms AI tasks (plan 7.4, 9.6): `form_draft` ("describe the form you want"), `form_knockouts` (knock-out question ideas from a job) and
 * `form_summary` (themes in open answers). Outputs are fixed JSON that the server validates again against the form schema; the model has no
 * tools; candidate answers are only ever inside data blocks. A person reviews every draft before anything is published.
 * Registered into the AI gateway by src/server/ai/prompts/index.ts.
 */
import { z } from "zod";
import { DATA_RULE, dataBlock } from "../ai/data-block";
import type { PromptDef } from "../ai/prompts";
import type { ChatMessage } from "../ai/types";

const sys = (job: string): ChatMessage => ({ role: "system", content: `${job}\n\n${DATA_RULE}` });

export const DRAFT_TYPES = [
  "short_text",
  "long_text",
  "email",
  "phone",
  "number",
  "website",
  "date",
  "multiple_choice",
  "dropdown",
  "yes_no",
  "legal",
  "opinion_scale",
  "rating",
  "nps",
  "file_upload",
  "statement",
] as const;

export const FormDraftInput = z.object({
  description: z.string().min(3).max(3000),
  jobTitle: z.string().max(200).default(""),
  maxQuestions: z.number().int().min(3).max(40).default(15),
});
export type FormDraftInput = z.input<typeof FormDraftInput>;
export const FormDraftOutput = z.object({
  title: z.string(),
  welcomeMessage: z.string(),
  questions: z.array(
    z.object({
      type: z.enum(DRAFT_TYPES),
      title: z.string(),
      description: z.string().nullable(),
      required: z.boolean(),
      options: z.array(z.string()),
      /** for legal questions only */
      consentPurpose: z.enum(["processing", "talent_pool", "whatsapp", "terms"]).nullable(),
      /** which candidate field the answer fills, when it clearly does */
      fills: z
        .enum([
          "full_name",
          "email",
          "phone",
          "city",
          "linkedin",
          "current_company",
          "current_title",
          "experience_years",
          "notice_period_days",
          "cover_note",
          "resume",
        ])
        .nullable(),
    }),
  ),
  endingTitle: z.string(),
  endingMessage: z.string(),
});
export type FormDraftOutput = z.infer<typeof FormDraftOutput>;

export const formDraft: PromptDef<z.output<typeof FormDraftInput>, FormDraftOutput> = {
  task: "form_draft",
  version: "form_draft.v1",
  input: FormDraftInput,
  output: FormDraftOutput,
  jsonName: "form_draft",
  maxTokens: 3500,
  cacheable: false,
  build: (i) => [
    sys(
      "Design a candidate-facing form for a hiring team from their description. Use plain, friendly, short questions. Ask only what is needed. " +
        "Never ask about religion, caste, health, marital status, age, gender or family. Never ask for bank, tax or government id numbers. " +
        "Always include a consent question (consentPurpose processing) when the form collects contact details. Keep required questions few. " +
        "Choice questions need 2 to 8 options; other types leave options empty. A person reads and edits the form before it goes live.",
    ),
    {
      role: "user",
      content: `Job title: ${i.jobTitle || "(none)"}\nAt most ${i.maxQuestions} questions.\n${dataBlock("form description", i.description, { maxChars: 3000 })}`,
    },
  ],
};

export const FormKnockoutInput = z.object({
  jobTitle: z.string().max(200),
  criteria: z
    .array(z.object({ label: z.string(), description: z.string().default("") }))
    .max(30)
    .default([]),
  existing: z.array(z.string()).max(40).default([]),
  count: z.number().int().min(1).max(8).default(4),
});
export type FormKnockoutInput = z.input<typeof FormKnockoutInput>;
export const FormKnockoutOutput = z.object({
  suggestions: z.array(
    z.object({
      question: z.string(),
      type: z.enum(["yes_no", "number", "multiple_choice"]),
      options: z.array(z.string()),
      /** the answer that passes, as text (yes, no, a number or an option label) */
      passes: z.string(),
      reason: z.string(),
    }),
  ),
});
export type FormKnockoutOutput = z.infer<typeof FormKnockoutOutput>;
export const formKnockouts: PromptDef<z.output<typeof FormKnockoutInput>, FormKnockoutOutput> = {
  task: "form_knockouts",
  version: "form_knockouts.v1",
  input: FormKnockoutInput,
  output: FormKnockoutOutput,
  jsonName: "form_knockouts",
  maxTokens: 1800,
  cacheable: false,
  build: (i) => [
    sys(
      "Suggest knock-out questions for a job: factual must-have conditions such as location, notice period, work authorisation, minimum experience or a required skill. " +
        "A knock-out only FLAGS an application for a person to look at; it never rejects anyone. Never suggest questions about protected traits. " +
        "Do not repeat questions that already exist.",
    ),
    {
      role: "user",
      content: `Job: ${i.jobTitle}\nSuggest ${i.count}.\n${dataBlock(
        "job criteria",
        i.criteria.map((c) => `- ${c.label}: ${c.description}`).join("\n") || "(none)",
        { maxChars: 5000 },
      )}\n${dataBlock("existing questions", i.existing.map((e) => `- ${e}`).join("\n") || "(none)", { maxChars: 4000 })}`,
    },
  ],
};

export const FormSummaryInput = z.object({
  formTitle: z.string().max(200),
  question: z.string().max(500),
  answers: z.array(z.object({ id: z.string(), text: z.string() })).max(400),
});
export type FormSummaryInput = z.input<typeof FormSummaryInput>;
export const FormSummaryOutput = z.object({
  summary: z.string(),
  themes: z.array(
    z.object({ label: z.string(), count: z.number(), exampleIds: z.array(z.string()) }),
  ),
  sentiment: z.object({ positive: z.number(), neutral: z.number(), negative: z.number() }),
});
export type FormSummaryOutput = z.infer<typeof FormSummaryOutput>;
export const formSummary: PromptDef<z.output<typeof FormSummaryInput>, FormSummaryOutput> = {
  task: "form_summary",
  version: "form_summary.v1",
  input: FormSummaryInput,
  output: FormSummaryOutput,
  jsonName: "form_summary",
  maxTokens: 1500,
  cacheable: false,
  build: (i) => [
    sys(
      "Summarise what people wrote in answer to one open question: a short summary, up to 6 themes with how many answers fit each and the ids of up to 3 example answers, " +
        "and the number of positive, neutral and negative answers. Describe; do not judge or rank people, and never identify anyone. " +
        "Each answer line starts with its id in square brackets.",
    ),
    {
      role: "user",
      content: `Form: ${i.formTitle}\nQuestion: ${i.question}\n${dataBlock(
        "answers",
        i.answers.map((a) => `[${a.id}] ${a.text.replace(/\n+/g, " ").slice(0, 600)}`).join("\n"),
        { maxChars: 60000 },
      )}`,
    },
  ],
};
