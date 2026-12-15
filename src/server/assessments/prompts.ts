/**
 * Assessment AI tasks (plan 7.15, 9.6): `question_draft` (questions from a job's rubric, a person approves each) and `grade_answer`
 * (open answers, design submissions and code review against a rubric with evidence). Candidate text is only ever inside data blocks, the
 * model has no tools, outputs are fixed JSON. Registered into the AI gateway by src/server/ai/prompts/index.ts.
 */
import { z } from "zod";
import { DATA_RULE, dataBlock } from "../ai/data-block";
import type { PromptDef } from "../ai/prompts";
import type { ChatMessage } from "../ai/types";

const sys = (job: string): ChatMessage => ({ role: "system", content: `${job}\n\n${DATA_RULE}` });

export const DraftedQuestion = z.object({
  type: z.enum(["mcq_single", "mcq_multiple", "short_answer", "long_answer", "case_study"]),
  title: z.string(),
  prompt: z.string(),
  options: z.array(z.object({ text: z.string(), correct: z.boolean() })),
  rubric: z.array(z.object({ label: z.string(), points: z.number(), description: z.string() })),
  tags: z.array(z.string()),
  difficulty: z.enum(["easy", "medium", "hard"]),
  explanation: z.string(),
});
export type DraftedQuestion = z.infer<typeof DraftedQuestion>;
export const QuestionDrafts = z.object({ questions: z.array(DraftedQuestion) });

export const QuestionDraftInput = z.object({
  jobTitle: z.string(),
  criteria: z.array(
    z.object({
      label: z.string(),
      description: z.string().default(""),
      keywords: z.array(z.string()).default([]),
    }),
  ),
  types: z.array(z.string()).default(["mcq_single"]),
  count: z.number().int().min(1).max(20).default(5),
  difficulty: z.string().default("medium"),
});
export type QuestionDraftInput = z.input<typeof QuestionDraftInput>;

export const questionDraft: PromptDef<
  z.output<typeof QuestionDraftInput>,
  z.infer<typeof QuestionDrafts>
> = {
  task: "question_draft",
  version: "question_draft.v1",
  input: QuestionDraftInput,
  output: QuestionDrafts,
  jsonName: "question_drafts",
  maxTokens: 3500,
  cacheable: false,
  build: (i) => [
    sys(
      "Draft test questions for a hiring assessment from the job's criteria. Each question must test one criterion, have exactly one clear intent, " +
        "and avoid trick wording, cultural references and anything that depends on a person's gender, age, origin or college. " +
        "For choice questions give 4 options with the correct ones marked; for open questions leave options empty and give a rubric whose points add up to 10. " +
        "A person reads and approves every question before it is used.",
    ),
    {
      role: "user",
      content: `Job: ${i.jobTitle}\nHow many: ${i.count}\nTypes: ${i.types.join(", ")}\nDifficulty: ${i.difficulty}\n${dataBlock(
        "job criteria",
        i.criteria
          .map((c) => `- ${c.label}: ${c.description} (${c.keywords.join(", ")})`)
          .join("\n"),
        { maxChars: 6000 },
      )}`,
    },
  ],
};

export const GradeAnswerInput = z.object({
  kind: z.enum(["text", "design", "code"]).default("text"),
  questionPrompt: z.string(),
  rubric: z
    .array(
      z.object({
        key: z.string(),
        label: z.string(),
        points: z.number(),
        description: z.string().default(""),
      }),
    )
    .min(1),
  /** the candidate's answer as text: the written answer, the labels found on a whiteboard, or the source code */
  answerText: z.string(),
  /** for code review: test results the server measured, in plain words */
  facts: z.string().default(""),
});
export type GradeAnswerInput = z.input<typeof GradeAnswerInput>;

export const GradeAnswerOutput = z.object({
  criteria: z.array(
    z.object({
      key: z.string(),
      /** 0 to 1: the share of that criterion's points earned */
      score: z.number().min(0).max(1),
      /** short quotes copied from the answer that support the score */
      evidence: z.array(z.string()),
      note: z.string(),
    }),
  ),
  summary: z.string(),
  confidence: z.number().min(0).max(1),
});
export type GradeAnswerOutput = z.infer<typeof GradeAnswerOutput>;

export const gradeAnswer: PromptDef<z.output<typeof GradeAnswerInput>, GradeAnswerOutput> = {
  task: "grade_answer",
  version: "grade_answer.v1",
  input: GradeAnswerInput,
  output: GradeAnswerOutput,
  jsonName: "grade_answer",
  maxTokens: 1500,
  cacheable: true,
  build: (i) => [
    sys(
      "Grade a candidate's answer against the rubric. For each criterion give a score from 0 to 1 and copy short quotes from the answer as evidence; " +
        "a criterion with no supporting quote scores 0. Judge only what the answer says, not how it is written, the candidate's language level, name or background. " +
        "Never decide pass or fail and never recommend rejecting anyone: a person reads your suggestion and decides. " +
        (i.kind === "code"
          ? "This is a code review: judge correctness, clarity and handling of edge cases using the measured test facts, which are true. "
          : "") +
        (i.kind === "design"
          ? "This is a design submission described by the text found on the board and an element summary; do not guess about visuals you were not told. "
          : ""),
    ),
    {
      role: "user",
      content: `Question: ${i.questionPrompt}\nRubric:\n${i.rubric
        .map((r) => `- ${r.key} (${r.points} points) ${r.label}: ${r.description}`)
        .join(
          "\n",
        )}\n${i.facts ? `Measured facts: ${i.facts}\n` : ""}${dataBlock("candidate answer", i.answerText, { maxChars: 12000 })}`,
    },
  ],
};
