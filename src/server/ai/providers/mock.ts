/**
 * Deterministic mock provider: no network, no key. It produces plausible structured outputs from simple text rules so the app can be
 * demoed and tested offline. Clearly labelled in the UI: "Mock AI (no key set)". Never used for real hiring decisions.
 */
import { createHash } from "node:crypto";
import { planMock, type MockAgentInput } from "../../chat/mock-agent";
import { ruleExtract } from "../rule-extract";
import { mockInterviewInsights } from "./mock-interviews";
import { mockRubricDraft, mockScoreMatch } from "./mock-screening";
import { mockGradeAnswer, mockQuestionDraft } from "../../assessments/mock-ai";
import { mockCommsReply, mockCommsRewrite, mockCommsTranslate } from "../../comms/mock-ai";
import { mockFormDraft, mockFormKnockouts, mockFormSummary } from "../../forms/mock-ai";
import { mockWorkflowStep } from "../../automations/mock-ai";
import type {
  AiProvider,
  CompletionRequest,
  CompletionResult,
  EmbedRequest,
  EmbedResult,
  TranscribeRequest,
  TranscribeResult,
} from "../types";

export const MOCK_LABEL = "Mock AI (no key set)";
export const EMBED_DIMENSIONS = 1536;
const SKILLS = [
  "javascript",
  "typescript",
  "react",
  "node",
  "python",
  "sql",
  "postgres",
  "java",
  "excel",
  "sales",
  "marketing",
  "seo",
  "design",
  "figma",
  "recruiting",
  "communication",
  "leadership",
  "docker",
  "aws",
  "event management",
  "operations",
  "finance",
];

const tokens = (t: string): string[] => t.toLowerCase().match(/[a-z0-9+#]+/g) ?? [];
const approxTokens = (t: string) => Math.ceil(t.length / 4);

export function hashEmbedding(text: string, dims = EMBED_DIMENSIONS): number[] {
  const v = new Array<number>(dims).fill(0);
  for (const tok of tokens(text)) {
    const h = createHash("sha256").update(tok).digest();
    const idx = h.readUInt32BE(0) % dims;
    v[idx] += h[4] % 2 === 0 ? 1 : -1;
  }
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / norm);
}

function skillsIn(text: string): string[] {
  const lower = text.toLowerCase();
  return SKILLS.filter((s) => new RegExp(`\\b${s.replace("+", "\\+")}\\b`).test(lower));
}

function parseResume(i: { text: string }) {
  return ruleExtract(i.text);
}

function summarise(i: { text: string }) {
  const sentences = i.text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return {
    summary: sentences.slice(0, 3).join(" ").slice(0, 400),
    highlights: skillsIn(i.text).slice(0, 5),
  };
}

function writeMessage(i: {
  candidateFirstName: string;
  jobTitle: string;
  purpose: string;
  channel: string;
}) {
  return {
    subject: i.channel === "email" ? `${i.jobTitle} at our company` : null,
    body: `Hi ${i.candidateFirstName}, ${i.purpose.replace(/\.$/, "")}. Reply here if you have any questions about the ${i.jobTitle} role. Thanks, the the company hiring team`,
  };
}

function jdWrite(i: { title: string; skills: string[]; notes: string }) {
  return {
    title: i.title,
    summary: `We are hiring a ${i.title}. ${i.notes.slice(0, 160)}`.trim(),
    responsibilities: [
      "Own the day to day work of the role",
      "Work with the wider team and share progress openly",
    ],
    requirements: i.skills.length
      ? i.skills.map((s) => `Working knowledge of ${s}`)
      : ["Clear communication"],
    seoTitle: `${i.title} job at our company`,
    social: {
      linkedin: `We are hiring: ${i.title} at our company. Talent sticks. Apply today.`,
      instagram: `Join the company as ${i.title}. Link in bio.`,
      whatsapp: `the company is hiring a ${i.title}. Reply to know more.`,
      x: `Hiring: ${i.title} at our company.`,
    },
    inclusiveFlags: /\b(rockstar|ninja|young|guys)\b/i.test(i.notes)
      ? [{ phrase: "rockstar / ninja / young", suggestion: "skilled, experienced, motivated" }]
      : [],
    screeningCriteria: (i.skills.length ? i.skills : ["communication"]).slice(0, 5).map((s, n) => ({
      criterion: `Hands-on experience with ${s}`,
      must: n < 2,
      weight: n < 2 ? 5 : 3,
    })),
  };
}

const HANDLERS: Record<string, (input: never) => unknown> = {
  parse_resume: parseResume as (i: never) => unknown,
  score_match: mockScoreMatch as (i: never) => unknown,
  rubric_draft: mockRubricDraft as (i: never) => unknown,
  summarise: summarise as (i: never) => unknown,
  write_message: writeMessage as (i: never) => unknown,
  jd_write: jdWrite as (i: never) => unknown,
  question_draft: mockQuestionDraft as (i: never) => unknown,
  grade_answer: mockGradeAnswer as (i: never) => unknown,
  interview_insights: mockInterviewInsights as (i: never) => unknown,
  form_draft: mockFormDraft as (i: never) => unknown,
  form_knockouts: mockFormKnockouts as (i: never) => unknown,
  form_summary: mockFormSummary as (i: never) => unknown,
  workflow_step: mockWorkflowStep as (i: never) => unknown,
  comms_reply: mockCommsReply as (i: never) => unknown,
  comms_rewrite: mockCommsRewrite as (i: never) => unknown,
  comms_translate: mockCommsTranslate as (i: never) => unknown,
};

export class MockProvider implements AiProvider {
  readonly id = "mock" as const;
  readonly label = MOCK_LABEL;

  async complete(req: CompletionRequest): Promise<CompletionResult> {
    const prompt = req.messages.map((m) => m.content).join("\n");
    let text: string;
    if (req.task === "chat" && (req.mockInput as { agent?: MockAgentInput } | undefined)?.agent) {
      text = JSON.stringify(planMock((req.mockInput as { agent: MockAgentInput }).agent));
    } else if (req.task === "chat") {
      text =
        "This is the mock assistant (no AI key is set). Add an OpenAI key in the server settings to get real answers.";
    } else {
      const handler = HANDLERS[req.task];
      if (!handler) throw new Error(`Mock has no handler for ${req.task}`);
      text = JSON.stringify(handler((req.mockInput ?? {}) as never));
    }
    return {
      text,
      model: "mock",
      inputTokens: approxTokens(prompt),
      outputTokens: approxTokens(text),
    };
  }

  async embed(req: EmbedRequest): Promise<EmbedResult> {
    return {
      vectors: req.input.map((t) => hashEmbedding(t)),
      model: "mock",
      inputTokens: req.input.reduce((s, t) => s + approxTokens(t), 0),
    };
  }

  async transcribe(req: TranscribeRequest): Promise<TranscribeResult> {
    return {
      text: "[mock transcript] No speech recognition runs without an AI key.",
      model: "mock",
      durationSeconds: Math.round(req.audio.length / 16_000),
    };
  }
}
