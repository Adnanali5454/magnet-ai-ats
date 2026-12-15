/**
 * Fairness monitor (plan 7.7, 9.3). Measures outcomes, never inputs: pass rates by college tier (derived from the parsed profile) and by
 * consented self-declared fields (table demographic_declarations, empty until a form collects them), the adverse impact ratio (group rate
 * divided by the best group's rate, flagged below 0.8, the four-fifths rule used as a screening threshold), and a promotion check that
 * compares a new rubric version with the active one. Scoring code never reads declarations or tiers (a test greps for it).
 * Reports are monthly and on demand. Blocking a rubric that widens a gap is REPORT ONLY until fairness.enforce is switched on.
 */
import { eq, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { fairnessReports } from "../db/schema";
import { E, type Actor } from "../ats/ctx";
import { computeMatch, type Rubric } from "@/lib/screening";
import { sendOpsAlert } from "../monitoring/alerts";
import { getSetting } from "../services/settings";
import { loadJobFor } from "./rubric";
import type { StoredCriterion } from "./score";

export const DEFAULTS = { threshold: 0.8, minGroup: 10, passMatch: 60 };

export const DEFAULT_TIERS = {
  tier1: ["\\b(IIT|IIM|IISc|IIIT|BITS|NIT|NID|NIFT|XLRI|ISB|SRCC|AIIMS|NLU)\\b"],
  tier2: [
    "\\b(VIT|SRM|Manipal|Amity|NMIMS|Symbiosis|Christ|PES|BMS|RV College|Anna University|Delhi University|DU)\\b",
  ],
};
export type CollegeTier = "tier1" | "tier2" | "other" | "not_stated";
export const TIER_LABEL: Record<string, string> = {
  tier1: "Tier 1",
  tier2: "Tier 2",
  other: "Other",
  not_stated: "Not stated",
};

export interface FairnessSettings {
  threshold: number;
  minGroup: number;
  passMatch: number;
  enforce: boolean;
  tiers: { tier1: RegExp[]; tier2: RegExp[] };
}
export async function loadSettings(db: Db, workspaceId: string): Promise<FairnessSettings> {
  const num = async (k: string, d: number) => {
    const v = Number(await getSetting(db, workspaceId, k));
    return Number.isFinite(v) && v > 0 ? v : d;
  };
  let tiers = DEFAULT_TIERS;
  try {
    const raw = await getSetting(db, workspaceId, "screening.college_tiers");
    if (raw) tiers = { ...DEFAULT_TIERS, ...JSON.parse(raw) };
  } catch {
    /* keep defaults */
  }
  const rx = (xs: string[]) =>
    xs.flatMap((x) => {
      try {
        return [new RegExp(x, "i")];
      } catch {
        return [];
      }
    });
  return {
    threshold: await num("fairness.threshold", DEFAULTS.threshold),
    minGroup: Math.round(await num("fairness.min_group", DEFAULTS.minGroup)),
    passMatch: await num("fairness.pass_match", DEFAULTS.passMatch),
    enforce: (await getSetting(db, workspaceId, "fairness.enforce")) === "on",
    tiers: { tier1: rx(tiers.tier1), tier2: rx(tiers.tier2) },
  };
}

export function collegeTierOf(institutions: string[], t: FairnessSettings["tiers"]): CollegeTier {
  const names = institutions.filter(Boolean);
  if (!names.length) return "not_stated";
  if (names.some((n) => t.tier1.some((r) => r.test(n)))) return "tier1";
  if (names.some((n) => t.tier2.some((r) => r.test(n)))) return "tier2";
  return "other";
}

export interface GroupRow {
  value: string;
  label: string;
  n: number;
  passed: number;
  rate: number | null;
  ratio: number | null;
  flag: "ok" | "gap" | "small";
  /** true when the group had fewer than the minimum size: its counts are hidden */
  suppressed?: boolean;
}
export interface Dimension {
  name: string;
  label: string;
  groups: GroupRow[];
  status: "ok" | "alert" | "insufficient";
  worst_ratio: number | null;
}

/** Adverse impact ratio for groups of (n, passed). Groups smaller than minGroup are listed by name only: counts and rates are hidden and they never produce a ratio or an alert. */
export function impactRatios(
  name: string,
  label: string,
  groups: { value: string; label: string; n: number; passed: number }[],
  s: Pick<FairnessSettings, "threshold" | "minGroup">,
): Dimension {
  const big = groups.filter((g) => g.n >= s.minGroup);
  const best = big.reduce((m, g) => Math.max(m, g.passed / g.n), 0);
  const rows: GroupRow[] = groups.map((g) => {
    const rate = g.n ? g.passed / g.n : null;
    // a group too small to compare is suppressed: no head count, no passes, no rate (those would point at individuals)
    if (g.n < s.minGroup)
      return {
        value: g.value,
        label: g.label,
        n: 0,
        passed: 0,
        rate: null,
        ratio: null,
        flag: "small",
        suppressed: true,
      };
    const ratio = best > 0 ? g.passed / g.n / best : null;
    return {
      ...g,
      rate,
      ratio: ratio == null ? null : Math.round(ratio * 100) / 100,
      flag: ratio != null && ratio < s.threshold ? "gap" : "ok",
    };
  });
  const bigRows = rows.filter((r) => r.flag !== "small");
  const worst = bigRows.reduce<number | null>(
    (m, r) => (r.ratio == null ? m : m == null ? r.ratio : Math.min(m, r.ratio)),
    null,
  );
  return {
    name,
    label,
    groups: rows,
    status:
      bigRows.length < 2 ? "insufficient" : rows.some((r) => r.flag === "gap") ? "alert" : "ok",
    worst_ratio: worst,
  };
}

interface Row {
  id: string;
  match: number;
  ko: string;
  tier: CollegeTier;
  decl: Record<string, string>;
  advanced: boolean;
  scores: StoredCriterion[];
}

async function loadRows(
  db: Db,
  workspaceId: string,
  s: FairnessSettings,
  f: { jobId?: string; team?: string; since: Date; until: Date },
): Promise<Row[]> {
  const rows = await db.execute<Record<string, unknown>>(sql`
    select ap.id, sc.score, sc.criteria, sc.details -> 'knockouts' ->> 'overall' as ko,
      (select coalesce(jsonb_agg(e ->> 'institution'), '[]'::jsonb) from candidate_profiles cp, jsonb_array_elements(case when jsonb_typeof(cp.data -> 'education') = 'array' then cp.data -> 'education' else '[]'::jsonb end) e
         where cp.candidate_id = ap.candidate_id and cp.is_current) as institutions,
      (select coalesce(jsonb_object_agg(d.field, d.value), '{}'::jsonb) from demographic_declarations d where d.candidate_id = ap.candidate_id and d.consent_given and d.withdrawn_at is null) as decl,
      exists (select 1 from screening_decisions sd where sd.application_id = ap.id and sd.decision = 'advanced') as advanced
    from applications ap
    join jobs j on j.id = ap.job_id
    join application_scores sc on sc.application_id = ap.id and sc.kind = 'match' and sc.is_current
    where ap.workspace_id = ${workspaceId} and ap.applied_at >= ${f.since.toISOString()}::timestamptz and ap.applied_at < ${f.until.toISOString()}::timestamptz
      ${f.jobId ? sql`and ap.job_id = ${f.jobId}::uuid` : sql``} ${f.team ? sql`and j.team = ${f.team}` : sql``}`);
  return [...rows].map((r) => ({
    id: r.id as string,
    match: Number(r.score),
    ko: (r.ko as string) ?? "pass",
    tier: collegeTierOf(
      ((r.institutions as (string | null)[]) ?? []).filter((x): x is string => !!x),
      s.tiers,
    ),
    decl: (r.decl as Record<string, string>) ?? {},
    advanced: !!r.advanced,
    scores: (r.criteria as StoredCriterion[]) ?? [],
  }));
}

function dimensionsOf(rows: Row[], pass: (r: Row) => boolean, s: FairnessSettings): Dimension[] {
  const out: Dimension[] = [];
  const group = (get: (r: Row) => string | undefined, labelOf: (v: string) => string) => {
    const m = new Map<string, { n: number; passed: number }>();
    for (const r of rows) {
      const v = get(r);
      if (!v) continue;
      const g = m.get(v) ?? { n: 0, passed: 0 };
      g.n++;
      if (pass(r)) g.passed++;
      m.set(v, g);
    }
    return [...m.entries()]
      .map(([value, g]) => ({ value, label: labelOf(value), ...g }))
      .sort((a, b) => b.n - a.n);
  };
  out.push(
    impactRatios(
      "college_tier",
      "College tier",
      group(
        (r) => r.tier,
        (v) => TIER_LABEL[v] ?? v,
      ),
      s,
    ),
  );
  const fields = new Set(rows.flatMap((r) => Object.keys(r.decl)));
  for (const f of [...fields].sort())
    out.push(
      impactRatios(
        `declared_${f}`,
        `Self-declared ${f.replace(/_/g, " ")}`,
        group(
          (r) => r.decl[f],
          (v) => v,
        ),
        s,
      ),
    );
  return out;
}

export async function computeFairness(
  db: Db,
  workspaceId: string,
  f: { jobId?: string; team?: string; since: Date; until: Date },
) {
  const s = await loadSettings(db, workspaceId);
  const rows = await loadRows(db, workspaceId, s, f);
  const aiPass = (r: Row) => r.match >= s.passMatch && r.ko !== "fail";
  const human = (r: Row) => r.advanced;
  const ai = dimensionsOf(rows, aiPass, s);
  const hum = dimensionsOf(rows, human, s);
  const alert = [...ai, ...hum].some((d) => d.status === "alert");
  return {
    period: { since: f.since.toISOString(), until: f.until.toISOString() },
    applications: rows.length,
    thresholds: {
      adverse_impact_ratio: s.threshold,
      min_group_size: s.minGroup,
      pass_match: s.passMatch,
    },
    declared_data: rows.some((r) => Object.keys(r.decl).length)
      ? "available"
      : "none_collected_yet",
    ai_pass: ai,
    human_advance: hum,
    alert,
    note:
      rows.length === 0
        ? "No scored applications in this period."
        : "Pass rates by group are shown only for groups of at least " +
          s.minGroup +
          " people. Declared fields are optional and consented; none are collected yet unless a form asks.",
  };
}

export async function fairnessOnDemand(actor: Actor, jobId: string | null, days = 30) {
  if (jobId) await loadJobFor(actor, jobId, "screening.view");
  else if (!actor.roles.some((r) => ["magnet_admin", "recruiter", "viewer"].includes(r)))
    throw E.forbidden("Only admins, recruiters and viewers see the workspace fairness report");
  const until = new Date();
  const since = new Date(until.getTime() - days * 86_400_000);
  return computeFairness(actor.db, actor.workspaceId, { jobId: jobId ?? undefined, since, until });
}

/** Monthly report per job family (jobs.team) and overall; stores each, raises one alert when a gap crosses the threshold. */
export async function monthlyFairnessRun(db: Db, workspaceId: string, now = new Date()) {
  const until = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const since = new Date(Date.UTC(until.getUTCFullYear(), until.getUTCMonth() - 1, 1));
  const teams = await db.execute<{ team: string | null }>(
    sql`select distinct team from jobs where workspace_id = ${workspaceId} and team is not null`,
  );
  const targets: { team?: string }[] = [
    {},
    ...[...teams].filter((t) => t.team).map((t) => ({ team: t.team as string })),
  ];
  let alerts = 0;
  const made: string[] = [];
  for (const t of targets) {
    const data = await computeFairness(db, workspaceId, { team: t.team, since, until });
    if (!data.applications) continue;
    const [row] = await db
      .insert(fairnessReports)
      .values({
        workspaceId,
        jobFamily: t.team ?? null,
        periodStart: since,
        periodEnd: until,
        kind: "monthly",
        alert: data.alert,
        data,
      })
      .returning({ id: fairnessReports.id });
    made.push(row.id);
    if (data.alert) {
      alerts++;
      const worst = [...data.ai_pass, ...data.human_advance]
        .filter((d) => d.status === "alert")
        .map((d) => `${d.label} ${d.worst_ratio}`)
        .join(", ");
      await sendOpsAlert(
        "fairness",
        `Hiring fairness check${t.team ? ` for ${t.team}` : ""}: a pass-rate gap is below ${data.thresholds.adverse_impact_ratio} (${worst}). Open the fairness report.`,
        { db, workspaceId },
      );
      try {
        const { emit } = await import("../webhooks/outbound");
        await emit(db, workspaceId, "fairness.alert", {
          report_id: row.id,
          job_family: t.team ?? null,
          period_start: since.toISOString(),
        });
      } catch {
        /* best effort */
      }
    }
  }
  return { reports: made.length, alerts };
}

export async function listReports(actor: Actor, limit = 12) {
  if (!actor.roles.some((r) => ["magnet_admin", "recruiter", "viewer"].includes(r)))
    throw E.forbidden("Only admins, recruiters and viewers see fairness reports");
  const rows = await actor.db
    .select()
    .from(fairnessReports)
    .where(eq(fairnessReports.workspaceId, actor.workspaceId))
    .orderBy(sql`${fairnessReports.createdAt} desc`)
    .limit(limit);
  return rows.map((r) => ({
    id: r.id,
    job_family: r.jobFamily,
    kind: r.kind,
    alert: r.alert,
    period_start: r.periodStart.toISOString(),
    period_end: r.periodEnd.toISOString(),
    created_at: r.createdAt.toISOString(),
    data: r.data,
  }));
}

/**
 * Promotion check for a new rubric version: re-rank the job's scored applications under the active and the new weights and compare the
 * worst adverse impact ratio by college tier (and declared fields when they exist). `widens_gap` is true when the new version's worst
 * ratio is below the threshold and lower than the active version's. With fairness.enforce on, approval is refused; otherwise report only.
 */
export async function promotionCheck(
  db: Db,
  workspaceId: string,
  jobId: string,
  active: Rubric | null,
  next: Rubric,
) {
  const s = await loadSettings(db, workspaceId);
  const rows = await loadRows(db, workspaceId, s, {
    jobId,
    since: new Date(0),
    until: new Date(Date.now() + 86_400_000),
  });
  if (rows.length < s.minGroup * 2)
    return {
      checked: false,
      widens_gap: false,
      enforce: s.enforce,
      blocked: false,
      reason: "Too few scored applications to compare groups yet.",
    };
  const passUnder = (rb: Rubric) => (r: Row) => {
    const m = computeMatch(
      rb.criteria,
      Object.fromEntries(
        r.scores.map((c) => [c.key, { score: c.score, confidence: c.confidence }]),
      ),
    );
    return m.match >= s.passMatch && r.ko !== "fail";
  };
  const worst = (rb: Rubric) => {
    const dims = dimensionsOf(rows, passUnder(rb), s).filter((d) => d.status !== "insufficient");
    return dims.reduce<number | null>(
      (m, d) =>
        d.worst_ratio == null ? m : m == null ? d.worst_ratio : Math.min(m, d.worst_ratio),
      null,
    );
  };
  const before = active ? worst(active) : null;
  const after = worst(next);
  const widens = after != null && after < s.threshold && (before == null || after < before - 0.02);
  return {
    checked: true,
    widens_gap: widens,
    enforce: s.enforce,
    blocked: widens && s.enforce,
    worst_ratio_before: before,
    worst_ratio_after: after,
    threshold: s.threshold,
    reason: widens
      ? `This version lowers the worst group pass-rate ratio from ${before ?? "n/a"} to ${after}, below ${s.threshold}.${s.enforce ? " Approval is blocked." : " Report only: approval is not blocked."}`
      : "No wider gap by college tier or declared fields.",
  };
}
