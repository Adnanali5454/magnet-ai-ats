/** OpenAI over plain fetch: Chat Completions with JSON-schema structured outputs and `store: false`, embeddings, audio transcription. */
import { AiError } from "../errors";
import type {
  AiProvider,
  CompletionRequest,
  CompletionResult,
  EmbedRequest,
  EmbedResult,
  TranscribeRequest,
  TranscribeResult,
} from "../types";
import { providerFetch } from "./http";

const BASE = "https://api.openai.com/v1";
/** Reasoning model families accept only the default temperature and use max_completion_tokens. */
const REASONING = /^(o\d|gpt-5)/i;

interface ChatResponse {
  model?: string;
  choices?: {
    message?: { content?: string | null; refusal?: string | null };
    finish_reason?: string;
  }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

export class OpenAiProvider implements AiProvider {
  readonly id = "openai" as const;
  readonly label = "OpenAI";
  constructor(
    private readonly apiKey: string,
    private readonly fetchFn?: typeof fetch,
  ) {}

  private headers(json = true): Record<string, string> {
    return {
      authorization: `Bearer ${this.apiKey}`,
      ...(json ? { "content-type": "application/json" } : {}),
    };
  }

  async complete(req: CompletionRequest): Promise<CompletionResult> {
    const body: Record<string, unknown> = {
      model: req.model,
      messages: req.messages,
      max_completion_tokens: req.maxTokens ?? 2000,
      store: false,
    };
    if (!REASONING.test(req.model)) body.temperature = req.temperature ?? 0.2;
    if (req.jsonSchema) {
      body.response_format = {
        type: "json_schema",
        json_schema: { name: req.jsonSchema.name, strict: true, schema: req.jsonSchema.schema },
      };
    }
    const json = (await providerFetch(
      this.fetchFn,
      `${BASE}/chat/completions`,
      { method: "POST", headers: this.headers(), body: JSON.stringify(body) },
      "OpenAI chat",
      req.signal,
    )) as ChatResponse;
    const choice = json.choices?.[0];
    if (choice?.message?.refusal)
      throw new AiError("invalid_output", "The model declined to answer");
    const text = choice?.message?.content;
    if (typeof text !== "string")
      throw new AiError("unavailable", "OpenAI chat: no answer in the response");
    return {
      text,
      model: json.model ?? req.model,
      inputTokens: json.usage?.prompt_tokens ?? 0,
      outputTokens: json.usage?.completion_tokens ?? 0,
    };
  }

  async embed(req: EmbedRequest): Promise<EmbedResult> {
    const json = (await providerFetch(
      this.fetchFn,
      `${BASE}/embeddings`,
      {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify({ model: req.model, input: req.input }),
      },
      "OpenAI embeddings",
      req.signal,
    )) as {
      data?: { embedding: number[]; index: number }[];
      model?: string;
      usage?: { prompt_tokens?: number };
    };
    const data = [...(json.data ?? [])].sort((a, b) => a.index - b.index);
    if (data.length !== req.input.length)
      throw new AiError("unavailable", "OpenAI embeddings: wrong number of vectors");
    return {
      vectors: data.map((d) => d.embedding),
      model: json.model ?? req.model,
      inputTokens: json.usage?.prompt_tokens ?? 0,
    };
  }

  async transcribe(req: TranscribeRequest): Promise<TranscribeResult> {
    const form = new FormData();
    form.append("model", req.model);
    form.append("response_format", "verbose_json");
    if (req.language) form.append("language", req.language);
    form.append("file", new Blob([req.audio as BlobPart], { type: req.contentType }), req.filename);
    const json = (await providerFetch(
      this.fetchFn,
      `${BASE}/audio/transcriptions`,
      { method: "POST", headers: this.headers(false), body: form },
      "OpenAI transcription",
      req.signal,
    )) as { text?: string; duration?: number };
    if (typeof json.text !== "string")
      throw new AiError("unavailable", "OpenAI transcription: no text in the response");
    return { text: json.text, model: req.model, durationSeconds: json.duration ?? 0 };
  }
}
