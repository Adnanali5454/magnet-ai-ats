/**
 * Adapter between assessments and the Match score (plan 7.7 / 7.15): a finished test is one more weighted criterion next to the rubric's.
 * The screening service stays as it is; getShortlist calls this and merges the criteria and scores before ranking.
 * A test counts only when its `match_weight` is above 0. Score 0 to 5 = percent / 20. Confidence is lower while answers wait for a person.
 */
import { and, eq, gt, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { assessmentResults, assessments } from "../db/schema";
import type { WeightedCriterion } from "@/lib/screening";

export interface AssessmentMatchSource {
  criteria: (WeightedCriterion & { label: string; tier: "core" | "nice" })[];
  scores: Map<string, Record<string, { score: number | null; confidence: number }>>;
}

export async function assessmentMatchSource(
  db: Db,
  workspaceId: string,
  jobId: string,
): Promise<AssessmentMatchSource> {
  const tests = await db
    .select()
    .from(assessments)
    .where(
      and(
        eq(assessments.workspaceId, workspaceId),
        eq(assessments.jobId, jobId),
        gt(assessments.matchWeight, 0),
        sql`${assessments.status} <> 'archived'`,
      ),
    );
  const out: AssessmentMatchSource = { criteria: [], scores: new Map() };
  for (const t of tests) {
    const key = `assessment_${t.id.slice(0, 8)}`;
    out.criteria.push({ key, weight: t.matchWeight, tier: "nice", label: `Test: ${t.name}` });
    const rows = await db
      .select({
        applicationId: assessmentResults.applicationId,
        percent: assessmentResults.percent,
        needsReview: assessmentResults.needsReview,
      })
      .from(assessmentResults)
      .where(and(eq(assessmentResults.assessmentId, t.id), eq(assessmentResults.isCurrent, true)));
    for (const r of rows) {
      const m = out.scores.get(r.applicationId) ?? {};
      m[key] = {
        score: Math.round((Number(r.percent) / 20) * 100) / 100,
        confidence: r.needsReview > 0 ? 0.6 : 0.95,
      };
      out.scores.set(r.applicationId, m);
    }
  }
  return out;
}
