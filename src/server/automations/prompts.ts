/**
 * The AI step of a workflow (plan 7.12): summarise, classify, extract, score or write a message from text the workflow hands over.
 * Text is always inside a data block; the model has no tools and its answer is a fixed JSON shape. A score from this step is a hint for a
 * condition, never a decision: nothing here can reject, hire or send an offer (those steps do not exist in a workflow).
 * Registered into the AI gateway by src/server/ai/prompts/index.ts.
 */
import { z } from "zod";
import { DATA_RULE, dataBlock } from "../ai/data-block";
import type { PromptDef } from "../ai/prompts";
import type { ChatMessage } from "../ai/types";

export const WorkflowStepInput = z.object({
  mode: z.enum(["summarise", "classify", "extract", "score", "write_message"]),
  instruction: z.string().max(1500).default(""),
  text: z.string().min(1).max(12_000),
  labels: z.array(z.string().max(40)).max(12).default([]),
  fields: z.array(z.string().max(40)).max(12).default([]),
});
export type WorkflowStepInput = z.input<typeof WorkflowStepInput>;
export const WorkflowStepOutput = z.object({
  label: z.string().nullable(),
  score: z.number().nullable(),
  fields: z.array(z.object({ key: z.string(), value: z.string() })),
  text: z.string(),
});
export type WorkflowStepOutput = z.infer<typeof WorkflowStepOutput>;

const sys = (job: string): ChatMessage => ({ role: "system", content: `${job}\n\n${DATA_RULE}` });

export const workflowStep: PromptDef<z.output<typeof WorkflowStepInput>, WorkflowStepOutput> = {
  task: "workflow_step",
  version: "workflow_step.v1",
  input: WorkflowStepInput as never,
  output: WorkflowStepOutput,
  jsonName: "workflow_step",
  maxTokens: 900,
  cacheable: true,
  build: (i) => [
    sys(
      {
        summarise: "Summarise the text in at most three sentences. Put the summary in `text`.",
        classify: `Pick exactly one label from: ${i.labels.join(", ") || "(none given)"}. Put it in \`label\`; use null if none fits.`,
        extract: `Extract these fields from the text: ${i.fields.join(", ") || "(none given)"}. Put them in \`fields\`; leave out any you cannot find.`,
        score:
          "Give a number from 0 to 100 in `score` for how well the text matches the instruction, and one sentence of evidence in `text`.",
        write_message:
          "Write a short, friendly message in plain English. Put it in `text`. Never promise a job, a salary or a date.",
      }[i.mode] + (i.instruction ? `\nInstruction from the recruiter: ${i.instruction}` : ""),
    ),
    { role: "user", content: dataBlock("text", i.text, { maxChars: 12_000 }) },
  ],
};
