/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Phase 2 part B MCP tools: search and rediscovery, small analytics views, Ask Magnet conversations, AI usage.
 * Docs: docs/mcp-tools/search.md. Every tool runs as the person behind the key; data scope and roles are checked inside the services.
 */
import { z } from "zod";
import { actorFromAuth } from "../../ats/actor";
import { need, type Actor } from "../../ats/ctx";
import * as An from "../../analytics/pipeline";
import { usageSummary } from "../../ai-usage/report";
import { askMagnet, conversationWithCards } from "../../chat/engine";
import * as Store from "../../chat/store";
import { backfill, embeddingCoverage } from "../../search/embed";
import { SearchFilters } from "../../search/query";
import * as S from "../../search/service";
import { registerMcpTool, SCOPE_READ, SCOPE_WRITE, type ToolContext } from "../registry";

const dry_run = z
  .boolean()
  .default(true)
  .describe("true (default) only shows what would happen; set false to do it");
const uuid = z.string().uuid();

function read<Sh extends z.ZodRawShape>(d: {
  name: string;
  group: string;
  title: string;
  description: string;
  shape?: Sh;
  run(a: Actor, args: z.infer<z.ZodObject<Sh>>): Promise<unknown>;
}) {
  registerMcpTool({
    name: d.name,
    group: d.group,
    title: d.title,
    description: d.description,
    scope: SCOPE_READ,
    readOnly: true,
    input: d.shape ? z.object(d.shape) : undefined,
    run: (args: any, ctx: ToolContext) => d.run(actorFromAuth(ctx.db, ctx.auth, "mcp"), args ?? {}),
  });
}
function write<Sh extends z.ZodRawShape>(d: {
  name: string;
  group: string;
  title: string;
  description: string;
  shape?: Sh;
  run(a: Actor, args: z.infer<z.ZodObject<Sh>> & { dry_run: boolean }): Promise<unknown>;
}) {
  registerMcpTool({
    name: d.name,
    group: d.group,
    title: d.title,
    description: `${d.description} Changes data: dry_run defaults to true.`,
    scope: SCOPE_WRITE,
    input: z.object({ ...(d.shape ?? ({} as Sh)), dry_run } as any),
    run: (args: any, ctx: ToolContext) =>
      d.run(actorFromAuth(ctx.db, ctx.auth, "mcp"), { ...args, dry_run: args.dry_run !== false }),
  });
}

// ---- search and rediscovery --------------------------------------------------------------------------------------------------------

read({
  name: "search_candidates",
  group: "search",
  title: "Search candidates by meaning and words",
  description:
    "Hybrid search (meaning plus keywords, fused by reciprocal rank) over the candidates you may see. Filters: city, notice_max_days, exp_min_months, exp_max_months, skills, source, stage, pool_id, consent=future_jobs. Returns reasons for each hit. Contact details are not returned.",
  shape: {
    q: z.string().max(500).default(""),
    mode: z.enum(["hybrid", "semantic", "keyword"]).default("hybrid"),
    limit: z.number().int().min(1).max(50).default(20),
    ...Object.fromEntries(
      Object.entries(SearchFilters.shape).map(([k, v]) => [k, (v as z.ZodType).optional()]),
    ),
  } as any,
  run: (a, x: any) => {
    const { q, mode, limit, ...filters } = x;
    return S.searchCandidates(a, { q, mode, limit, filters });
  },
});
read({
  name: "rediscover_for_job",
  group: "search",
  title: "Find past candidates for a job",
  description:
    "Searches everyone who agreed to be considered for future jobs (consent), embeds the job text and ranks past candidates with reasons (matched skills, similar past roles, earlier applications). People already in the job are left out.",
  shape: {
    job_id: uuid,
    limit: z.number().int().min(1).max(50).default(20),
    city: z.string().optional(),
    notice_max_days: z.number().int().optional(),
    exp_min_months: z.number().int().optional(),
    exp_max_months: z.number().int().optional(),
  },
  run: (a, x) => {
    const { job_id, limit, ...filters } = x;
    return S.rediscoverForJob(a, job_id, { limit, filters });
  },
});
write({
  name: "rediscovery_add_to_job",
  group: "search",
  title: "Add past candidates to a job",
  description:
    'Creates applications with source "Rediscovery" for the chosen candidates. Each is checked again for consent, status, duplicates and your data scope. The dry run lists who would be added and who is skipped.',
  shape: { job_id: uuid, candidate_ids: z.array(uuid).min(1).max(100) },
  run: (a, x) =>
    S.addRediscovered(a, x.job_id, { candidate_ids: x.candidate_ids, dry_run: x.dry_run }),
});
read({
  name: "search_status",
  group: "search",
  title: "Search index status",
  description: "How many candidates have a search vector, and which embedding model is in use.",
  run: async (a) => {
    need(a, "candidates.view");
    return embeddingCoverage(a.db, a.workspaceId);
  },
});
write({
  name: "search_reindex",
  group: "search",
  title: "Rebuild missing search vectors",
  description:
    "Embeds candidates that have no vector or an old one (up to 1,000 per call). Magnet Admin only.",
  run: async (a, x) => {
    need(a, "settings.manage");
    if (x.dry_run) return { dry_run: true, ...(await embeddingCoverage(a.db, a.workspaceId)) };
    return backfill(a.db, a.workspaceId, 1000);
  },
});

// ---- analytics views -----------------------------------------------------------------------------------------------------------------

read({
  name: "analytics_stage_counts",
  group: "analytics",
  title: "Candidates per stage, per open job",
  description:
    "Active candidates by stage for open jobs you can see. Pass stage (for example Screening) to see that stage for every open job.",
  shape: { stage: z.string().max(80).optional(), job_id: uuid.optional() },
  run: (a, x) => An.stageCounts(a, x),
});
read({
  name: "analytics_stuck_candidates",
  group: "analytics",
  title: "Stuck candidates",
  description:
    "Active candidates who waited N days or more in their stage, or passed the stage deadline.",
  shape: {
    days: z.number().int().min(1).max(180).default(7),
    job_id: uuid.optional(),
    limit: z.number().int().min(1).max(50).default(15),
  },
  run: (a, x) => An.stuckCandidates(a, x),
});
read({
  name: "analytics_funnel",
  group: "analytics",
  title: "Funnel of one job",
  description: "Candidates per stage plus totals (active, rejected, withdrawn, hired) for one job.",
  shape: { job_id: uuid },
  run: (a, x) => An.funnel(a, x),
});
read({
  name: "analytics_sources",
  group: "analytics",
  title: "Applications by source",
  description: "Applications and hires by source over the last N days.",
  shape: { days: z.number().int().min(1).max(730).default(90) },
  run: (a, x) => An.sourceBreakdown(a, x),
});

// ---- Ask Magnet ------------------------------------------------------------------------------------------------------------------------

write({
  name: "ask_magnet_ask",
  group: "ask",
  title: "Ask Magnet a question",
  description:
    "Asks the Ask Magnet assistant one question as you. It uses the same closed tool set and safety rules as the chat panel. It saves the messages, writes audit entries and may prepare a confirmation card. A card can only be confirmed by a person in the Magnet web app, never through MCP or an API key.",
  shape: {
    question: z.string().min(1).max(2000),
    conversation_id: uuid.optional(),
    job_id: uuid.optional(),
  },
  run: async (a, x) => {
    if (x.dry_run)
      return { dry_run: true, would: "save your question and the answer in a conversation" };
    return askMagnet(a, {
      message: x.question,
      conversation_id: x.conversation_id,
      context: x.job_id ? { kind: "job", id: x.job_id } : { kind: "page" },
    });
  },
});
read({
  name: "ask_magnet_conversations",
  group: "ask",
  title: "My Ask Magnet conversations",
  description:
    "Your own conversations (titles and dates). Nobody can list anyone else's, not even a Magnet Admin.",
  run: async (a) => ({ conversations: await Store.listConversations(a) }),
});
read({
  name: "ask_magnet_conversation_get",
  group: "ask",
  title: "Read one of my conversations",
  description:
    "The messages of one of your own conversations. Other people's conversations look like they do not exist.",
  shape: { id: uuid },
  run: (a, x) => conversationWithCards(a, x.id),
});
write({
  name: "ask_magnet_conversation_delete",
  group: "ask",
  title: "Delete one of my conversations",
  description: "Deletes one of your own conversations for good.",
  shape: { id: uuid },
  run: async (a, x) => {
    await Store.ownConversation(a, x.id);
    if (x.dry_run) return { dry_run: true, would: "delete this conversation" };
    return Store.deleteConversation(a, x.id);
  },
});

// ---- AI usage ---------------------------------------------------------------------------------------------------------------------------

read({
  name: "ai_usage_summary",
  group: "analytics",
  title: "AI usage and cost",
  description:
    "Calls, tokens, cost, cache hit rate and latency by task, day, person and job, with the monthly budget. Magnet Admin only. No prompts or answers.",
  shape: {
    from: z.string().date().optional(),
    to: z.string().date().optional(),
    task: z.string().optional(),
    user_id: uuid.optional(),
    job_id: uuid.optional(),
  },
  run: (a, x) => usageSummary(a, x),
});
