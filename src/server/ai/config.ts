/** AI settings (provider, model per task, monthly budget) stored in the settings table as JSON, and provider resolution. */
import { z } from "zod";
import type { Db } from "../db/client";
import { getSetting, setSetting } from "../services/settings";
import { AnthropicProvider } from "./providers/anthropic";
import { currentModel } from "./providers/anthropic-models";
import { MockProvider } from "./providers/mock";
import { OpenAiProvider } from "./providers/openai";
import { AI_TASKS, type AiProvider, type AiTask } from "./types";

export const DEFAULT_MODELS: Record<"openai" | "anthropic", Record<AiTask, string>> = {
  openai: {
    parse_resume: "gpt-4.1-mini",
    score_match: "gpt-4.1",
    rubric_draft: "gpt-4.1",
    summarise: "gpt-4.1-mini",
    write_message: "gpt-4.1-mini",
    jd_write: "gpt-4.1-mini",
    chat: "gpt-4.1-mini",
    embed: "text-embedding-3-small",
    transcribe: "whisper-1",
    question_draft: "gpt-4.1",
    grade_answer: "gpt-4.1",
    interview_insights: "gpt-4.1",
    form_draft: "gpt-4.1-mini",
    form_knockouts: "gpt-4.1-mini",
    form_summary: "gpt-4.1-mini",
    workflow_step: "gpt-4.1-mini",
    comms_reply: "gpt-4.1-mini",
    comms_rewrite: "gpt-4.1-mini",
    comms_translate: "gpt-4.1-mini",
  },
  anthropic: {
    parse_resume: "claude-haiku-4-5",
    score_match: "claude-sonnet-5-6",
    rubric_draft: "claude-sonnet-5-6",
    summarise: "claude-haiku-4-5",
    write_message: "claude-haiku-4-5",
    jd_write: "claude-haiku-4-5",
    chat: "claude-haiku-4-5",
    embed: "text-embedding-3-small",
    transcribe: "whisper-1",
    question_draft: "claude-sonnet-5-6",
    grade_answer: "claude-sonnet-5-6",
    interview_insights: "claude-sonnet-5-6",
    form_draft: "claude-haiku-4-5",
    form_knockouts: "claude-haiku-4-5",
    form_summary: "claude-haiku-4-5",
    workflow_step: "claude-haiku-4-5",
    comms_reply: "claude-haiku-4-5",
    comms_rewrite: "claude-haiku-4-5",
    comms_translate: "claude-haiku-4-5",
  },
};

export const AiConfigSchema = z.object({
  provider: z.enum(["openai", "anthropic"]),
  models: z.record(z.enum(AI_TASKS), z.string().trim().min(1).max(80)),
  /** US dollars per calendar month; 0 means no cap. */
  budgetUsdMonth: z.number().min(0).max(1_000_000),
});
export type AiConfig = z.infer<typeof AiConfigSchema>;

export const DEFAULT_BUDGET_USD = 100;
const KEY = "ai.config";

export function defaultConfig(): AiConfig {
  return {
    provider: "openai",
    models: { ...DEFAULT_MODELS.openai },
    budgetUsdMonth: DEFAULT_BUDGET_USD,
  };
}

export async function getAiConfig(db: Db, workspaceId: string): Promise<AiConfig> {
  const raw = await getSetting(db, workspaceId, KEY);
  const base = defaultConfig();
  if (!raw) return base;
  try {
    const p = JSON.parse(raw) as Partial<AiConfig>;
    const provider = p.provider === "anthropic" ? "anthropic" : "openai";
    return {
      provider,
      models: Object.fromEntries(
        Object.entries({ ...DEFAULT_MODELS[provider], ...(p.models ?? {}) }).map(
          ([task, model]) => [task, currentModel(model)],
        ),
      ) as AiConfig["models"],
      budgetUsdMonth: typeof p.budgetUsdMonth === "number" ? p.budgetUsdMonth : base.budgetUsdMonth,
    };
  } catch {
    return base;
  }
}

export async function saveAiConfig(db: Db, workspaceId: string, config: AiConfig, userId?: string) {
  await setSetting(db, workspaceId, KEY, JSON.stringify(config), { userId });
}

let providerOverride: AiProvider | undefined;
/** Tests inject a provider here. */
export function setProviderOverride(p: AiProvider | undefined) {
  providerOverride = p;
}

export interface ProviderStatus {
  provider: AiProvider;
  mock: boolean;
  /** "OpenAI", "Anthropic" or "Mock AI (no key set)". */
  label: string;
  keySet: boolean;
}

/** The chosen provider when its key is set, otherwise the mock. Keys come from the server environment only. */
export function resolveProvider(config: AiConfig): ProviderStatus {
  if (providerOverride) {
    return {
      provider: providerOverride,
      mock: providerOverride.id === "mock",
      label: providerOverride.label,
      keySet: true,
    };
  }
  const key = (
    config.provider === "anthropic" ? process.env.ANTHROPIC_API_KEY : process.env.OPENAI_API_KEY
  )?.trim();
  if (key) {
    const provider =
      config.provider === "anthropic" ? new AnthropicProvider(key) : new OpenAiProvider(key);
    return { provider, mock: false, label: provider.label, keySet: true };
  }
  const mock = new MockProvider();
  return { provider: mock, mock: true, label: mock.label, keySet: false };
}
