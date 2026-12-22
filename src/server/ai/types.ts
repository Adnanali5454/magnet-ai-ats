/** AI gateway types. Providers only know messages and JSON schemas; tasks, prompts, budget, cache and logging live in gateway.ts. */

export const AI_TASKS = [
  "parse_resume",
  "score_match",
  "rubric_draft",
  "summarise",
  "write_message",
  "jd_write",
  "chat",
  "embed",
  "transcribe",
  "question_draft",
  "grade_answer",
  "interview_insights",
  "form_draft",
  "form_knockouts",
  "form_summary",
  "workflow_step",
  "comms_reply",
  "comms_rewrite",
  "comms_translate",
] as const;
export type AiTask = (typeof AI_TASKS)[number];

export const PROVIDER_IDS = ["openai", "anthropic", "mock"] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface CompletionRequest {
  task: AiTask;
  model: string;
  messages: ChatMessage[];
  /** When set the provider must return JSON matching this schema (OpenAI structured outputs, Anthropic structured outputs or a forced tool). */
  jsonSchema?: { name: string; schema: Record<string, unknown> };
  maxTokens?: number;
  temperature?: number;
  /** Raw task input, for the mock provider only. Real providers ignore it. */
  mockInput?: unknown;
  signal?: AbortSignal;
}
export interface CompletionResult {
  text: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
}
export interface EmbedRequest {
  model: string;
  input: string[];
  signal?: AbortSignal;
}
export interface EmbedResult {
  vectors: number[][];
  model: string;
  inputTokens: number;
}
export interface TranscribeRequest {
  model: string;
  audio: Uint8Array;
  filename: string;
  contentType: string;
  language?: string;
  signal?: AbortSignal;
}
export interface TranscribeResult {
  text: string;
  model: string;
  durationSeconds: number;
}

export interface AiProvider {
  id: ProviderId;
  /** Shown in the UI. */
  label: string;
  complete(req: CompletionRequest): Promise<CompletionResult>;
  embed(req: EmbedRequest): Promise<EmbedResult>;
  transcribe(req: TranscribeRequest): Promise<TranscribeResult>;
}
