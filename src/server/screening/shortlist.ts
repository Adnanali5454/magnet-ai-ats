/**
 * Shortlist, explain and compare (plan 7.7). The server returns every scored application of a job with its stored per-criterion scores;
 * the browser ranks them with src/lib/screening.ts, so changing a weight re-ranks instantly without a request. Explain and compare are
 * deterministic (no model call): they read the stored evidence. Names follow blind mode.
 */
import { and, eq, sql } from "drizzle-orm";
import { applicationScores, applications } from "../db/schema";
import { E, uuidOr404, type Actor } from "../ats/ctx";
import { applicationScope, isInternal } from "../ats/access";
import {
  compareRank,
  computeMatch,
  rerank,
  strengthReasons,
  whyNot,
  type ShortlistInputRow,
} from "@/lib/screening";
import { aliasOf, blindedApplications } from "./blind";
import { assessmentMatchSource } from "../assessments/match-adapter";
import { activeRubricRow } from "./score";
import { loadJobFor, rowToRubric } from "./rubric";
import type { ScoreDetails, StoredCriterion } from "./score";

export async function getShortlist(
  actor: Actor,
  jobId: string,
  opts: { topN?: number; includeUnscored?: boolean } = {},
) {
  const job = await loadJobFor(actor, jobId, "screening.view");
  if (!isInternal(actor)) throw E.forbidden("Your role cannot see AI scores");
  const row = await activeRubricRow(actor.db, job.id);
  const rubric = row ? rowToRubric(row) : null;
  const scope = applicationScope(actor, "ap");
  const rows = await actor.db.execute<Record<string, unknown>>(sql`
    select ap.id, ap.candidate_id, ap.stage_id, ap.knocked_out, ap.applied_at, c.full_name, c.headline, c.current_title, c.current_company,
      c.total_experience_months, c.city, js.name as stage_name, sc.score, sc.rubric_version, sc.created_at as scored_at, sc.model_version,
      sc.details -> 'knockouts' as knockouts, sc.details -> 'range' as range, sc.details -> 'confidence' as confidence, sc.details -> 'coverage' as coverage,
      sc.details -> 'toVerify' as to_verify,
      (select coalesce(jsonb_agg(jsonb_build_object('key', e ->> 'key', 'score', e -> 'score', 'confidence', e -> 'confidence')), '[]'::jsonb)
         from jsonb_array_elements(sc.criteria) e) as scores,
      exists (select 1 from injection_flags f where f.candidate_id = ap.candidate_id and f.status = 'open') as flagged
    from applications ap
    join candidates c on c.id = ap.candidate_id
    left join job_stages js on js.id = ap.stage_id
    left join application_scores sc on sc.application_id = ap.id and sc.kind = 'match' and sc.is_current
    where ap.workspace_id = ${actor.workspaceId} and ap.job_id = ${job.id} and ap.status = 'active' ${scope ? sql`and ${scope}` : sql``}`);
  const all = [...rows];
  const blind = await blindedApplications(
    actor.db,
    actor,
    all.map((r) => r.id as string),
  );
  // test results count as one more criterion per test that has a match weight (assessments/match-adapter.ts)
  const extra = await assessmentMatchSource(actor.db, actor.workspaceId, job.id);
  const crit = [...(rubric?.criteria ?? []), ...extra.criteria];
  const data = all
    .filter((r) => r.score != null)
    .map((r) => {
      const id = r.id as string;
      const scoresArr =
        (r.scores as { key: string; score: number | null; confidence: number }[]) ?? [];
      const scores = {
        ...Object.fromEntries(
          scoresArr.map((s) => [
            s.key,
            {
              score: s.score == null ? null : Number(s.score),
              confidence: Number(s.confidence ?? 0),
            },
          ]),
        ),
        ...(extra.scores.get(id) ?? {}),
      };
      const ko = (r.knockouts as ScoreDetails["knockouts"] | null) ?? {
        overall: "pass",
        outcomes: [],
      };
      const b = blind.has(id);
      return {
        id,
        candidate_id: b ? null : (r.candidate_id as string),
        name: b ? aliasOf(id) : (r.full_name as string),
        blinded: b,
        headline: b ? null : (r.headline as string | null),
        current_title: r.current_title as string | null,
        current_company: r.current_company as string | null,
        experience_months: r.total_experience_months as number | null,
        city: b ? null : (r.city as string | null),
        stage: r.stage_name as string | null,
        stored_match: Number(r.score),
        rubric_version: r.rubric_version as number | null,
        scored_at: r.scored_at ? new Date(r.scored_at as string).toISOString() : null,
        knockout: ko.overall as "pass" | "fail" | "unknown",
        knockout_reasons: (ko.outcomes ?? [])
          .filter((o) => o.result !== "pass")
          .map((o) => ({ label: o.label, result: o.result, reason: o.reason })),
        to_verify: (r.to_verify as string[]) ?? [],
        flagged: !!r.flagged,
        scores,
      };
    });
  const unscored = all.length - data.length;
  const stale = rubric ? data.filter((d) => d.rubric_version !== rubric.version).length : 0;
  // server side ranking with the active weights, so API callers and the first paint agree with the browser
  const ranked = rubric
    ? rerank(data as ((typeof data)[number] & ShortlistInputRow)[], crit).map((r) => ({
        ...r,
        match: r.result.match,
        low: r.result.low,
        high: r.result.high,
        confidence: r.result.confidence,
        coverage: r.result.coverage,
      }))
    : [];
  const topN = Math.max(1, Math.min(opts.topN ?? 10, 200));
  const cutoff = ranked[topN - 1]?.match ?? null;
  const out = ranked.map(({ result, ...r }) => ({
    ...r,
    reasons: r.rank <= topN ? strengthReasons({ result }, crit) : [],
    why_not:
      r.rank > topN && r.rank <= topN + 8
        ? whyNot({ result, knockout: r.knockout }, crit, cutoff)
        : [],
  }));
  return {
    job_id: job.id,
    job_title: job.title,
    blind_mode: job.blindMode,
    auto_score_new: job.autoScoreNew,
    rubric: rubric
      ? {
          version: rubric.version,
          criteria: crit.map((c) => ({
            key: c.key,
            label: c.label,
            weight: c.weight,
            tier: c.tier ?? "core",
          })),
          knockouts: rubric.knockouts.map((k) => ({ key: k.key, label: k.label })),
        }
      : null,
    top_n: topN,
    cutoff_match: cutoff,
    scored: data.length,
    unscored,
    stale,
    rows: out,
  };
}

async function loadScored(actor: Actor, applicationId: string) {
  const id = uuidOr404(applicationId, "application");
  if (!isInternal(actor)) throw E.forbidden("Your role cannot see AI scores");
  const [a] = await actor.db
    .select()
    .from(applications)
    .where(
      and(
        eq(applications.id, id),
        eq(applications.workspaceId, actor.workspaceId),
        applicationScope(actor, "applications"),
      ),
    );
  if (!a) throw E.notFound("No such application");
  await loadJobFor(actor, a.jobId, "screening.view");
  const [s] = await actor.db
    .select()
    .from(applicationScores)
    .where(
      and(
        eq(applicationScores.applicationId, a.id),
        eq(applicationScores.kind, "match"),
        eq(applicationScores.isCurrent, true),
      ),
    );
  return { a, s };
}

/** One click "explain this ranking": where the candidate stands, what adds and costs points, and what would change the rank. */
export async function explainRanking(actor: Actor, applicationId: string) {
  const { a, s } = await loadScored(actor, applicationId);
  if (!s) throw E.conflict("This application has no score yet. Score it first.");
  const sl = await getShortlist(actor, a.jobId, { topN: 10 });
  const me = sl.rows.find((r) => r.id === a.id);
  const rubric = sl.rubric;
  if (!me || !rubric) throw E.conflict("There is no approved rubric for this job yet.");
  const d = s.details as ScoreDetails;
  const crit = (s.criteria as StoredCriterion[]).map((c) => ({
    ...c,
    weight: rubric.criteria.find((x) => x.key === c.key)?.weight ?? c.weight,
  }));
  const total = rubric.criteria.reduce((t, c) => t + c.weight, 0) || 1;
  const result = computeMatch(
    rubric.criteria,
    Object.fromEntries(crit.map((c) => [c.key, { score: c.score, confidence: c.confidence }])),
  );
  const parts = result.breakdown
    .map((b) => {
      const c = crit.find((x) => x.key === b.key)!;
      const max = (b.weight / total) * 100;
      return {
        key: b.key,
        label: c.label,
        weight: b.weight,
        weight_share_pct: Math.round((b.weight / total) * 100),
        score: c.score,
        points: b.points,
        max_points: Math.round(max * 10) / 10,
        lost_points: Math.round((max - b.points) * 10) / 10,
        confidence: c.confidence,
        evidence: c.evidence,
        gap: c.gap,
      };
    })
    .sort((x, y) => y.points - x.points);
  const above = sl.rows[me.rank - 2];
  const below = sl.rows[me.rank];
  const biggestLoss = [...parts].sort((x, y) => y.lost_points - x.lost_points)[0];
  const lines: string[] = [
    `Ranked ${me.rank} of ${sl.rows.length} with a Match of ${me.match} (range ${me.low} to ${me.high} while ${me.to_verify.length} criteria are still unknown).`,
  ];
  if (me.knockout === "fail")
    lines.push(
      `A must-have is not met: ${me.knockout_reasons
        .filter((k) => k.result === "fail")
        .map((k) => k.reason)
        .join("; ")}. Failed must-haves sort last, but a person decides.`,
    );
  if (parts[0])
    lines.push(
      `Most points come from ${parts[0].label} (${parts[0].points} of ${parts[0].max_points}).`,
    );
  if (biggestLoss && biggestLoss.lost_points > 0)
    lines.push(
      `The biggest gap is ${biggestLoss.label}: ${biggestLoss.score == null ? "no evidence yet" : `${biggestLoss.score}/5`}, ${biggestLoss.lost_points} points left on the table.`,
    );
  if (above)
    lines.push(
      `The candidate one place above scores ${above.match}, ${Math.round((above.match - me.match) * 10) / 10} points more.`,
    );
  if (below) lines.push(`The candidate one place below scores ${below.match}.`);
  if (me.to_verify.length)
    lines.push(
      `${me.to_verify.length} criteria have no evidence yet: confirming them in a call could move this score.`,
    );
  return {
    application_id: a.id,
    name: me.name,
    rank: me.rank,
    of: sl.rows.length,
    match: me.match,
    range: { low: me.low, high: me.high },
    knockout: me.knockout,
    lines,
    breakdown: parts,
    knockouts: d.knockouts?.outcomes ?? [],
    summary: s.summary,
    risks: d.risks ?? [],
    questions: d.questions ?? [],
    model: s.modelVersion,
    prompt_version: s.promptVersion,
    rubric_version: s.rubricVersion,
    scored_at: s.createdAt.toISOString(),
    note: "This explanation is built from the stored evidence. No AI call was made.",
  };
}

interface CompareRow {
  id: string;
  name: string;
  blinded: boolean;
  rank: number;
  match: number;
  range: { low: number; high: number };
  knockout: string;
  knockout_reasons: { label: string; result: string; reason: string }[];
  summary: string;
  risks: string[];
  questions: string[];
  criteria: Record<
    string,
    {
      score: number | null;
      confidence: number;
      evidence: { quote: string; source: string }[];
      gap: string | null;
    }
  >;
  experience_months: number | null;
  current_title: string | null;
}

/** Side by side view of 2 to 4 candidates for one job. */
export async function compareCandidates(actor: Actor, jobId: string, applicationIds: string[]) {
  if (applicationIds.length < 2 || applicationIds.length > 4)
    throw E.invalid("Pick 2 to 4 candidates to compare");
  const sl = await getShortlist(actor, jobId, { topN: 10 });
  if (!sl.rubric) throw E.conflict("There is no approved rubric for this job yet.");
  const people: CompareRow[] = [];
  for (const id of applicationIds) {
    const row = sl.rows.find((r) => r.id === id);
    if (!row) throw E.notFound("One of those candidates is not scored in this job");
    const { s } = await loadScored(actor, id);
    const d = (s?.details ?? {}) as Partial<ScoreDetails>;
    people.push({
      id,
      name: row.name,
      blinded: row.blinded,
      rank: row.rank,
      match: row.match,
      range: { low: row.low, high: row.high },
      knockout: row.knockout,
      knockout_reasons: row.knockout_reasons,
      summary: s?.summary ?? "",
      risks: d.risks ?? [],
      questions: d.questions ?? [],
      criteria: Object.fromEntries(
        ((s?.criteria ?? []) as StoredCriterion[]).map((c) => [
          c.key,
          { score: c.score, confidence: c.confidence, evidence: c.evidence, gap: c.gap },
        ]),
      ),
      experience_months: row.experience_months,
      current_title: row.current_title,
    });
  }
  const best = (key: string) =>
    Math.max(...people.map((p) => (p.criteria[key]?.score ?? -1) as number));
  return {
    job_id: sl.job_id,
    criteria: sl.rubric.criteria.map((c) => ({ ...c, best_score: best(c.key) })),
    people,
  };
}

export { compareRank };
