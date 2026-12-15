/**
 * The AI gateway: one entry point per kind of call. It picks the provider (mock when no key), enforces the monthly budget, answers from
 * the cache when the same input was seen, retries transient errors with backoff and invalid JSON with a correction prompt, validates the
 * output with zod, and logs tokens, cost and latency to ai_calls. Candidate text never reaches a provider outside a data block.
 */
import { createHash } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client";
import { aiCache, aiCalls } from "../db/schema";
import { decryptText, encryptText } from "../security/crypto";
import { checkBudgetAlerts, spentThisMonth } from "./budget";
import { getAiConfig, resolveProvider, type AiConfig } from "./config";
import { costUsd, priceKnown } from "./costs";
import { AiError, BudgetExceeded } from "./errors";
import { getPrompt, jsonSchemaOf, type PromptTask } from "./prompts";
import type { AiProvider, ChatMessage } from "./types";

export interface AiContext {
  db: Db;
  workspaceId: string;
  userId?: string;
}
export interface AiRuntime {
  /** Replaces the real wait between retries (tests). */
  sleep?: (ms: number) => Promise<void>;
  bypassCache?: boolean;
}
export interface TaskMeta {
  provider: string;
  providerLabel: string;
  mock: boolean;
  model: string;
  promptVersion: string;
  cached: boolean;
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  callId: string;
}

const MAX_ATTEMPTS = 3;
const MAX_JSON_RETRIES = 2;
const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function withBackoff<T>(
  fn: () => Promise<T>,
  sleep: (ms: number) => Promise<void>,
): Promise<T> {
  let last: unknown;
  for (let i = 0; i < MAX_ATTEMPTS; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      if (!(e instanceof AiError) || !e.retryable || i === MAX_ATTEMPTS - 1) throw e;
      await sleep(e.opts.retryAfterMs ?? 1000 * 2 ** i);
    }
  }
  throw last;
}

export async function assertBudget(ctx: AiContext, config: AiConfig, mock: boolean) {
  if (mock || config.budgetUsdMonth <= 0) return;
  const spent = await spentThisMonth(ctx.db, ctx.workspaceId);
  if (spent >= config.budgetUsdMonth) throw new BudgetExceeded(spent, config.budgetUsdMonth);
}

export async function logCall(
  ctx: AiContext,
  row: {
    task: string;
    provider: string;
    model: string;
    promptVersion: string | null;
    inputTokens: number;
    outputTokens: number;
    costUsd: number;
    latencyMs: number;
    cacheHit?: boolean;
    status: "ok" | "error" | "invalid_output";
    error?: string;
    inputHash?: string;
  },
): Promise<string> {
  const [r] = await ctx.db
    .insert(aiCalls)
    .values({
      workspaceId: ctx.workspaceId,
      task: row.task,
      provider: row.provider,
      model: row.model,
      promptVersion: row.promptVersion,
      inputTokens: row.inputTokens,
      outputTokens: row.outputTokens,
      costUsd: row.costUsd.toFixed(6),
      latencyMs: row.latencyMs,
      cacheHit: row.cacheHit ?? false,
      status: row.status,
      error: row.error?.slice(0, 500) ?? null,
      inputHash: row.inputHash ?? null,
      createdBy: ctx.userId ?? null,
    })
    .returning({ id: aiCalls.id });
  return r.id;
}

const hashOf = (...parts: unknown[]) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex");

function parseJson(text: string): unknown {
  const t = text
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "");
  return JSON.parse(t);
}

export async function runTask<T extends PromptTask>(
  ctx: AiContext,
  task: T,
  rawInput: z.input<ReturnType<typeof getPrompt<T>>["input"]>,
  rt: AiRuntime = {},
): Promise<{
  output: T extends "chat"
    ? string
    : z.infer<NonNullable<ReturnType<typeof getPrompt<T>>["output"]>>;
  meta: TaskMeta;
}> {
  type Out = T extends "chat"
    ? string
    : z.infer<NonNullable<ReturnType<typeof getPrompt<T>>["output"]>>;
  const prompt = getPrompt(task) as unknown as ReturnType<typeof getPrompt<"summarise">>;
  const input = prompt.input.parse(rawInput);
  const config = await getAiConfig(ctx.db, ctx.workspaceId);
  const status = resolveProvider(config);
  const provider: AiProvider = status.provider;
  const model = status.mock ? "mock" : config.models[task];
  const inputHash = hashOf(provider.id, model, prompt.version, input);
  const sleep = rt.sleep ?? realSleep;
  const started = Date.now();
  const baseMeta = {
    provider: provider.id,
    providerLabel: status.label,
    mock: status.mock,
    model,
    promptVersion: prompt.version,
  };

  if (prompt.cacheable && !rt.bypassCache) {
    const [hit] = await ctx.db.select().from(aiCache).where(eq(aiCache.inputHash, inputHash));
    if (hit) {
      await ctx.db
        .update(aiCache)
        .set({ hits: sql`${aiCache.hits} + 1`, lastHitAt: new Date() })
        .where(eq(aiCache.inputHash, inputHash));
      const callId = await logCall(ctx, {
        task,
        provider: provider.id,
        model,
        promptVersion: prompt.version,
        inputTokens: 0,
        outputTokens: 0,
        costUsd: 0,
        latencyMs: Date.now() - started,
        cacheHit: true,
        status: "ok",
        inputHash,
      });
      const output = JSON.parse(decryptText(hit.outputEncrypted, `ai_cache:${inputHash}`)) as Out;
      return {
        output,
        meta: {
          ...baseMeta,
          cached: true,
          costUsd: 0,
          inputTokens: 0,
          outputTokens: 0,
          latencyMs: Date.now() - started,
          callId,
        },
      };
    }
  }

  await assertBudget(ctx, config, status.mock);

  const messages: ChatMessage[] = prompt.build(input as never);
  const jsonSchema = prompt.output
    ? { name: prompt.jsonName, schema: jsonSchemaOf(prompt as never) }
    : undefined;
  let inTok = 0;
  let outTok = 0;
  let lastIssue = "";
  try {
    for (let attempt = 0; attempt <= MAX_JSON_RETRIES; attempt++) {
      const res = await withBackoff(
        () =>
          provider.complete({
            task,
            model,
            messages,
            jsonSchema,
            maxTokens: prompt.maxTokens,
            mockInput: input,
          }),
        sleep,
      );
      inTok += res.inputTokens;
      outTok += res.outputTokens;
      let output: unknown;
      if (!prompt.output) {
        output = res.text;
      } else {
        try {
          const parsed = prompt.output.safeParse(parseJson(res.text));
          if (parsed.success) output = parsed.data;
          else
            lastIssue = parsed.error.issues
              .slice(0, 3)
              .map((i) => `${i.path.join(".")}: ${i.message}`)
              .join("; ");
        } catch {
          lastIssue = "not valid JSON";
        }
        if (output === undefined) {
          messages.push(
            { role: "assistant", content: res.text.slice(0, 4000) },
            {
              role: "user",
              content: `That answer was rejected (${lastIssue}). Reply again with only JSON that matches the required structure.`,
            },
          );
          continue;
        }
      }
      const cost = costUsd(model, inTok, outTok);
      const latency = Date.now() - started;
      const callId = await logCall(ctx, {
        task,
        provider: provider.id,
        model: res.model || model,
        promptVersion: prompt.version,
        inputTokens: inTok,
        outputTokens: outTok,
        costUsd: cost,
        latencyMs: latency,
        status: "ok",
        inputHash,
        error: !status.mock && !priceKnown(model) ? "price unknown for this model" : undefined,
      });
      if (prompt.cacheable) {
        await ctx.db
          .insert(aiCache)
          .values({
            inputHash,
            task,
            promptVersion: prompt.version,
            model,
            outputEncrypted: encryptText(JSON.stringify(output), `ai_cache:${inputHash}`),
          })
          .onConflictDoNothing();
      }
      if (!status.mock) await checkBudgetAlerts(ctx.db, ctx.workspaceId, config.budgetUsdMonth);
      return {
        output: output as Out,
        meta: {
          ...baseMeta,
          cached: false,
          costUsd: cost,
          inputTokens: inTok,
          outputTokens: outTok,
          latencyMs: latency,
          callId,
        },
      };
    }
    throw new AiError(
      "invalid_output",
      `The model did not return valid JSON for ${task} (${lastIssue})`,
    );
  } catch (e) {
    const err =
      e instanceof AiError
        ? e
        : new AiError("unavailable", e instanceof Error ? e.message : String(e));
    await logCall(ctx, {
      task,
      provider: provider.id,
      model,
      promptVersion: prompt.version,
      inputTokens: inTok,
      outputTokens: outTok,
      costUsd: costUsd(model, inTok, outTok),
      latencyMs: Date.now() - started,
      status: err.code === "invalid_output" ? "invalid_output" : "error",
      error: `${err.code}: ${err.message}`,
      inputHash,
    });
    if (!status.mock && inTok + outTok > 0)
      await checkBudgetAlerts(ctx.db, ctx.workspaceId, config.budgetUsdMonth);
    throw err;
  }
}

export async function embedTexts(ctx: AiContext, texts: string[], rt: AiRuntime = {}) {
  const config = await getAiConfig(ctx.db, ctx.workspaceId);
  const status = resolveProvider(config);
  const provider = status.provider;
  const model = status.mock ? "mock" : config.models.embed;
  const started = Date.now();
  await assertBudget(ctx, config, status.mock);
  try {
    const res = await withBackoff(
      () => provider.embed({ model, input: texts }),
      rt.sleep ?? realSleep,
    );
    const cost = costUsd(model, res.inputTokens, 0);
    await logCall(ctx, {
      task: "embed",
      provider: provider.id,
      model,
      promptVersion: null,
      inputTokens: res.inputTokens,
      outputTokens: 0,
      costUsd: cost,
      latencyMs: Date.now() - started,
      status: "ok",
    });
    if (!status.mock) await checkBudgetAlerts(ctx.db, ctx.workspaceId, config.budgetUsdMonth);
    return { vectors: res.vectors, mock: status.mock, model };
  } catch (e) {
    const err = e instanceof AiError ? e : new AiError("unavailable", String(e));
    await logCall(ctx, {
      task: "embed",
      provider: provider.id,
      model,
      promptVersion: null,
      inputTokens: 0,
      outputTokens: 0,
      costUsd: 0,
      latencyMs: Date.now() - started,
      status: "error",
      error: `${err.code}: ${err.message}`,
    });
    throw err;
  }
}

export async function transcribeAudio(
  ctx: AiContext,
  audio: { data: Uint8Array; filename: string; contentType: string; language?: string },
  rt: AiRuntime = {},
) {
  const config = await getAiConfig(ctx.db, ctx.workspaceId);
  const status = resolveProvider(config);
  const model = status.mock ? "mock" : config.models.transcribe;
  const started = Date.now();
  await assertBudget(ctx, config, status.mock);
  try {
    const res = await withBackoff(
      () =>
        status.provider.transcribe({
          model,
          audio: audio.data,
          filename: audio.filename,
          contentType: audio.contentType,
          language: audio.language,
        }),
      rt.sleep ?? realSleep,
    );
    await logCall(ctx, {
      task: "transcribe",
      provider: status.provider.id,
      model,
      promptVersion: null,
      inputTokens: 0,
      outputTokens: 0,
      costUsd: costUsd(model, 0, 0, res.durationSeconds),
      latencyMs: Date.now() - started,
      status: "ok",
    });
    if (!status.mock) await checkBudgetAlerts(ctx.db, ctx.workspaceId, config.budgetUsdMonth);
    return { text: res.text, durationSeconds: res.durationSeconds, mock: status.mock, model };
  } catch (e) {
    const err = e instanceof AiError ? e : new AiError("unavailable", String(e));
    await logCall(ctx, {
      task: "transcribe",
      provider: status.provider.id,
      model,
      promptVersion: null,
      inputTokens: 0,
      outputTokens: 0,
      costUsd: 0,
      latencyMs: Date.now() - started,
      status: "error",
      error: `${err.code}: ${err.message}`,
    });
    throw err;
  }
}

export { BudgetExceeded, AiError };
