/** Shapes returned by the screening API (rest/routes-screening.ts), as the web app uses them. */
import type { KnockoutResult, RubricCriterion, RubricKnockout, RubricRedFlag } from "./screening";

export interface RubricVersionView {
  version: number;
  status: "draft" | "approved";
  ai_origin: boolean;
  needs_human_approval: boolean;
  criteria: RubricCriterion[];
  knockouts: RubricKnockout[];
  red_flags: RubricRedFlag[];
  evidence_rules: string;
  source_text: string | null;
  change_note: string | null;
  approved_at: string | null;
  created_at: string;
  fairness_check: {
    widens_gap?: boolean;
    reason?: string;
    checked?: boolean;
    enforce?: boolean;
  } | null;
}
export interface RubricState {
  job_id: string;
  blind_mode: boolean;
  auto_score_new: boolean;
  active: RubricVersionView | null;
  latest: RubricVersionView | null;
  versions: {
    version: number;
    status: string;
    ai_origin: boolean;
    change_note: string | null;
    created_at: string;
    approved_at: string | null;
  }[];
  default_rubric: {
    criteria: RubricCriterion[];
    knockouts: RubricKnockout[];
    red_flags: RubricRedFlag[];
    evidence_rules: string;
  } | null;
}
export interface Estimate {
  job_id: string;
  rubric_version: number;
  scope: string;
  applications: number;
  to_score: number;
  already_current: number;
  mock: boolean;
  provider: string;
  model: string;
  price_model: string;
  estimate_usd: number;
  charged_usd: number;
  budget_usd_month: number;
  spent_usd_month: number;
  remaining_usd: number | null;
  over_budget: boolean;
  message: string | null;
}
export interface RunView {
  id: string;
  job_id: string;
  rubric_version: number;
  scope: string;
  status: "running" | "done" | "cancelled" | "budget_stopped" | "failed" | "estimated";
  total: number;
  done: number;
  cached: number;
  failed: number;
  skipped: number;
  percent: number;
  estimate_usd: number;
  cost_usd: number;
  message: string | null;
  started_at: string | null;
  finished_at: string | null;
}
export interface ShortlistRow {
  id: string;
  candidate_id: string | null;
  name: string;
  blinded: boolean;
  headline: string | null;
  current_title: string | null;
  current_company: string | null;
  experience_months: number | null;
  city: string | null;
  stage: string | null;
  stored_match: number;
  rubric_version: number | null;
  knockout: KnockoutResult;
  knockout_reasons: { label: string; result: string; reason: string }[];
  to_verify: string[];
  flagged: boolean;
  scores: Record<string, { score: number | null; confidence: number }>;
}
export interface Shortlist {
  job_id: string;
  job_title: string;
  blind_mode: boolean;
  auto_score_new: boolean;
  rubric: {
    version: number;
    criteria: { key: string; label: string; weight: number; tier: string }[];
    knockouts: { key: string; label: string }[];
  } | null;
  top_n: number;
  cutoff_match: number | null;
  scored: number;
  unscored: number;
  stale: number;
  rows: ShortlistRow[];
}
export interface Suggestion {
  id: string;
  criterion_key: string;
  direction: string;
  from_weight: number;
  to_weight: number;
  message: string;
}
export interface CriterionView {
  key: string;
  label: string;
  weight: number | null;
  score: number | null;
  confidence: number | null;
  evidence: { quote: string; source: string }[];
  gap: string | null;
  /** thin evidence: short, or part of it could not be verified */
  weak?: boolean;
}
export interface PanelMatch {
  score: number | null;
  range: { low: number; high: number } | null;
  confidence: number | null;
  coverage: number | null;
  summary: string | null;
  summary_lines: string[];
  criteria: CriterionView[];
  knockouts: {
    overall: string;
    outcomes: { key: string; label: string; result: string; reason: string }[];
  };
  risks: string[];
  questions: string[];
  red_flags: { key: string; label: string; quote: string; source: string }[];
  to_verify: string[];
  redaction: { engine: string; version: string; counts: Record<string, number> } | null;
  model: string;
  prompt_version: string | null;
  rubric_version: number | null;
  cost_usd: number | null;
  at: string;
}
