/** One model step of Ask Magnet: provider call (real, mock or a test double), JSON validation with one correction retry, cost log and job/conversation tag. */
import { z } from "zod";
import type { Db } from "../db/client";
import { aiCallTags } from "../db/schema";
import { getAiConfig, resolveProvider } from "../ai/config";
import { costUsd } from "../ai/costs";
import { AiError } from "../ai/errors";
import { assertBudget, logCall } from "../ai/gateway";
import type { ChatMessage } from "../ai/types";
import type { AgentStep, MockAgentInput } from "./mock-agent";

export const ASK_PROMPT_VERSION = "ask_magnet.v1";

export const AgentStepSchema = z.object({
  action: z.enum(["tool", "answer"]),
  tool: z.string().nullable(),
  args_json: z.string().nullable(),
  answer: z.string().nullable(),
});

const strip = (t: string) =>
  t
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "");

export interface StepResult {
  step: AgentStep;
  mock: boolean;
  model: string;
  costUsd: number;
  callId: string;
}

export async function llmStep(
  ctx: { db: Db; workspaceId: string; userId: string },
  args: {
    messages: ChatMessage[];
    agent: MockAgentInput;
    conversationId: string;
    jobId: string | null;
  },
): Promise<StepResult> {
  const config = await getAiConfig(ctx.db, ctx.workspaceId);
  const st = resolveProvider(config);
  const model = st.mock ? "mock" : config.models.chat;
  await assertBudget(ctx, config, st.mock);
  const started = Date.now();
  const messages = [...args.messages];
  let inTok = 0;
  let outTok = 0;
  let issue = "";
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await st.provider.complete({
        task: "chat",
        model,
        messages,
        jsonSchema: { name: "ask_step", schema: schemaJson() },
        maxTokens: 900,
        temperature: 0.2,
        mockInput: { agent: args.agent },
      });
      inTok += res.inputTokens;
      outTok += res.outputTokens;
      try {
        const parsed = AgentStepSchema.safeParse(JSON.parse(strip(res.text)));
        if (parsed.success) {
          const callId = await logCall(ctx, {
            task: "chat",
            provider: st.provider.id,
            model: res.model || model,
            promptVersion: ASK_PROMPT_VERSION,
            inputTokens: inTok,
            outputTokens: outTok,
            costUsd: costUsd(model, inTok, outTok),
            latencyMs: Date.now() - started,
            status: "ok",
          });
          await ctx.db
            .insert(aiCallTags)
            .values({
              callId,
              workspaceId: ctx.workspaceId,
              jobId: args.jobId,
              conversationId: args.conversationId,
              feature: "ask_magnet",
            })
            .onConflictDoNothing();
          return {
            step: parsed.data,
            mock: st.mock,
            model,
            costUsd: costUsd(model, inTok, outTok),
            callId,
          };
        }
        issue = parsed.error.issues
          .slice(0, 2)
          .map((i) => i.message)
          .join("; ");
      } catch {
        issue = "not valid JSON";
      }
      messages.push(
        { role: "assistant", content: res.text.slice(0, 1500) },
        {
          role: "user",
          content: `That reply was rejected (${issue}). Reply again with only the JSON object.`,
        },
      );
    }
    throw new AiError("invalid_output", `The assistant did not return a usable step (${issue})`);
  } catch (e) {
    const err =
      e instanceof AiError
        ? e
        : new AiError("unavailable", e instanceof Error ? e.message : String(e));
    await logCall(ctx, {
      task: "chat",
      provider: st.provider.id,
      model,
      promptVersion: ASK_PROMPT_VERSION,
      inputTokens: inTok,
      outputTokens: outTok,
      costUsd: costUsd(model, inTok, outTok),
      latencyMs: Date.now() - started,
      status: err.code === "invalid_output" ? "invalid_output" : "error",
      error: `${err.code}: ${err.message}`.slice(0, 300),
    });
    throw err;
  }
}

function schemaJson(): Record<string, unknown> {
  const s = z.toJSONSchema(AgentStepSchema) as Record<string, unknown>;
  delete s.$schema;
  return s;
}
