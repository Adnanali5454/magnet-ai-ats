/**
 * Screening maths shared by the server and the browser (plan 7.7, 9.2). Pure functions, no imports from the server.
 * The shortlist screen recomputes the ranking from stored per-criterion scores with these functions, so a weight change re-ranks
 * instantly without a server call.
 */

/** What an unknown criterion counts as in the Match number: a cautious middle, lower than evidence of competence, never zero. */
export const UNKNOWN_PRIOR = 2;
export const MAX_WEIGHT = 10;

export type KnockoutResult = "pass" | "fail" | "unknown";

export interface WeightedCriterion {
  key: string;
  weight: number;
}
export interface CriterionScore {
  key: string;
  /** 0..5, or null when there is no evidence (unknown, listed under "to verify") */
  score: number | null;
  confidence: number;
}
export interface MatchBreakdownRow {
  key: string;
  weight: number;
  score: number | null;
  /** share of the 0..100 Match this criterion adds (weight share times score share) */
  points: number;
  unknown: boolean;
}
export interface MatchResult {
  /** 0..100, unknown criteria counted at UNKNOWN_PRIOR */
  match: number;
  /** the Match if every unknown criterion were 0, and if every one were 5 */
  low: number;
  high: number;
  /** weight-averaged confidence 0..1 */
  confidence: number;
  /** share of the total weight that has evidence, 0..1 */
  coverage: number;
  breakdown: MatchBreakdownRow[];
}

const r1 = (n: number) => Math.round(n * 10) / 10;

export function computeMatch(
  criteria: readonly WeightedCriterion[],
  scores: Readonly<Record<string, { score: number | null; confidence: number } | undefined>>,
): MatchResult {
  const total = criteria.reduce((s, c) => s + Math.max(0, c.weight), 0);
  if (total <= 0) return { match: 0, low: 0, high: 0, confidence: 0, coverage: 0, breakdown: [] };
  let m = 0;
  let lo = 0;
  let hi = 0;
  let conf = 0;
  let known = 0;
  const breakdown: MatchBreakdownRow[] = [];
  for (const c of criteria) {
    const w = Math.max(0, c.weight);
    const sc = scores[c.key];
    const unknown = !sc || sc.score == null;
    const v = unknown ? UNKNOWN_PRIOR : Math.min(5, Math.max(0, sc.score as number));
    const share = w / total;
    m += share * (v / 5) * 100;
    lo += share * ((unknown ? 0 : v) / 5) * 100;
    hi += share * ((unknown ? 5 : v) / 5) * 100;
    conf += share * (sc?.confidence ?? 0);
    if (!unknown) known += share;
    breakdown.push({
      key: c.key,
      weight: w,
      score: unknown ? null : v,
      points: r1(share * (v / 5) * 100),
      unknown,
    });
  }
  return {
    match: r1(m),
    low: r1(lo),
    high: r1(hi),
    confidence: Math.round(conf * 100) / 100,
    coverage: Math.round(known * 100) / 100,
    breakdown,
  };
}

export interface RankRow {
  id: string;
  match: number;
  confidence: number;
  knockout: KnockoutResult;
}
/** Ranking order: knock-out failures last, then Match high to low, then confidence, then id (stable). */
export function compareRank(a: RankRow, b: RankRow): number {
  const fa = a.knockout === "fail" ? 1 : 0;
  const fb = b.knockout === "fail" ? 1 : 0;
  if (fa !== fb) return fa - fb;
  if (b.match !== a.match) return b.match - a.match;
  if (b.confidence !== a.confidence) return b.confidence - a.confidence;
  return a.id < b.id ? -1 : 1;
}

export interface ShortlistInputRow {
  id: string;
  knockout: KnockoutResult;
  scores: Record<string, { score: number | null; confidence: number }>;
}
/** Recompute every row with new weights and sort. Cheap: 5,000 rows take a few milliseconds. */
export function rerank<T extends ShortlistInputRow>(
  rows: readonly T[],
  criteria: readonly WeightedCriterion[],
): (T & { result: MatchResult; rank: number })[] {
  const scored = rows.map((r) => ({ ...r, result: computeMatch(criteria, r.scores), rank: 0 }));
  scored.sort((a, b) =>
    compareRank(
      { id: a.id, match: a.result.match, confidence: a.result.confidence, knockout: a.knockout },
      { id: b.id, match: b.result.match, confidence: b.result.confidence, knockout: b.knockout },
    ),
  );
  scored.forEach((r, i) => (r.rank = i + 1));
  return scored;
}

/** Plain-words label for a Match number. */
export function matchBand(match: number): "strong" | "possible" | "weak" {
  return match >= 70 ? "strong" : match >= 45 ? "possible" : "weak";
}

/** Normalises a criterion key from a label. */
export function keyOf(label: string, taken: Iterable<string> = []): string {
  const base =
    label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 32) || "criterion";
  const used = new Set(taken);
  if (!used.has(base)) return base;
  for (let i = 2; ; i++) if (!used.has(`${base}_${i}`)) return `${base}_${i}`;
}

// ---- rubric types (stored in job_criteria) -------------------------------------------------------------------------------------

export interface RubricCriterion {
  key: string;
  label: string;
  description?: string;
  weight: number;
  /** core criteria carry the weight; nice-to-haves are criteria with a low weight and tier "nice" */
  tier?: "core" | "nice";
  /** words that point at evidence (used by the mock scorer and shown to recruiters); optional */
  keywords?: string[];
}
export type KnockoutType =
  "location" | "notice_period" | "work_authorisation" | "min_experience" | "skill";
export interface RubricKnockout {
  key: string;
  type: KnockoutType;
  label: string;
  /** location: {cities: string[], remote_ok?: boolean}; notice_period: {max_days}; min_experience: {min_months};
   * skill: {skill}; work_authorisation: {countries?: string[]} */
  params: Record<string, unknown>;
}
export interface RubricRedFlag {
  key: string;
  label: string;
  description?: string;
}
export interface Rubric {
  version: number;
  status: "draft" | "approved";
  criteria: RubricCriterion[];
  knockouts: RubricKnockout[];
  redFlags: RubricRedFlag[];
  evidenceRules: string;
  sourceText: string | null;
  aiOrigin: boolean;
}

export const KNOCKOUT_TYPES: { type: KnockoutType; label: string; hint: string }[] = [
  { type: "location", label: "Location", hint: "Works from one of these cities, or remote" },
  { type: "notice_period", label: "Notice period", hint: "Can join within this many days" },
  { type: "work_authorisation", label: "Work authorisation", hint: "Has the right to work here" },
  { type: "min_experience", label: "Minimum experience", hint: "At least this many years" },
  { type: "skill", label: "A specific skill", hint: "Must have this skill" },
];

// ---- shortlist reasons (computed in the browser too, so they follow weight changes) -------------------------------------------------

export interface ReasonCriterion {
  key: string;
  label: string;
  weight: number;
}
/** The two criteria that add the most points: why a candidate is high. */
export function strengthReasons(
  r: { result: MatchResult },
  criteria: readonly ReasonCriterion[],
  n = 2,
): string[] {
  const byKey = new Map(criteria.map((c) => [c.key, c]));
  return r.result.breakdown
    .filter((b) => !b.unknown && (b.score ?? 0) >= 3.5 && b.weight > 0)
    .sort((a, b) => b.points - a.points)
    .slice(0, n)
    .map((b) => `${byKey.get(b.key)?.label ?? b.key}: ${b.score}/5`);
}
/** Plain reasons a candidate sits outside the top N: a failed knock-out, weak or unknown heavy criteria, and the gap to the cut line. */
export function whyNot(
  r: { result: MatchResult; knockout: KnockoutResult },
  criteria: readonly ReasonCriterion[],
  cutoffMatch: number | null,
  n = 3,
): string[] {
  const byKey = new Map(criteria.map((c) => [c.key, c]));
  const out: string[] = [];
  if (r.knockout === "fail") out.push("Does not meet a must-have (see the knock-out reasons)");
  const weak = r.result.breakdown
    .filter((b) => b.weight > 0 && (b.unknown || (b.score ?? 0) < 3))
    .sort((a, b) => b.weight - a.weight)
    .slice(0, n);
  for (const b of weak)
    out.push(
      b.unknown
        ? `${byKey.get(b.key)?.label ?? b.key}: no evidence yet, to verify`
        : `${byKey.get(b.key)?.label ?? b.key}: ${b.score}/5`,
    );
  if (cutoffMatch != null && r.result.match < cutoffMatch)
    out.push(`${Math.round((cutoffMatch - r.result.match) * 10) / 10} points below the top list`);
  return out.slice(0, n + 2);
}
