/** Anthropic Messages API over plain fetch. Structured output uses `output_config.format` on Claude 5 and later, a forced tool call before. */
import { AiError } from "../errors";
import type {
  AiProvider,
  CompletionRequest,
  CompletionResult,
  EmbedResult,
  TranscribeResult,
} from "../types";
import { acceptsTemperature, alwaysThinks, structuredOutputSchema } from "./anthropic-models";
import { providerFetch } from "./http";

const URL = "https://api.anthropic.com/v1/messages";
/** Thinking counts toward max_tokens, so models that always think get this much on top of the answer's own limit. */
const THINKING_TOKENS = 8000;
const THINKING_TIMEOUT_MS = 180_000;

interface MessagesResponse {
  model?: string;
  stop_reason?: string;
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
    const thinks = alwaysThinks(req.model);
    const body: Record<string, unknown> = {
      model: req.model,
      max_tokens: (req.maxTokens ?? 2000) + (thinks ? THINKING_TOKENS : 0),
      ...(acceptsTemperature(req.model) ? { temperature: req.temperature ?? 0.2 } : {}),
      ...(thinks ? { output_config: { effort: "medium" } } : {}),
      messages,
      ...(system ? { system } : {}),
    };
    if (req.jsonSchema && thinks) {
      body.output_config = {
        effort: "medium",
        format: { type: "json_schema", schema: structuredOutputSchema(req.jsonSchema.schema) },
      };
    } else if (req.jsonSchema) {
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
      thinks ? THINKING_TIMEOUT_MS : undefined,
    )) as MessagesResponse;
    if (json.stop_reason === "refusal")
      throw new AiError("bad_request", "Anthropic messages: the model declined this request");
    if (json.stop_reason === "schema_enforcement_failed")
      throw new AiError("unavailable", "Anthropic messages: the answer did not match the schema");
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
