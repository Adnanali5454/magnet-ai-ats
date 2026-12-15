/* eslint-disable @typescript-eslint/no-explicit-any */
/** AI cost dashboard data (plan 9.5, 10): reads ai_calls. Never returns prompts or answers, only counts, tokens, cost, latency and who/what. */
import { sql } from "drizzle-orm";
import { z } from "zod";
import { monthKey, monthStart } from "../ai/budget";
import { getAiConfig } from "../ai/config";
import { audit, need, type Actor } from "../ats/ctx";
import { getSetting } from "../services/settings";

export const UsageQuery = z.object({
  from: z.string().date().optional(),
  to: z.string().date().optional(),
  task: z.string().max(40).optional(),
  user_id: z.string().uuid().optional(),
  job_id: z.string().uuid().optional(),
});
export type UsageQuery = z.input<typeof UsageQuery>;

const DAY = 86_400_000;
function range(q: z.output<typeof UsageQuery>) {
  const to = q.to ? new Date(`${q.to}T00:00:00+05:30`) : new Date(Date.now());
  const toEnd = q.to ? new Date(to.getTime() + DAY) : new Date(to.getTime() + 1);
  const from = q.from ? new Date(`${q.from}T00:00:00+05:30`) : new Date(toEnd.getTime() - 30 * DAY);
  return { from, to: toEnd };
}

const num = (v: unknown) => Number(v ?? 0);
const round = (v: number, d = 4) => Math.round(v * 10 ** d) / 10 ** d;

export async function usageSummary(actor: Actor, raw: UsageQuery = {}) {
  need(actor, "ai.usage");
  const q = UsageQuery.parse(raw);
  const { from, to } = range(q);
  const where = sql`c.workspace_id = ${actor.workspaceId} and c.created_at >= ${from.toISOString()}::timestamptz and c.created_at < ${to.toISOString()}::timestamptz
    ${q.task ? sql`and c.task = ${q.task}` : sql``}
    ${q.user_id ? sql`and c.created_by = ${q.user_id}` : sql``}
    ${q.job_id ? sql`and t.job_id = ${q.job_id}` : sql``}`;
  const from_ = sql`from ai_calls c left join ai_call_tags t on t.call_id = c.id`;
  const [totals] = [
    ...(await actor.db.execute<any>(sql`
      select count(*)::int calls, coalesce(sum(c.cost_usd), 0) cost, coalesce(sum(c.input_tokens), 0)::bigint input_tokens,
        coalesce(sum(c.output_tokens), 0)::bigint output_tokens, count(*) filter (where c.cache_hit)::int cache_hits,
        count(*) filter (where c.status <> 'ok')::int errors, coalesce(avg(c.latency_ms) filter (where not c.cache_hit), 0) avg_latency,
        coalesce(percentile_cont(0.95) within group (order by c.latency_ms) filter (where not c.cache_hit), 0) p95_latency
      ${from_} where ${where}`)),
  ];
  const byTask = [
    ...(await actor.db.execute<any>(sql`
      select c.task, count(*)::int calls, coalesce(sum(c.cost_usd), 0) cost, coalesce(sum(c.input_tokens), 0)::bigint input_tokens,
        coalesce(sum(c.output_tokens), 0)::bigint output_tokens, count(*) filter (where c.cache_hit)::int cache_hits,
        coalesce(avg(c.latency_ms) filter (where not c.cache_hit), 0) avg_latency
      ${from_} where ${where} group by c.task order by cost desc, calls desc`)),
  ];
  const byDay = [
    ...(await actor.db.execute<any>(sql`
      select to_char(date_trunc('day', c.created_at at time zone 'Asia/Kolkata'), 'YYYY-MM-DD') as day, count(*)::int calls, coalesce(sum(c.cost_usd), 0) cost
      ${from_} where ${where} group by 1 order by 1`)),
  ];
  const byUser = [
    ...(await actor.db.execute<any>(sql`
      select c.created_by user_id, coalesce(u.name, 'Background jobs') name, count(*)::int calls, coalesce(sum(c.cost_usd), 0) cost
      from ai_calls c left join ai_call_tags t on t.call_id = c.id left join users u on u.id = c.created_by
      where ${where} group by c.created_by, u.name order by cost desc, calls desc limit 25`)),
  ];
  const byJob = [
    ...(await actor.db.execute<any>(sql`
      select t.job_id, j.code || ' ' || j.title as title, count(*)::int calls, coalesce(sum(c.cost_usd), 0) cost
      from ai_calls c join ai_call_tags t on t.call_id = c.id left join jobs j on j.id = t.job_id
      where ${where} and t.job_id is not null group by t.job_id, j.code, j.title order by cost desc, calls desc limit 25`)),
  ];
  const byModel = [
    ...(await actor.db.execute<any>(sql`
      select c.model, count(*)::int calls, coalesce(sum(c.cost_usd), 0) cost
      ${from_} where ${where} group by c.model order by cost desc, calls desc`)),
  ];
  const top = [
    ...(await actor.db.execute<any>(sql`
      select c.id, c.created_at, c.task, c.model, c.cost_usd, c.input_tokens, c.output_tokens, c.latency_ms, c.cache_hit, c.status, coalesce(u.name, 'Background jobs') who
      from ai_calls c left join ai_call_tags t on t.call_id = c.id left join users u on u.id = c.created_by
      where ${where} order by c.cost_usd desc, c.latency_ms desc limit 10`)),
  ];
  const cfg = await getAiConfig(actor.db, actor.workspaceId);
  const spent = num(
    [
      ...(await actor.db.execute<any>(
        sql`select coalesce(sum(cost_usd), 0) s from ai_calls where workspace_id = ${actor.workspaceId} and created_at >= ${monthStart().toISOString()}::timestamptz`,
      )),
    ][0]?.s,
  );
  const sent = Number(
    (await getSetting(actor.db, actor.workspaceId, `ai.budget_alert.${monthKey()}`)) ?? 0,
  );
  const cap = cfg.budgetUsdMonth;
  const pct = cap > 0 ? (spent / cap) * 100 : 0;
  const calls = num(totals.calls);
  return {
    range: { from: from.toISOString(), to: to.toISOString() },
    totals: {
      calls,
      cost_usd: round(num(totals.cost), 4),
      input_tokens: num(totals.input_tokens),
      output_tokens: num(totals.output_tokens),
      cache_hits: num(totals.cache_hits),
      cache_hit_rate: calls ? round(num(totals.cache_hits) / calls, 3) : 0,
      errors: num(totals.errors),
      avg_latency_ms: Math.round(num(totals.avg_latency)),
      p95_latency_ms: Math.round(num(totals.p95_latency)),
    },
    by_task: byTask.map((r) => ({
      task: r.task,
      calls: r.calls,
      cost_usd: round(num(r.cost), 4),
      input_tokens: num(r.input_tokens),
      output_tokens: num(r.output_tokens),
      cache_hit_rate: r.calls ? round(num(r.cache_hits) / r.calls, 3) : 0,
      avg_latency_ms: Math.round(num(r.avg_latency)),
    })),
    by_day: byDay.map((r) => ({ day: r.day, calls: r.calls, cost_usd: round(num(r.cost), 4) })),
    by_user: byUser.map((r) => ({
      user_id: r.user_id,
      name: r.name,
      calls: r.calls,
      cost_usd: round(num(r.cost), 4),
    })),
    by_job: byJob.map((r) => ({
      job_id: r.job_id,
      title: r.title ?? "Deleted job",
      calls: r.calls,
      cost_usd: round(num(r.cost), 4),
    })),
    by_model: byModel.map((r) => ({
      model: r.model,
      calls: r.calls,
      cost_usd: round(num(r.cost), 4),
    })),
    top_calls: top.map((r) => ({
      id: r.id,
      at: new Date(r.created_at).toISOString(),
      task: r.task,
      model: r.model,
      cost_usd: round(num(r.cost_usd), 6),
      input_tokens: r.input_tokens,
      output_tokens: r.output_tokens,
      latency_ms: r.latency_ms,
      cache_hit: r.cache_hit,
      status: r.status,
      who: r.who,
    })),
    budget: {
      month: monthKey(),
      cap_usd: cap,
      spent_usd: round(spent, 4),
      percent: round(pct, 1),
      level: cap > 0 && pct >= 100 ? "exceeded" : cap > 0 && pct >= 80 ? "warning" : "ok",
      alerts_sent: { "80": sent >= 80, "100": sent >= 100 },
      note:
        cap > 0
          ? "New AI calls stop at 100%. Alerts go out at 80% and 100%."
          : "No monthly cap is set.",
    },
  };
}

const csv = (v: unknown) => {
  const s = v == null ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export async function usageCsv(actor: Actor, raw: UsageQuery = {}) {
  need(actor, "ai.usage");
  const q = UsageQuery.parse(raw);
  const { from, to } = range(q);
  const rows = [
    ...(await actor.db.execute<any>(sql`
      select c.id, c.created_at, c.task, c.provider, c.model, c.prompt_version, c.input_tokens, c.output_tokens, c.cost_usd, c.latency_ms, c.cache_hit, c.status,
        coalesce(u.name, 'Background jobs') who, j.title job_title, t.feature
      from ai_calls c left join ai_call_tags t on t.call_id = c.id left join users u on u.id = c.created_by left join jobs j on j.id = t.job_id
      where c.workspace_id = ${actor.workspaceId} and c.created_at >= ${from.toISOString()}::timestamptz and c.created_at < ${to.toISOString()}::timestamptz
        ${q.task ? sql`and c.task = ${q.task}` : sql``} ${q.user_id ? sql`and c.created_by = ${q.user_id}` : sql``} ${q.job_id ? sql`and t.job_id = ${q.job_id}` : sql``}
      order by c.created_at desc limit 50000`)),
  ];
  const head =
    "id,time,task,feature,provider,model,prompt_version,input_tokens,output_tokens,cost_usd,latency_ms,cache_hit,status,person,job";
  const lines = rows.map((r) =>
    [
      r.id,
      new Date(r.created_at).toISOString(),
      r.task,
      r.feature,
      r.provider,
      r.model,
      r.prompt_version,
      r.input_tokens,
      r.output_tokens,
      r.cost_usd,
      r.latency_ms,
      r.cache_hit,
      r.status,
      r.who,
      r.job_title,
    ]
      .map(csv)
      .join(","),
  );
  await audit(actor, "ai_usage.exported", "ai_usage", "export", undefined, { rows: rows.length });
  return {
    filename: `ai-usage-${from.toISOString().slice(0, 10)}-to-${new Date(to.getTime() - 1).toISOString().slice(0, 10)}.csv`,
    rows: rows.length,
    csv: [head, ...lines].join("\n"),
  };
}
