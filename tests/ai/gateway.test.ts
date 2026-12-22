import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import { aiCalls } from "../../src/server/db/schema";
import { runTask, embedTexts, transcribeAudio } from "../../src/server/ai/gateway";
import {
  DEFAULT_MODELS,
  defaultConfig,
  getAiConfig,
  saveAiConfig,
  setProviderOverride,
} from "../../src/server/ai/config";
import { OpenAiProvider } from "../../src/server/ai/providers/openai";
import { AnthropicProvider } from "../../src/server/ai/providers/anthropic";
import { acceptsTemperature, alwaysThinks } from "../../src/server/ai/providers/anthropic-models";
import { priceKnown } from "../../src/server/ai/costs";
import { MockProvider } from "../../src/server/ai/providers/mock";
import { BudgetExceeded } from "../../src/server/ai/errors";
import { setBudgetAlertHook } from "../../src/server/ai/budget";

const t = setupTestDb("ai");
const sleep = async () => {};
const ctx = () => ({ db: t.db, workspaceId: t.workspaceId });
const summaryJson = JSON.stringify({ summary: "Good fit.", highlights: ["sql"] });
const chatReply = (content: string, usage = { prompt_tokens: 1000, completion_tokens: 500 }) =>
  new Response(
    JSON.stringify({ model: "gpt-4.1-mini", choices: [{ message: { content } }], usage }),
    { status: 200 },
  );

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(async () => {
  await t.sql`delete from ai_calls`;
  await t.sql`delete from ai_cache`;
  await t.sql`delete from settings`;
  fetchMock = vi.fn();
  setProviderOverride(new OpenAiProvider("sk-test", fetchMock as unknown as typeof fetch));
});
afterEach(() => setProviderOverride(undefined));

describe("OpenAI adapter through the gateway", () => {
  it("returns validated structured output, sends store:false and a JSON schema, and logs cost", async () => {
    fetchMock.mockResolvedValueOnce(chatReply(summaryJson));
    const r = await runTask(
      ctx(),
      "summarise",
      { text: "A candidate with SQL skills." },
      { sleep },
    );
    expect(r.output.summary).toBe("Good fit.");
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.store).toBe(false);
    expect(body.response_format.type).toBe("json_schema");
    expect(body.response_format.json_schema.strict).toBe(true);
    expect(body.messages[1].content).toMatch(/<<DATA text/);
    expect(fetchMock.mock.calls[0][1].headers.authorization).toBe("Bearer sk-test");
    const [row] = await t.db.select().from(aiCalls);
    expect(row.task).toBe("summarise");
    expect(row.inputTokens).toBe(1000);
    expect(Number(row.costUsd)).toBeCloseTo((1000 * 0.4 + 500 * 1.6) / 1e6, 8);
    expect(row.promptVersion).toBe("summarise.v1");
  });

  it("retries once on invalid JSON with a correction, then succeeds", async () => {
    fetchMock
      .mockResolvedValueOnce(chatReply("not json at all"))
      .mockResolvedValueOnce(chatReply(summaryJson));
    const r = await runTask(ctx(), "summarise", { text: "abc" }, { sleep });
    expect(r.output.highlights).toEqual(["sql"]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const second = JSON.parse(fetchMock.mock.calls[1][1].body);
    expect(second.messages.at(-1).content).toMatch(/rejected/);
    expect(r.meta.inputTokens).toBe(2000);
  });

  it("gives up with invalid_output after repeated bad JSON and logs it", async () => {
    fetchMock.mockImplementation(async () => chatReply('{"summary": 5}'));
    await expect(runTask(ctx(), "summarise", { text: "abc" }, { sleep })).rejects.toMatchObject({
      code: "invalid_output",
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const [row] = await t.db.select().from(aiCalls);
    expect(row.status).toBe("invalid_output");
  });

  it("backs off on 429 and 5xx then succeeds", async () => {
    const waits: number[] = [];
    fetchMock
      .mockResolvedValueOnce(new Response("{}", { status: 429, headers: { "retry-after": "2" } }))
      .mockResolvedValueOnce(new Response("{}", { status: 503 }))
      .mockResolvedValueOnce(chatReply(summaryJson));
    await runTask(
      ctx(),
      "summarise",
      { text: "abc" },
      { sleep: async (ms) => void waits.push(ms) },
    );
    expect(waits).toEqual([2000, 2000]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("does not retry an auth error", async () => {
    fetchMock.mockResolvedValue(new Response("{}", { status: 401 }));
    await expect(runTask(ctx(), "summarise", { text: "abc" }, { sleep })).rejects.toMatchObject({
      code: "auth",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("answers repeat inputs from the cache without calling the provider", async () => {
    fetchMock.mockResolvedValue(chatReply(summaryJson));
    await runTask(ctx(), "summarise", { text: "same" }, { sleep });
    const again = await runTask(ctx(), "summarise", { text: "same" }, { sleep });
    expect(again.meta.cached).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const rows = await t.db.select().from(aiCalls).where(eq(aiCalls.cacheHit, true));
    expect(rows).toHaveLength(1);
    expect(Number(rows[0].costUsd)).toBe(0);
    const [c] = await t.sql`select output_encrypted from ai_cache`;
    expect(c.output_encrypted).toMatch(/^enc:v1:/);
  });

  it("stops hard at the monthly budget and alerts at 80% and 100%", async () => {
    const alerts: number[] = [];
    setBudgetAlertHook((a) => void alerts.push(a.level));
    await saveAiConfig(t.db, t.workspaceId, { ...defaultConfig(), budgetUsdMonth: 0.01 });
    // one call costs 0.0012: make it big to cross 80% (0.008) then 100% (0.01)
    fetchMock.mockImplementation(async () =>
      chatReply(summaryJson, { prompt_tokens: 15000, completion_tokens: 1500 }),
    ); // 0.0084
    await runTask(ctx(), "summarise", { text: "one" }, { sleep });
    expect(alerts).toEqual([80]);
    await runTask(ctx(), "summarise", { text: "two" }, { sleep });
    expect(alerts).toEqual([80, 100]);
    await expect(runTask(ctx(), "summarise", { text: "three" }, { sleep })).rejects.toBeInstanceOf(
      BudgetExceeded,
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("embeds and transcribes through the provider", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: [
            { index: 1, embedding: [0, 1] },
            { index: 0, embedding: [1, 0] },
          ],
          model: "text-embedding-3-small",
          usage: { prompt_tokens: 10 },
        }),
      ),
    );
    const e = await embedTexts(ctx(), ["a", "b"], { sleep });
    expect(e.vectors).toEqual([
      [1, 0],
      [0, 1],
    ]);
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ text: "hello there", duration: 30 })),
    );
    const tr = await transcribeAudio(
      ctx(),
      { data: new Uint8Array([1, 2, 3]), filename: "a.mp3", contentType: "audio/mpeg" },
      { sleep },
    );
    expect(tr.text).toBe("hello there");
    expect(fetchMock.mock.calls[1][1].body).toBeInstanceOf(FormData);
    const rows = await t.db.select().from(aiCalls);
    expect(rows.map((r) => r.task).sort()).toEqual(["embed", "transcribe"]);
  });
});

describe("Anthropic adapter", () => {
  it("uses a forced tool call for structured output", async () => {
    const f = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          model: "claude-haiku-4-5",
          content: [{ type: "tool_use", input: JSON.parse(summaryJson) }],
          usage: { input_tokens: 10, output_tokens: 5 },
        }),
      ),
    );
    setProviderOverride(new AnthropicProvider("k", f as unknown as typeof fetch));
    const r = await runTask(ctx(), "summarise", { text: "abc" }, { sleep });
    expect(r.output.summary).toBe("Good fit.");
    const body = JSON.parse(f.mock.calls[0][1].body);
    expect(body.tool_choice.type).toBe("tool");
    expect(f.mock.calls[0][1].headers["x-api-key"]).toBe("k");
    expect(typeof body.system).toBe("string");
  });
});

describe("Anthropic adapter on Claude 5 and later", () => {
  const reply = (over: Record<string, unknown> = {}) =>
    vi.fn().mockImplementation(
      async () =>
        new Response(
          JSON.stringify({
            model: "claude-sonnet-5-6",
            stop_reason: "end_turn",
            content: [
              { type: "thinking", thinking: "" },
              { type: "text", text: summaryJson },
            ],
            usage: { input_tokens: 10, output_tokens: 5 },
            ...over,
          }),
        ),
    );
  const ask = (f: ReturnType<typeof reply>, model = "claude-sonnet-5-6") =>
    new AnthropicProvider("k", f as unknown as typeof fetch).complete({
      task: "summarise",
      model,
      messages: [{ role: "user", content: "abc" }],
      maxTokens: 800,
      jsonSchema: {
        name: "score",
        schema: {
          type: "object",
          properties: { minimum: { type: "integer", minimum: 0, maximum: 10 } },
          required: ["minimum"],
        },
      },
    });

  it("sends the schema as a structured output, without a forced tool or a temperature", async () => {
    const f = reply();
    expect((await ask(f)).text).toBe(summaryJson);
    const body = JSON.parse(f.mock.calls[0][1].body);
    expect(body).not.toHaveProperty("temperature");
    expect(body).not.toHaveProperty("tool_choice");
    expect(body.max_tokens).toBeGreaterThan(800);
    expect(body.output_config.format).toEqual({
      type: "json_schema",
      schema: {
        type: "object",
        properties: {
          minimum: { type: "integer", description: "(minimum: 0, maximum: 10)" },
        },
        required: ["minimum"],
        additionalProperties: false,
      },
    });
  });

  it("keeps the forced tool and the temperature for older models", async () => {
    const f = reply();
    await ask(f, "claude-haiku-4-5-20251001");
    const body = JSON.parse(f.mock.calls[0][1].body);
    expect(body.temperature).toBe(0.2);
    expect(body.tool_choice.type).toBe("tool");
    expect(body.max_tokens).toBe(800);
  });

  it("drops only the temperature on Claude 4.7 and 4.8", () => {
    expect(acceptsTemperature("claude-opus-4-8")).toBe(false);
    expect(alwaysThinks("claude-opus-4-8")).toBe(false);
    expect(acceptsTemperature("claude-opus-4-20250514")).toBe(true);
    expect(alwaysThinks("claude-opus-5")).toBe(true);
  });

  it("does not read an answer that was declined or never matched the schema", async () => {
    await expect(ask(reply({ stop_reason: "refusal" }))).rejects.toMatchObject({
      code: "bad_request",
    });
    await expect(ask(reply({ stop_reason: "schema_enforcement_failed" }))).rejects.toMatchObject({
      retryable: true,
    });
  });

  it("swaps a retired model saved in the settings for its replacement", async () => {
    const saved = defaultConfig();
    saved.provider = "anthropic";
    saved.models = { ...DEFAULT_MODELS.anthropic, score_match: "claude-sonnet-4-5" };
    await saveAiConfig(t.db, ctx().workspaceId, saved);
    expect((await getAiConfig(t.db, ctx().workspaceId)).models.score_match).toBe(
      "claude-sonnet-5-6",
    );
  });

  it("has a price for every default model", () => {
    for (const models of Object.values(DEFAULT_MODELS))
      for (const model of Object.values(models)) expect(priceKnown(model), model).toBe(true);
  });
});

describe("Mock provider", () => {
  it("makes every task work offline and is labelled", async () => {
    setProviderOverride(new MockProvider());
    const resume =
      "Asha Rao\nBackend engineer\nasha.rao@example.com\n6 years of SQL, Postgres and Node.";
    const p = await runTask(ctx(), "parse_resume", { text: resume }, { sleep });
    expect(p.meta.providerLabel).toBe("Mock AI (no key set)");
    expect(p.output.email).toBe("asha.rao@example.com");
    expect(p.output.skills).toContain("SQL");
    const s = await runTask(
      ctx(),
      "score_match",
      {
        jobTitle: "Engineer",
        criteria: [{ key: "sql", label: "SQL", weight: 1 }],
        resumeText: resume,
      },
      { sleep },
    );
    expect(s.output.criteria[0].score).toBeGreaterThan(0);
    await runTask(
      ctx(),
      "write_message",
      {
        purpose: "invite you to a call",
        candidateFirstName: "Asha",
        jobTitle: "Engineer",
        channel: "email",
      },
      { sleep },
    );
    await runTask(ctx(), "jd_write", { title: "Engineer", notes: "n", skills: ["sql"] }, { sleep });
    const c = await runTask(ctx(), "chat", { message: "hi" }, { sleep });
    expect(c.output).toMatch(/mock/i);
    const e1 = (await embedTexts(ctx(), ["sql postgres engineer"])).vectors[0];
    const e2 = (await embedTexts(ctx(), ["sql postgres engineer"])).vectors[0];
    expect(e1).toEqual(e2);
    expect(e1).toHaveLength(1536);
  });
});
