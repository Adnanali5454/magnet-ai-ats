/**
 * Human scorecards (plan 7.8/7.9). One per interviewer per interview, a rating and an evidence note per criterion of the stage's
 * scorecard, a recommendation. Draft until submitted; then locked: later changes are audited amendments with a reason.
 * Blind until submit: a person who scores an interview sees nobody else's scorecard for it until they have submitted their own.
 * Every read of scorecards is audited. The AI draft lives in scorecard_drafts and is never mixed into these rows.
 */
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { audit, E, fire, has, need, uuidOr404, type Actor } from "../ats/ctx";
import {
  applicationEvents,
  applications,
  interviewParticipants,
  interviews,
  jobScorecards,
  jobStages,
  scorecardAmendments,
  scorecards,
  users,
} from "../db/schema";
import type { Db } from "../db/client";
import { RECOMMENDATIONS } from "@/lib/interviews";
import { loadInterview } from "./access";
import { markCompleted } from "./service";

type IvRow = typeof interviews.$inferSelect;
type Card = typeof scorecards.$inferSelect;
export interface Criterion {
  key: string;
  label: string;
  description?: string;
  weight?: number;
}
export const DEFAULT_CRITERIA: Criterion[] = [
  { key: "role_skills", label: "Role skills", description: "Can they do the work the job needs?" },
  {
    key: "problem_solving",
    label: "Problem solving",
    description: "How they break down and solve a problem.",
  },
  { key: "communication", label: "Communication", description: "Clear, honest, listens well." },
  {
    key: "ownership",
    label: "Ownership",
    description: "Takes responsibility and finishes things.",
  },
];

export const RatingInput = z.object({
  key: z.string().max(60),
  score: z.number().int().min(1).max(5),
  evidence: z.string().trim().max(2000).optional(),
});
export const ScorecardInput = z.object({
  ratings: z.array(RatingInput).max(30).default([]),
  recommendation: z.enum(RECOMMENDATIONS).optional(),
  summary: z.string().trim().max(4000).optional(),
  submit: z.boolean().default(false),
  dry_run: z.boolean().default(false),
});

export async function criteriaFor(db: Db, iv: IvRow): Promise<Criterion[]> {
  let stageId = iv.stageId;
  if (!stageId) {
    const [a] = await db
      .select({ s: applications.stageId })
      .from(applications)
      .where(eq(applications.id, iv.applicationId));
    stageId = a?.s ?? null;
  }
  if (stageId) {
    const [card] = await db.select().from(jobScorecards).where(eq(jobScorecards.stageId, stageId));
    const c = (card?.criteria ?? []) as Criterion[];
    if (c.length) return c;
  }
  return DEFAULT_CRITERIA;
}

const sitsOn = async (db: Db, interviewId: string, userId: string | null) => {
  if (!userId) return null;
  const [p] = await db
    .select()
    .from(interviewParticipants)
    .where(
      and(
        eq(interviewParticipants.interviewId, interviewId),
        eq(interviewParticipants.userId, userId),
      ),
    );
  return p ?? null;
};

/** May this person write a scorecard for this interview? Participants who score, or Admin / Recruiter / Hiring Manager in scope. */
async function canWrite(actor: Actor, iv: IvRow) {
  need(actor, "scorecards.submit");
  const p = await sitsOn(actor.db, iv.id, actor.userId);
  if (p) {
    if (!p.scores)
      throw E.forbidden("You are shadowing this interview, so there is no scorecard to fill");
    return;
  }
  if (!has(actor, "magnet_admin", "recruiter", "hiring_manager"))
    throw E.forbidden("You are not on the panel of this interview");
}

export async function getMyScorecard(actor: Actor, interviewId: string) {
  need(actor, "scorecards.submit");
  const iv = await loadInterview(actor, interviewId);
  await canWrite(actor, iv);
  const criteria = await criteriaFor(actor.db, iv);
  const [mine] = actor.userId
    ? await actor.db
        .select()
        .from(scorecards)
        .where(and(eq(scorecards.interviewId, iv.id), eq(scorecards.userId, actor.userId)))
    : [];
  if (mine && !mine.openedAt && iv.endsAt && iv.endsAt.getTime() < Date.now())
    await actor.db
      .update(scorecards)
      .set({ openedAt: new Date() })
      .where(eq(scorecards.id, mine.id));
  await audit(actor, "scorecard.read", "interview", iv.id, undefined, { own: true });
  return {
    interview_id: iv.id,
    criteria,
    scorecard: mine ? shapeCard(mine) : null,
    locked: mine?.status === "submitted",
  };
}

const shapeCard = (c: Card, name?: string) => ({
  id: c.id,
  interview_id: c.interviewId,
  user_id: c.userId,
  name,
  status: c.status,
  ratings: c.ratings as { key: string; label?: string; score: number; evidence?: string }[],
  recommendation: c.recommendation,
  summary: c.summary,
  submitted_at: c.submittedAt?.toISOString() ?? null,
  amended_count: c.amendedCount,
});

export async function saveScorecard(
  actor: Actor,
  interviewId: string,
  raw: z.input<typeof ScorecardInput>,
) {
  const input = ScorecardInput.parse(raw);
  const iv = await loadInterview(actor, interviewId);
  await canWrite(actor, iv);
  if (!actor.userId) throw E.forbidden();
  if (iv.status === "requested" || iv.status === "cancelled")
    throw E.conflict(`This interview is ${iv.status}, so there is nothing to score yet`);
  const criteria = await criteriaFor(actor.db, iv);
  const byKey = new Map(criteria.map((c) => [c.key, c]));
  const bad = input.ratings.filter((r) => !byKey.has(r.key));
  if (bad.length) throw E.invalid(`Not on this scorecard: ${bad.map((b) => b.key).join(", ")}`);
  if (new Set(input.ratings.map((r) => r.key)).size !== input.ratings.length)
    throw E.invalid("Each criterion can be rated once");
  const [existing] = await actor.db
    .select()
    .from(scorecards)
    .where(and(eq(scorecards.interviewId, iv.id), eq(scorecards.userId, actor.userId)));
  if (existing?.status === "submitted")
    throw E.conflict(
      "This scorecard is submitted and locked. Use an amendment with a reason to change it.",
    );
  if (input.submit) {
    const missing = criteria.filter((c) => !input.ratings.some((r) => r.key === c.key));
    if (missing.length)
      throw E.invalid(`Rate every criterion: missing ${missing.map((m) => m.label).join(", ")}`);
    const noEvidence = input.ratings.filter(
      (r) => [1, 2, 5].includes(r.score) && (r.evidence ?? "").length < 5,
    );
    if (noEvidence.length)
      throw E.invalid(
        `Add a short note for ratings of 1, 2 or 5: ${noEvidence.map((n) => byKey.get(n.key)!.label).join(", ")}`,
      );
    if (!input.recommendation) throw E.invalid("Choose a recommendation");
  }
  if (input.dry_run)
    return {
      dry_run: true,
      would: input.submit ? "submit and lock the scorecard" : "save a draft",
    };
  const ratings = input.ratings.map((r) => ({ ...r, label: byKey.get(r.key)!.label }));
  const now = new Date();
  const values = {
    ratings,
    recommendation: input.recommendation ?? null,
    summary: input.summary ?? null,
    status: input.submit ? "submitted" : "draft",
    submittedAt: input.submit ? now : null,
  };
  let card: Card;
  if (existing) {
    [card] = await actor.db
      .update(scorecards)
      .set(values)
      .where(eq(scorecards.id, existing.id))
      .returning();
  } else {
    [card] = await actor.db
      .insert(scorecards)
      .values({
        workspaceId: actor.workspaceId,
        interviewId: iv.id,
        applicationId: iv.applicationId,
        stageId: iv.stageId,
        userId: actor.userId,
        ...values,
      })
      .returning();
  }
  if (!input.submit) return { ok: true, scorecard: shapeCard(card) };

  // timeline event: the existing stage rule counts these
  const [app] = await actor.db
    .select()
    .from(applications)
    .where(eq(applications.id, iv.applicationId));
  const stageId = iv.stageId ?? app?.stageId ?? null;
  const [stage] = stageId
    ? await actor.db.select().from(jobStages).where(eq(jobStages.id, stageId))
    : [];
  await actor.db.insert(applicationEvents).values({
    workspaceId: actor.workspaceId,
    candidateId: iv.candidateId,
    applicationId: iv.applicationId,
    jobId: iv.jobId,
    type: "scorecard_submitted",
    actorId: actor.userId,
    actorLabel: actor.label,
    data: {
      interview_id: iv.id,
      stage_id: stageId,
      stage: stage?.name,
      // blind until submit: the timeline never carries ratings, comments or the recommendation
      recommender: actor.label,
    },
  });
  await audit(actor, "scorecard.submitted", "interview", iv.id, undefined, {
    scorecard_id: card.id,
    recommendation: input.recommendation,
  });
  await fire(actor, "scorecard.submitted", {
    scorecard_id: card.id,
    interview_id: iv.id,
    application_id: iv.applicationId,
    candidate_id: iv.candidateId,
    job_id: iv.jobId,
    stage: stage?.name,
  });
  if (iv.status === "scheduled" && iv.endsAt && iv.endsAt.getTime() < Date.now())
    await markCompleted(actor, iv);
  return { ok: true, scorecard: shapeCard(card) };
}

export const AmendInput = z.object({
  reason: z.string().trim().min(5).max(500),
  ratings: z.array(RatingInput).max(30).optional(),
  recommendation: z.enum(RECOMMENDATIONS).optional(),
  summary: z.string().trim().max(4000).optional(),
  dry_run: z.boolean().default(false),
});
export async function amendScorecard(
  actor: Actor,
  scorecardId: string,
  raw: z.input<typeof AmendInput>,
) {
  need(actor, "scorecards.submit");
  const input = AmendInput.parse(raw);
  const [card] = await actor.db
    .select()
    .from(scorecards)
    .where(
      and(
        eq(scorecards.id, uuidOr404(scorecardId, "scorecard")),
        eq(scorecards.workspaceId, actor.workspaceId),
      ),
    );
  if (!card) throw E.notFound("No such scorecard");
  const iv = await loadInterview(actor, card.interviewId);
  if (card.userId !== actor.userId && !has(actor, "magnet_admin"))
    throw E.forbidden("Only the author or a Magnet Admin can amend a scorecard");
  if (card.status !== "submitted")
    throw E.conflict("This scorecard is still a draft: edit it directly");
  const criteria = await criteriaFor(actor.db, iv);
  const byKey = new Map(criteria.map((c) => [c.key, c]));
  if (input.ratings?.some((r) => !byKey.has(r.key)))
    throw E.invalid("A rating is not on this scorecard");
  if (input.dry_run)
    return { dry_run: true, would: "record the change with your reason and keep the old version" };
  const before = {
    ratings: card.ratings,
    recommendation: card.recommendation,
    summary: card.summary,
  };
  const merged = input.ratings
    ? input.ratings.map((r) => ({ ...r, label: byKey.get(r.key)!.label }))
    : (card.ratings as unknown[]);
  const after = {
    ratings: merged,
    recommendation: input.recommendation ?? card.recommendation,
    summary: input.summary ?? card.summary,
  };
  await actor.db.insert(scorecardAmendments).values({
    workspaceId: actor.workspaceId,
    scorecardId: card.id,
    amendedBy: actor.userId,
    reason: input.reason,
    before,
    after,
  });
  const [upd] = await actor.db
    .update(scorecards)
    .set({ ...after, amendedCount: card.amendedCount + 1 })
    .where(eq(scorecards.id, card.id))
    .returning();
  await audit(actor, "scorecard.amended", "scorecard", card.id, before, {
    ...after,
    reason: input.reason,
  });
  await fire(actor, "scorecard.amended", {
    scorecard_id: card.id,
    interview_id: card.interviewId,
    application_id: card.applicationId,
  });
  return { ok: true, scorecard: shapeCard(upd) };
}

/* -------------------------------------------------------- blind reading */

/** Interviews of an application the actor scores on, and whether they have submitted each. */
export async function blindState(db: Db, actor: Actor, interviewIds: string[]) {
  const sit = new Map<string, boolean>(); // interviewId -> submitted own
  if (!actor.userId || !interviewIds.length) return sit;
  const parts = await db
    .select()
    .from(interviewParticipants)
    .where(
      and(
        inArray(interviewParticipants.interviewId, interviewIds),
        eq(interviewParticipants.userId, actor.userId),
      ),
    );
  const mine = await db
    .select()
    .from(scorecards)
    .where(
      and(
        inArray(scorecards.interviewId, interviewIds),
        eq(scorecards.userId, actor.userId),
        eq(scorecards.status, "submitted"),
      ),
    );
  for (const p of parts)
    if (p.scores)
      sit.set(
        p.interviewId,
        mine.some((m) => m.interviewId === p.interviewId),
      );
  return sit;
}

const canSeeScorecards = (a: Actor) =>
  has(a, "magnet_admin", "recruiter", "hiring_manager", "viewer", "interviewer");

/** Scorecards of one interview. Submitted ones of other people appear only when the actor is allowed (blind until submit). */
export async function listScorecards(actor: Actor, interviewId: string) {
  need(actor, "interviews.view");
  if (!canSeeScorecards(actor)) throw E.forbidden();
  const iv = await loadInterview(actor, interviewId);
  const blind = await blindState(actor.db, actor, [iv.id]);
  const gated = blind.has(iv.id) && !blind.get(iv.id);
  const rows = await actor.db
    .select({ c: scorecards, name: users.name })
    .from(scorecards)
    .innerJoin(users, eq(users.id, scorecards.userId))
    .where(eq(scorecards.interviewId, iv.id))
    .orderBy(asc(scorecards.createdAt));
  const visible = rows.filter(
    (r) => r.c.userId === actor.userId || (r.c.status === "submitted" && !gated),
  );
  await audit(actor, "scorecard.read", "interview", iv.id, undefined, {
    count: visible.length,
    hidden: rows.length - visible.length,
  });
  return {
    interview_id: iv.id,
    blind: gated,
    hidden_count: rows.length - visible.length,
    message: gated ? "Submit your own scorecard to see what the others wrote." : undefined,
    scorecards: visible.map((r) => shapeCard(r.c, r.name)),
  };
}

/* ------------------------------------------------------- stage rule hook */

/** Names of people who still owe a scorecard for finished interviews at a stage. Empty means the stage rule is satisfied on this side. */
export async function outstandingScorecards(
  db: Db,
  applicationId: string,
  stageId: string,
): Promise<string[]> {
  const rows = await db.execute<{ name: string }>(sql`
    select distinct u.name
    from interviews iv
    join interview_participants ip on ip.interview_id = iv.id and ip.scores
    join users u on u.id = ip.user_id
    where iv.application_id = ${applicationId}
      and iv.stage_id = ${stageId}
      and iv.status in ('scheduled','completed')
      and iv.ends_at < now()
      and not exists (select 1 from scorecards s where s.interview_id = iv.id and s.user_id = ip.user_id and s.status = 'submitted')
    order by u.name`);
  return rows.map((r) => r.name);
}

void desc;
