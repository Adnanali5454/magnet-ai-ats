/**
 * Learning from decisions (plan 9.3). Every time a person advances or rejects an application that has a score, the score at that moment is
 * stored (screening_decisions). From enough of them Magnet SUGGESTS a weight change, for example "You advanced 8 of 10 with strong
 * portfolios despite low years of experience. Raise the portfolio weight?". A suggestion changes nothing: a person accepts (which saves and
 * approves a new rubric version) or dismisses it. Nothing in this file moves a candidate.
 */
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import {
  applicationScores,
  jobCriteria,
  screeningDecisions,
  weightSuggestions,
} from "../db/schema";
import { E, audit, uuidOr404, type Actor } from "../ats/ctx";
import { loadJobFor, rowToRubric, listVersions, activeOf } from "./rubric";
import { approveRubric } from "./approve";
import type { StoredCriterion } from "./score";

/** Best effort and silent: a failure here must never block the recruiter's click. */
export async function captureDecision(
  db: Db,
  d: {
    workspaceId: string;
    applicationId: string;
    jobId: string;
    decision: "advanced" | "rejected";
    userId: string | null;
  },
): Promise<void> {
  try {
    const [s] = await db
      .select()
      .from(applicationScores)
      .where(
        and(
          eq(applicationScores.applicationId, d.applicationId),
          eq(applicationScores.kind, "match"),
          eq(applicationScores.isCurrent, true),
        ),
      );
    if (!s) return;
    const scores = Object.fromEntries(
      ((s.criteria as StoredCriterion[]) ?? []).map((c) => [c.key, c.score]),
    );
    await db
      .insert(screeningDecisions)
      .values({
        workspaceId: d.workspaceId,
        jobId: d.jobId,
        applicationId: d.applicationId,
        decision: d.decision,
        matchScore: s.score,
        rubricVersion: s.rubricVersion,
        scores,
        decidedBy: d.userId,
      })
      .onConflictDoNothing();
  } catch {
    /* learning signal only */
  }
}

const MIN_DECISIONS = 10;
const MIN_ADVANCED = 5;

export async function computeSuggestions(db: Db, workspaceId: string, jobId: string) {
  const versions = await listVersions(db, jobId);
  const active = activeOf(versions);
  if (!active) return [];
  const rubric = rowToRubric(active);
  const decisions = await db
    .select()
    .from(screeningDecisions)
    .where(eq(screeningDecisions.jobId, jobId));
  const adv = decisions.filter((d) => d.decision === "advanced");
  if (decisions.length < MIN_DECISIONS || adv.length < MIN_ADVANCED) return [];
  const rej = decisions.filter((d) => d.decision === "rejected");
  const total = rubric.criteria.reduce((t, c) => t + c.weight, 0) || 1;
  const avg = 1 / rubric.criteria.length;
  const share = (ds: typeof adv, key: string, test: (n: number) => boolean) => {
    const known = ds.filter(
      (d) => typeof (d.scores as Record<string, number | null>)[key] === "number",
    );
    return {
      n: ds.length,
      k: known.filter((d) => test((d.scores as Record<string, number>)[key])).length,
    };
  };
  const out: {
    criterionKey: string;
    direction: "raise" | "lower";
    from: number;
    to: number;
    message: string;
    evidence: Record<string, unknown>;
  }[] = [];
  // weak criteria among advanced candidates, with a heavy weight: "despite low X"
  const lowOnes = rubric.criteria
    .map((c) => ({ c, s: share(adv, c.key, (v) => v <= 2) }))
    .filter((x) => x.s.k / adv.length >= 0.4 && x.c.weight / total >= avg);
  for (const c of rubric.criteria) {
    const strongAdv = share(adv, c.key, (v) => v >= 4);
    const strongRej = rej.length >= 3 ? share(rej, c.key, (v) => v >= 4) : { n: 0, k: 0 };
    const advRate = strongAdv.k / adv.length;
    const rejRate = strongRej.n ? strongRej.k / strongRej.n : 0.3;
    if (advRate >= 0.6 && advRate - rejRate >= 0.25 && c.weight / total <= avg * 1.05) {
      const to = Math.min(10, Math.round((c.weight + 2) * 10) / 10);
      if (to > c.weight) {
        const despite = lowOnes.find((x) => x.c.key !== c.key);
        out.push({
          criterionKey: c.key,
          direction: "raise",
          from: c.weight,
          to,
          message: `You advanced ${strongAdv.k} of ${adv.length} with strong ${c.label.toLowerCase()}${despite ? ` despite low ${despite.c.label.toLowerCase()}` : ""}. Raise the ${c.label.toLowerCase()} weight from ${c.weight} to ${to}?`,
          evidence: {
            advanced: adv.length,
            advanced_strong: strongAdv.k,
            rejected: rej.length,
            rejected_strong: strongRej.k,
            decisions: decisions.length,
          },
        });
      }
    }
  }
  for (const x of lowOnes) {
    const to = Math.max(1, Math.round((x.c.weight - 2) * 10) / 10);
    if (to < x.c.weight && !out.some((o) => o.criterionKey === x.c.key))
      out.push({
        criterionKey: x.c.key,
        direction: "lower",
        from: x.c.weight,
        to,
        message: `You advanced ${x.s.k} of ${adv.length} candidates who scored low on ${x.c.label.toLowerCase()}. Lower its weight from ${x.c.weight} to ${to}?`,
        evidence: { advanced: adv.length, advanced_weak: x.s.k, decisions: decisions.length },
      });
  }
  return out.map((o) => ({ ...o, rubricVersion: rubric.version }));
}

/** Refreshes the stored suggestions for the job and returns the pending ones. Dismissed ones for the same rubric version stay dismissed. */
export async function getSuggestions(actor: Actor, jobId: string) {
  const job = await loadJobFor(actor, jobId, "screening.view");
  const fresh = await computeSuggestions(actor.db, actor.workspaceId, job.id);
  for (const f of fresh)
    await actor.db
      .insert(weightSuggestions)
      .values({
        workspaceId: actor.workspaceId,
        jobId: job.id,
        criterionKey: f.criterionKey,
        direction: f.direction,
        fromWeight: String(f.from),
        toWeight: String(f.to),
        message: f.message,
        evidence: f.evidence,
        rubricVersion: f.rubricVersion,
      })
      .onConflictDoUpdate({
        target: [
          weightSuggestions.jobId,
          weightSuggestions.rubricVersion,
          weightSuggestions.criterionKey,
          weightSuggestions.direction,
        ],
        set: {
          message: f.message,
          evidence: f.evidence,
          status: "pending",
          decidedAt: null,
        },
        setWhere: inArray(weightSuggestions.status, ["pending", "expired"]),
      });
  const versions = await listVersions(actor.db, job.id);
  const active = activeOf(versions);
  // A pending suggestion expires when the rubric moved on or when the decisions no longer support it (it comes back if they do again).
  const keep = new Set(fresh.map((f) => `${f.rubricVersion}|${f.criterionKey}|${f.direction}`));
  const pending = await actor.db
    .select()
    .from(weightSuggestions)
    .where(and(eq(weightSuggestions.jobId, job.id), eq(weightSuggestions.status, "pending")));
  const dead = pending.filter(
    (r) =>
      r.rubricVersion !== active?.version ||
      !keep.has(`${r.rubricVersion}|${r.criterionKey}|${r.direction}`),
  );
  if (dead.length)
    await actor.db
      .update(weightSuggestions)
      .set({ status: "expired", decidedAt: new Date() })
      .where(
        inArray(
          weightSuggestions.id,
          dead.map((d) => d.id),
        ),
      );
  const deadIds = new Set(dead.map((d) => d.id));
  const rows = pending.filter((r) => !deadIds.has(r.id));
  return rows
    .filter((r) => r.rubricVersion === active?.version)
    .map((r) => ({
      id: r.id,
      criterion_key: r.criterionKey,
      direction: r.direction,
      from_weight: Number(r.fromWeight),
      to_weight: Number(r.toWeight),
      message: r.message,
      evidence: r.evidence,
      note: "A suggestion only. Nothing changes unless you accept it.",
    }));
}

export async function respondToSuggestion(
  actor: Actor,
  suggestionId: string,
  accept: boolean,
  opts: { viaSession?: boolean } = {},
) {
  const id = uuidOr404(suggestionId, "suggestion");
  const [sg] = await actor.db
    .select()
    .from(weightSuggestions)
    .where(and(eq(weightSuggestions.id, id), eq(weightSuggestions.workspaceId, actor.workspaceId)));
  if (!sg) throw E.notFound("No such suggestion");
  const job = await loadJobFor(actor, sg.jobId, "screening.manage");
  if (sg.status !== "pending") throw E.conflict(`This suggestion was already ${sg.status}`);
  let result: unknown = null;
  if (accept) {
    if (!opts.viaSession)
      throw E.forbidden(
        "Accepting a weight change makes a new rubric version, so a person must do it in the Magnet web app, not through an API key or an agent.",
      );
    const versions = await listVersions(actor.db, job.id);
    const active = activeOf(versions);
    if (!active) throw E.conflict("There is no approved rubric to change");
    if (sg.rubricVersion !== active.version) {
      await actor.db
        .update(weightSuggestions)
        .set({ status: "expired", decidedAt: new Date() })
        .where(eq(weightSuggestions.id, sg.id));
      throw E.conflict(
        "The rubric changed since this suggestion was made, so it has expired. Ask for fresh suggestions.",
      );
    }
    const rb = rowToRubric(active);
    const { saveRubric } = await import("./rubric");
    const saved = await saveRubric(actor, job.id, {
      criteria: rb.criteria.map((c) =>
        c.key === sg.criterionKey ? { ...c, weight: Number(sg.toWeight) } : c,
      ),
      knockouts: rb.knockouts,
      redFlags: rb.redFlags,
      evidenceRules: rb.evidenceRules,
      changeNote: `Weight change you accepted: ${sg.message}`,
    });
    const savedVersion = (saved as { version: number }).version;
    try {
      result = await approveRubric(actor, job.id, savedVersion, { viaSession: true });
    } catch (err) {
      // never leave a half made draft behind when approval is refused
      await actor.db
        .delete(jobCriteria)
        .where(
          and(
            eq(jobCriteria.jobId, job.id),
            eq(jobCriteria.version, savedVersion),
            isNull(jobCriteria.approvedAt),
          ),
        );
      throw err;
    }
  }
  await actor.db
    .update(weightSuggestions)
    .set({
      status: accept ? "accepted" : "dismissed",
      decidedBy: actor.userId,
      decidedAt: new Date(),
    })
    .where(eq(weightSuggestions.id, sg.id));
  await audit(
    actor,
    accept ? "screening.suggestion_accepted" : "screening.suggestion_dismissed",
    "job",
    job.id,
    undefined,
    { suggestion_id: sg.id, criterion: sg.criterionKey },
  );
  return { id: sg.id, status: accept ? "accepted" : "dismissed", result };
}

export { sql };
