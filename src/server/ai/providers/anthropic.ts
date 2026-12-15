/** Anthropic Messages API over plain fetch. Structured output uses a forced tool call whose input schema is the JSON schema. */
import { AiError } from "../errors";
import type {
  AiProvider,
  CompletionRequest,
  CompletionResult,
  EmbedResult,
  TranscribeResult,
} from "../types";
import { providerFetch } from "./http";

const URL = "https://api.anthropic.com/v1/messages";

interface MessagesResponse {
  model?: string;
  content?: { type: string; text?: string; input?: unknown }[];
  usage?: { input_tokens?: number; output_tokens?: number };
}

export class AnthropicProvider implements AiProvider {
  readonly id = "anthropic" as const;
  readonly label = "Anthropic";
  constructor(
    private readonly apiKey: string,
    private readonly fetchFn?: typeof fetch,
  ) {}

  async complete(req: CompletionRequest): Promise<CompletionResult> {
    const system = req.messages
      .filter((m) => m.role === "system")
      .map((m) => m.content)
      .join("\n\n");
    const messages = req.messages
      .filter((m) => m.role !== "system")
      .map((m) => ({ role: m.role, content: m.content }));
    const body: Record<string, unknown> = {
      model: req.model,
      max_tokens: req.maxTokens ?? 2000,
      temperature: req.temperature ?? 0.2,
      messages,
      ...(system ? { system } : {}),
    };
    if (req.jsonSchema) {
      body.tools = [
        {
          name: req.jsonSchema.name,
          description: "Return the answer in this exact structure.",
          input_schema: req.jsonSchema.schema,
        },
      ];
      body.tool_choice = { type: "tool", name: req.jsonSchema.name };
    }
    const json = (await providerFetch(
      this.fetchFn,
      URL,
      {
        method: "POST",
        headers: {
          "x-api-key": this.apiKey,
          "anthropic-version": "2023-06-01",
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      },
      "Anthropic messages",
      req.signal,
    )) as MessagesResponse;
    const parts = json.content ?? [];
    const tool = parts.find((p) => p.type === "tool_use");
    const text = tool
      ? JSON.stringify(tool.input)
      : parts
          .filter((p) => p.type === "text")
          .map((p) => p.text ?? "")
          .join("");
    if (!text) throw new AiError("unavailable", "Anthropic messages: empty answer");
    return {
      text,
      model: json.model ?? req.model,
      inputTokens: json.usage?.input_tokens ?? 0,
      outputTokens: json.usage?.output_tokens ?? 0,
    };
  }

  async embed(): Promise<EmbedResult> {
    throw new AiError("unsupported", "Anthropic has no embeddings; pick OpenAI for the embed task");
  }
  async transcribe(): Promise<TranscribeResult> {
    throw new AiError(
      "unsupported",
      "Anthropic has no audio transcription; pick OpenAI for transcription",
    );
  }
}
