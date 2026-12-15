/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Phase 2 part B REST resources: candidate search, rediscovery, small analytics views, Ask Magnet (chat, history, confirmation cards, settings),
 * AI usage. Thin: validation here, rules in src/server/{search,chat,analytics,ai-usage}. Docs: docs/SEARCH_ASK.md, docs/mcp-tools/search.md.
 */
import { z } from "zod";
import { usageCsv, usageSummary, UsageQuery } from "../ai-usage/report";
import * as An from "../analytics/pipeline";
import { actorFromAuth } from "../ats/actor";
import { audit, E, need, type Actor } from "../ats/ctx";
import { getAiConfig, saveAiConfig, resolveProvider, DEFAULT_MODELS } from "../ai/config";
import { AskInput, cancelAction, confirmAction, conversationWithCards } from "../chat/engine";
import { askMagnet } from "../chat/engine";
import { AskConfigSchema, getAskConfig, saveAskConfig } from "../chat/config";
import * as Store from "../chat/store";
import { ASK_TOOLS } from "../chat/tools";
import { backfill, embeddingCoverage } from "../search/embed";
import { SearchFilters } from "../search/query";
import * as S from "../search/service";
import { defineRoute, type RouteContext } from "./router";

const Obj = z.record(z.string(), z.unknown());
const actor = (ctx: RouteContext<any, any>): Actor =>
  actorFromAuth(
    ctx.db,
    ctx.auth,
    ctx.auth.keyId.startsWith("session:") ? "web" : "api",
    ctx.request.headers.get("x-forwarded-for")?.split(",")[0]?.trim(),
  );
/** Confirming or cancelling a card is a human click in the web app; API keys, agents and MCP never do it. */
function needWebSession(ctx: RouteContext<any, any>, verb: string) {
  if (!ctx.auth.keyId.startsWith("session:"))
    throw E.forbidden(
      `Only a person signed in to the Magnet web app can ${verb} a prepared change. API keys and agents cannot.`,
    );
}
type Def = Parameters<typeof defineRoute>[0];
const r = (
  d: Omit<Def, "handler" | "response" | "tag"> & {
    tag?: string;
    response?: z.ZodType;
    handler: (a: Actor, ctx: RouteContext<any, any>) => Promise<any>;
  },
) =>
  defineRoute({
    ...d,
    tag: d.tag ?? "Search",
    response: d.response ?? Obj,
    async handler(ctx) {
      const out = await d.handler(actor(ctx), ctx);
      if (out && typeof out === "object" && "__list" in out)
        return { data: out.data, next_cursor: null };
      return { data: out };
    },
  } as Def);

const csvList = z
  .string()
  .optional()
  .transform((v) =>
    v
      ? v
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : undefined,
  );
const intOpt = z.coerce.number().int().optional();

// ---- search ----------------------------------------------------------------------------------------------------------------------------

r({
  method: "GET",
  path: "/search/candidates",
  operationId: "searchCandidates",
  summary: "Search candidates by meaning and words (hybrid), with filters and reasons",
  scope: "read",
  query: z.object({
    q: z.string().max(500).default(""),
    mode: z.enum(["hybrid", "semantic", "keyword"]).default("hybrid"),
    limit: z.coerce.number().int().min(1).max(50).default(20),
    city: z.string().optional(),
    notice_max_days: intOpt,
    exp_min_months: intOpt,
    exp_max_months: intOpt,
    skills: csvList,
    source: z.string().optional(),
    stage: z.string().optional(),
    pool_id: z.string().uuid().optional(),
    consent: z.enum(["any", "future_jobs"]).default("any"),
  }),
  handler: async (a, c) => {
    const { q, mode, limit, ...filters } = c.query;
    return S.searchCandidates(a, { q, mode, limit, filters: SearchFilters.parse(filters) });
  },
});
r({
  method: "GET",
  path: "/jobs/{id}/rediscover",
  operationId: "rediscoverForJob",
  summary: "Past candidates (consent for future jobs) who may fit this job, with reasons",
  scope: "read",
  query: z.object({
    limit: z.coerce.number().int().min(1).max(50).default(30),
    city: z.string().optional(),
    notice_max_days: intOpt,
    exp_min_months: intOpt,
    exp_max_months: intOpt,
    skills: csvList,
    source: z.string().optional(),
    pool_id: z.string().uuid().optional(),
  }),
  handler: (a, c) => {
    const { limit, ...filters } = c.query;
    return S.rediscoverForJob(a, c.params.id, { limit, filters });
  },
});
r({
  method: "POST",
  path: "/jobs/{id}/rediscover/add",
  operationId: "addRediscovered",
  summary:
    'Add past candidates to the job (source "Rediscovery"); dry_run shows who would be added or skipped',
  scope: "write",
  body: z.object({
    candidate_ids: z.array(z.string().uuid()).min(1).max(100),
    dry_run: z.boolean().optional(),
  }),
  handler: (a, c) => S.addRediscovered(a, c.params.id, c.body),
});
r({
  method: "GET",
  path: "/search/status",
  operationId: "searchStatus",
  summary: "Search index coverage and embedding model",
  scope: "read",
  handler: async (a) => {
    need(a, "candidates.view");
    return embeddingCoverage(a.db, a.workspaceId);
  },
});
r({
  method: "POST",
  path: "/search/reindex",
  operationId: "searchReindex",
  summary: "Embed candidates that are missing or out of date (Magnet Admin)",
  scope: "write",
  body: z.object({ dry_run: z.boolean().optional() }),
  handler: async (a, c) => {
    need(a, "settings.manage");
    if (c.body.dry_run) return { dry_run: true, ...(await embeddingCoverage(a.db, a.workspaceId)) };
    const out = await backfill(a.db, a.workspaceId, 1000);
    await audit(a, "search.reindexed", "workspace", a.workspaceId, undefined, {
      processed: out.processed,
    });
    return out;
  },
});

// ---- analytics views ------------------------------------------------------------------------------------------------------------------

r({
  method: "GET",
  path: "/analytics/stage-counts",
  operationId: "analyticsStageCounts",
  summary: "Active candidates per stage for open jobs (filter by stage name or job)",
  scope: "read",
  tag: "Analytics",
  query: An.StageCountsInput,
  handler: (a, c) => An.stageCounts(a, c.query),
});
r({
  method: "GET",
  path: "/analytics/stuck",
  operationId: "analyticsStuck",
  summary: "Candidates waiting N days or more in a stage",
  scope: "read",
  tag: "Analytics",
  query: z.object({
    days: z.coerce.number().int().min(1).max(180).default(7),
    job_id: z.string().uuid().optional(),
    limit: z.coerce.number().int().min(1).max(50).default(15),
  }),
  handler: (a, c) => An.stuckCandidates(a, c.query),
});
r({
  method: "GET",
  path: "/analytics/funnel",
  operationId: "analyticsFunnel",
  summary: "Stage counts and totals of one job",
  scope: "read",
  tag: "Analytics",
  query: z.object({ job_id: z.string().uuid() }),
  handler: (a, c) => An.funnel(a, c.query),
});
r({
  method: "GET",
  path: "/analytics/sources",
  operationId: "analyticsSources",
  summary: "Applications and hires by source",
  scope: "read",
  tag: "Analytics",
  query: z.object({ days: z.coerce.number().int().min(1).max(730).default(90) }),
  handler: (a, c) => An.sourceBreakdown(a, c.query),
});

// ---- AI usage -------------------------------------------------------------------------------------------------------------------------

r({
  method: "GET",
  path: "/ai-usage/summary",
  operationId: "aiUsageSummary",
  summary:
    "AI calls, tokens, cost, cache hit rate and latency by task, day, person and job, with the budget (Magnet Admin)",
  scope: "read",
  tag: "Analytics",
  query: UsageQuery,
  handler: (a, c) => usageSummary(a, c.query),
});
r({
  method: "GET",
  path: "/ai-usage/export",
  operationId: "aiUsageExport",
  summary: "The same calls as CSV text (no prompts or answers)",
  scope: "read",
  tag: "Analytics",
  query: UsageQuery,
  handler: (a, c) => usageCsv(a, c.query),
});

// ---- Ask Magnet -----------------------------------------------------------------------------------------------------------------------

const ask = (d: Omit<Parameters<typeof r>[0], "tag">) => r({ ...d, tag: "Ask Magnet" } as any);

ask({
  method: "GET",
  path: "/ask/config",
  operationId: "getAskConfig",
  summary:
    "Ask Magnet settings, the model and the fixed tool list (anyone signed in sees whether it is on)",
  scope: "read",
  handler: async (a) => {
    const cfg = await getAskConfig(a.db, a.workspaceId);
    const ai = await getAiConfig(a.db, a.workspaceId);
    const st = resolveProvider(ai);
    return {
      enabled: cfg.enabled,
      per_user_daily_usd: cfg.perUserDailyUsd,
      per_minute: cfg.perMinute,
      model: st.mock ? "mock" : ai.models.chat,
      provider: st.label,
      mock: st.mock,
      tools: ASK_TOOLS.map((t) => ({ ...t, enabled: !cfg.disabledTools.includes(t.name) })),
      retention_days: Store.RETENTION_DAYS,
    };
  },
});
ask({
  method: "PUT",
  path: "/ask/config",
  operationId: "setAskConfig",
  summary:
    "Change Ask Magnet settings (Magnet Admin): on or off, limits, chat model, tools switched off",
  scope: "write",
  body: z.object({
    enabled: z.boolean().optional(),
    per_user_daily_usd: z.number().min(0).max(1000).optional(),
    per_minute: z.number().int().min(1).max(120).optional(),
    model: z.string().trim().min(1).max(80).optional(),
    disabled_tools: z.array(z.string()).optional(),
  }),
  handler: async (a, c) => {
    need(a, "settings.manage");
    const cur = await getAskConfig(a.db, a.workspaceId);
    const known = new Set(ASK_TOOLS.map((t) => t.name));
    if (c.body.disabled_tools?.some((n: string) => !known.has(n)))
      throw E.invalid("Unknown tool name");
    const next = AskConfigSchema.parse({
      enabled: c.body.enabled ?? cur.enabled,
      perUserDailyUsd: c.body.per_user_daily_usd ?? cur.perUserDailyUsd,
      perMinute: c.body.per_minute ?? cur.perMinute,
      disabledTools: c.body.disabled_tools ?? cur.disabledTools,
    });
    await saveAskConfig(a.db, a.workspaceId, next, a.userId ?? undefined);
    if (c.body.model) {
      const ai = await getAiConfig(a.db, a.workspaceId);
      await saveAiConfig(
        a.db,
        a.workspaceId,
        { ...ai, models: { ...DEFAULT_MODELS[ai.provider], ...ai.models, chat: c.body.model } },
        a.userId ?? undefined,
      );
    }
    await audit(a, "ask.settings_changed", "settings", "ask.config", cur, {
      ...next,
      model: c.body.model,
    });
    return { ok: true };
  },
});
ask({
  method: "GET",
  path: "/ask/conversations",
  operationId: "listAskConversations",
  summary: "Your own Ask Magnet conversations (nobody else's, whatever the role)",
  scope: "read",
  handler: async (a) => ({ __list: true, data: await Store.listConversations(a) }),
});
ask({
  method: "DELETE",
  path: "/ask/conversations",
  operationId: "deleteAllAskConversations",
  summary: "Delete all of your own conversations",
  scope: "write",
  handler: async (a) => {
    const out = await Store.deleteAllMine(a);
    await audit(a, "ask.history_deleted", "conversation", "all", undefined, out);
    return out;
  },
});
ask({
  method: "GET",
  path: "/ask/conversations/{id}",
  operationId: "getAskConversation",
  summary: "One of your conversations with its messages and confirmation cards",
  scope: "read",
  handler: (a, c) => conversationWithCards(a, c.params.id),
});
ask({
  method: "DELETE",
  path: "/ask/conversations/{id}",
  operationId: "deleteAskConversation",
  summary: "Delete one of your conversations",
  scope: "write",
  handler: async (a, c) => {
    const out = await Store.deleteConversation(a, c.params.id);
    await audit(a, "ask.conversation_deleted", "conversation", c.params.id);
    return out;
  },
});
ask({
  method: "POST",
  path: "/ask/messages",
  operationId: "askMagnet",
  summary:
    "Ask a question (new conversation unless conversation_id is given). Changes come back as a confirmation card.",
  scope: "write",
  body: AskInput,
  handler: (a, c) => askMagnet(a, c.body),
});
ask({
  method: "POST",
  path: "/ask/actions/{id}/confirm",
  operationId: "confirmAskAction",
  summary:
    "Confirm a prepared change; runs it now as you. Only a person signed in to the web app can do this, API keys and agents get 403",
  scope: "write",
  body: z.object({}).optional(),
  handler: (a, c) => {
    needWebSession(c, "confirm");
    return confirmAction(a, c.params.id);
  },
});
ask({
  method: "POST",
  path: "/ask/actions/{id}/cancel",
  operationId: "cancelAskAction",
  summary: "Cancel a prepared change. Only a person signed in to the web app can do this",
  scope: "write",
  body: z.object({}).optional(),
  handler: (a, c) => {
    needWebSession(c, "cancel");
    return cancelAction(a, c.params.id);
  },
});
