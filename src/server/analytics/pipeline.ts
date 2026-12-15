/**
 * Small read-only pipeline numbers for Ask Magnet and the API (plan 10: named views, never raw SQL from a model).
 * Everything honours the Phase 1A data scope: a hiring manager only counts their own jobs. Each result has `rows` and, where a picture helps, `chart`.
 */
import { sql } from "drizzle-orm";
import { z } from "zod";
import { applicationScope, jobScope } from "../ats/access";
import { need, type Actor } from "../ats/ctx";
import { maskIdentityRows } from "../screening/blind";

export interface Chart {
  kind: "bar";
  title: string;
  labels: string[];
  values: number[];
  unit?: string;
}

/** Stage names match loosely so "Screening" finds "Screen": equal, or one is the start of the other (4 letters or more). */
export function stageMatch(col: string, name: string) {
  const c = sql.raw(`lower(${col})`);
  const n = name.trim().toLowerCase();
  return sql`(${c} = ${n} or (length(${n}) >= 4 and length(${c}) >= 4 and (${n} like ${c} || '%' or ${c} like ${n} || '%')))`;
}

const scopeJ = (a: Actor) => jobScope(a, "j") ?? sql`true`;
const scopeA = (a: Actor) => applicationScope(a, "ap") ?? sql`true`;

export const StageCountsInput = z.object({
  stage: z.string().trim().max(80).optional(),
  job_id: z.string().uuid().optional(),
});
export async function stageCounts(actor: Actor, raw: z.input<typeof StageCountsInput> = {}) {
  need(actor, "reports.view");
  const i = StageCountsInput.parse(raw);
  const rows = [
    ...(await actor.db.execute<{
      job_id: string;
      job_title: string;
      stage: string;
      position: number;
      n: number;
    }>(sql`
      select j.id job_id, j.title job_title, js.name stage, js.position, count(ap.id)::int n
      from jobs j join job_stages js on js.job_id = j.id
      left join applications ap on ap.stage_id = js.id and ap.status = 'active' and ${scopeA(actor)}
      where j.workspace_id = ${actor.workspaceId} and j.status = 'open' and j.is_template = false and ${scopeJ(actor)}
        ${i.job_id ? sql`and j.id = ${i.job_id}` : sql``}
        ${i.stage ? sql`and ${stageMatch("js.name", i.stage)}` : sql``}
      group by j.id, j.title, js.name, js.position
      order by j.title, js.position`)),
  ];
  const data = rows.map((r) => ({
    job_id: r.job_id,
    job_title: r.job_title,
    stage: r.stage,
    candidates: r.n,
  }));
  const chart: Chart | undefined = i.stage
    ? {
        kind: "bar",
        title: `Candidates in ${rows[0]?.stage ?? i.stage}, per open job`,
        labels: data.map((d) => d.job_title),
        values: data.map((d) => d.candidates),
      }
    : i.job_id
      ? {
          kind: "bar",
          title: `Candidates per stage, ${data[0]?.job_title ?? "this job"}`,
          labels: data.map((d) => d.stage),
          values: data.map((d) => d.candidates),
        }
      : undefined;
  return {
    rows: data,
    total: data.reduce((s, d) => s + d.candidates, 0),
    ...(chart ? { chart } : {}),
  };
}

export const StuckInput = z.object({
  days: z.number().int().min(1).max(180).default(7),
  job_id: z.string().uuid().optional(),
  limit: z.number().int().min(1).max(50).default(15),
});
export async function stuckCandidates(actor: Actor, raw: z.input<typeof StuckInput> = {}) {
  need(actor, "reports.view");
  const i = StuckInput.parse(raw);
  const rows = [
    ...(await actor.db.execute<{
      application_id: string;
      candidate_id: string;
      full_name: string;
      job_id: string;
      job_title: string;
      stage: string | null;
      days: number;
      sla_breached: boolean;
    }>(sql`
      select ap.id application_id, c.id candidate_id, c.full_name, j.id job_id, j.title job_title, js.name stage,
        floor(extract(epoch from (now() - ap.stage_entered_at)) / 86400)::int days,
        coalesce(ap.sla_due_at < now(), false) sla_breached
      from applications ap
      join candidates c on c.id = ap.candidate_id
      join jobs j on j.id = ap.job_id
      left join job_stages js on js.id = ap.stage_id
      where ap.workspace_id = ${actor.workspaceId} and ap.status = 'active' and j.status = 'open'
        and coalesce(js.kind, 'active') in ('applied', 'active', 'offer')
        and (ap.stage_entered_at < now() - make_interval(days => ${i.days}) or coalesce(ap.sla_due_at < now(), false))
        and ${scopeJ(actor)} and ${scopeA(actor)}
        ${i.job_id ? sql`and j.id = ${i.job_id}` : sql``}
      order by days desc, ap.id limit ${i.limit}`)),
  ];
  const shown = rows.map((r) => ({
    application_id: r.application_id,
    candidate_id: r.candidate_id,
    candidate_name: r.full_name,
    job_id: r.job_id,
    job_title: r.job_title,
    stage: r.stage,
    days_in_stage: r.days,
    sla_breached: r.sla_breached,
  }));
  return {
    days_threshold: i.days,
    rows: await maskIdentityRows(
      actor.db,
      actor,
      shown,
      (r) => ({ candidateId: r.candidate_id, applicationId: r.application_id }),
      (r, alias) => ({ ...r, candidate_name: alias }),
    ),
  };
}

export const FunnelInput = z.object({ job_id: z.string().uuid() });
export async function funnel(actor: Actor, raw: z.input<typeof FunnelInput>) {
  need(actor, "reports.view");
  const i = FunnelInput.parse(raw);
  const stages = await stageCounts(actor, { job_id: i.job_id });
  const [t] = [
    ...(await actor.db.execute<{
      total: number;
      active: number;
      rejected: number;
      withdrawn: number;
      hired: number;
    }>(sql`
      select count(*)::int total, count(*) filter (where ap.status = 'active')::int active,
        count(*) filter (where ap.status = 'rejected')::int rejected, count(*) filter (where ap.status = 'withdrawn')::int withdrawn,
        count(*) filter (where ap.status = 'hired')::int hired
      from applications ap join jobs j on j.id = ap.job_id
      where ap.workspace_id = ${actor.workspaceId} and ap.job_id = ${i.job_id} and ${scopeJ(actor)} and ${scopeA(actor)}`)),
  ];
  return { stages: stages.rows, totals: t, ...(stages.chart ? { chart: stages.chart } : {}) };
}

export const SourcesInput = z.object({ days: z.number().int().min(1).max(730).default(90) });
export async function sourceBreakdown(actor: Actor, raw: z.input<typeof SourcesInput> = {}) {
  need(actor, "reports.view");
  const i = SourcesInput.parse(raw);
  const rows = [
    ...(await actor.db.execute<{ source: string; applications: number; hired: number }>(sql`
      select coalesce(s.name, 'Unknown') source, count(*)::int applications, count(*) filter (where ap.status = 'hired')::int hired
      from applications ap join jobs j on j.id = ap.job_id left join sources s on s.id = ap.source_id
      where ap.workspace_id = ${actor.workspaceId} and ap.applied_at > now() - make_interval(days => ${i.days})
        and ${scopeJ(actor)} and ${scopeA(actor)}
      group by s.name order by applications desc limit 12`)),
  ];
  return {
    days: i.days,
    rows,
    chart: {
      kind: "bar",
      title: `Applications by source, last ${i.days} days`,
      labels: rows.map((r) => r.source),
      values: rows.map((r) => r.applications),
    } satisfies Chart,
  };
}
