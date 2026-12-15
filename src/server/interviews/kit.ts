/**
 * Panel kit (everything an interviewer needs on one page) and the debrief (side by side panel feedback). Interviewers get no contact
 * details and no AI scores. Previous rounds' scorecards follow the blind-until-submit rule.
 */
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { audit, E, has, need, uuidOr404, type Actor } from "../ats/ctx";
import { maskIdentityRows } from "../screening/blind";
import { applicationScope, isInternal } from "../ats/access";
import { aadNote, decField } from "../ats/pii";
import {
  applications,
  candidateFiles,
  candidateProfiles,
  candidates,
  debriefNotes,
  interviewParticipants,
  interviews,
  jobCriteria,
  jobStages,
  jobs,
  notes,
  scorecards,
  users,
} from "../db/schema";
import { loadInterview } from "./access";
import { blindState, criteriaFor, type Criterion } from "./scorecards";
import { shapeInterviews } from "./service";
import { RECOMMENDATION_SCORE, type Recommendation } from "@/lib/interviews";

/** Suggested questions: a placeholder drawn from the rubric until the AI guide arrives (part B). One per criterion. */
export function suggestedQuestions(
  criteria: Criterion[],
): { criterion: string; question: string }[] {
  return criteria.map((c) => ({
    criterion: c.label,
    question: `Tell me about a recent time you showed ${c.label.toLowerCase()}. What did you do, and what happened?`,
  }));
}

export async function getPanelKit(actor: Actor, interviewId: string) {
  need(actor, "interviews.view");
  const iv = await loadInterview(actor, interviewId);
  const [cand] = await actor.db.select().from(candidates).where(eq(candidates.id, iv.candidateId));
  const [app] = await actor.db
    .select()
    .from(applications)
    .where(and(eq(applications.id, iv.applicationId), applicationScope(actor, "applications")));
  if (!cand || !app) throw E.notFound("No such interview");
  const [job] = await actor.db.select().from(jobs).where(eq(jobs.id, iv.jobId));
  const criteria = await criteriaFor(actor.db, iv);
  const [rubric] = await actor.db
    .select()
    .from(jobCriteria)
    .where(and(eq(jobCriteria.jobId, iv.jobId), eq(jobCriteria.aiOrigin, false)))
    .orderBy(desc(jobCriteria.version))
    .limit(1);
  const [profile] = await actor.db
    .select()
    .from(candidateProfiles)
    .where(and(eq(candidateProfiles.candidateId, cand.id), eq(candidateProfiles.isCurrent, true)));
  const [resume] = await actor.db
    .select({ id: candidateFiles.id, name: candidateFiles.originalName, mime: candidateFiles.mime })
    .from(candidateFiles)
    .where(
      and(
        eq(candidateFiles.candidateId, cand.id),
        eq(candidateFiles.isCurrent, true),
        eq(candidateFiles.kind, "resume"),
      ),
    )
    .orderBy(desc(candidateFiles.createdAt))
    .limit(1);
  const data = (profile?.data ?? {}) as {
    summary?: string;
    experience?: { title?: string; company?: string; start?: string; end?: string }[];
  };

  const all = await actor.db
    .select()
    .from(interviews)
    .where(and(eq(interviews.applicationId, iv.applicationId)))
    .orderBy(asc(interviews.round), asc(interviews.createdAt));
  const blind = await blindState(
    actor.db,
    actor,
    all.map((a) => a.id),
  );
  const earlier = all.filter(
    (a) => a.id !== iv.id && a.round < iv.round && a.status !== "cancelled",
  );
  const previous = [];
  for (const p of earlier) {
    // blind per interview: still gated if the actor sat on that earlier round and never submitted, or has not yet scored this one
    const gated = (blind.has(p.id) && !blind.get(p.id)) || (blind.has(iv.id) && !blind.get(iv.id));
    const rows = gated
      ? []
      : await actor.db
          .select({ c: scorecards, name: users.name })
          .from(scorecards)
          .innerJoin(users, eq(users.id, scorecards.userId))
          .where(and(eq(scorecards.interviewId, p.id), eq(scorecards.status, "submitted")));
    previous.push({
      interview_id: p.id,
      round: p.round,
      type: p.type,
      status: p.status,
      starts_at: p.startsAt?.toISOString() ?? null,
      hidden: gated,
      scorecards: rows.map((r) => ({
        name: r.name,
        recommendation: r.c.recommendation,
        summary: r.c.summary,
      })),
    });
  }
  let noteRows: { body: string; author: string; at: string }[] = [];
  if (isInternal(actor)) {
    const ns = await actor.db
      .select({ n: notes, author: users.name })
      .from(notes)
      .leftJoin(users, eq(users.id, notes.authorId))
      .where(and(eq(notes.candidateId, cand.id), eq(notes.isPrivate, false)))
      .orderBy(desc(notes.createdAt))
      .limit(10);
    noteRows = ns.map((r) => ({
      body: decField(r.n.bodyEnc, aadNote(r.n.id)) ?? "",
      author: r.author ?? "",
      at: r.n.createdAt.toISOString(),
    }));
  }
  await audit(actor, "interview.kit_read", "interview", iv.id);
  // blind mode: the candidate card shows an alias and no headline, city or original file until this person un-blinds the application
  const [maskedCand] = await maskIdentityRows(
    actor.db,
    actor,
    [
      {
        name: cand.fullName,
        headline: cand.headline,
        city: cand.city,
        blinded: false,
        resume: (resume ?? null) as typeof resume | null,
      },
    ],
    () => ({ candidateId: cand.id, applicationId: iv.applicationId }),
    (r, alias) => ({ ...r, name: alias, headline: null, city: null, blinded: true, resume: null }),
  );
  return {
    interview: (await shapeInterviews(actor, [iv]))[0],
    candidate: {
      blinded: maskedCand.blinded,
      id: cand.id,
      name: maskedCand.name,
      headline: maskedCand.headline,
      current_title: cand.currentTitle,
      current_company: cand.currentCompany,
      city: maskedCand.city,
      experience_months: cand.totalExperienceMonths,
      skills: cand.skills as string[],
      summary: data.summary ?? null,
      experience: (data.experience ?? [])
        .slice(0, 4)
        .map((e) => ({ title: e.title, company: e.company, start: e.start, end: e.end })),
      // never for interviewers: AI scores
      match_score: isInternal(actor) && app.matchScore ? Number(app.matchScore) : null,
    },
    job: {
      id: job?.id,
      title: job?.title,
      description: job?.description ? String(job.description).slice(0, 1500) : null,
    },
    resume: maskedCand.resume,
    rubric: rubric
      ? {
          version: rubric.version,
          criteria: rubric.criteria as {
            key: string;
            label: string;
            weight?: number;
            must?: boolean;
          }[],
        }
      : null,
    scorecard_criteria: criteria,
    suggested_questions: suggestedQuestions(criteria),
    previous_rounds: previous,
    notes: noteRows,
    recording: { enabled: iv.recordingEnabled },
  };
}

/* ----------------------------------------------------------------- debrief */

const avg = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);

export async function getDebrief(actor: Actor, applicationId: string, stageId?: string) {
  need(actor, "interviews.view");
  if (!has(actor, "magnet_admin", "recruiter", "hiring_manager", "viewer", "interviewer"))
    throw E.forbidden();
  const [app] = await actor.db
    .select()
    .from(applications)
    .where(
      and(
        eq(applications.id, uuidOr404(applicationId, "application")),
        eq(applications.workspaceId, actor.workspaceId),
        applicationScope(actor, "applications"),
      ),
    );
  if (!app) throw E.notFound("No such application");
  const sid = stageId ?? app.stageId;
  const ivs = await actor.db
    .select()
    .from(interviews)
    .where(and(eq(interviews.applicationId, app.id), sid ? eq(interviews.stageId, sid) : undefined))
    .orderBy(asc(interviews.round));
  const done = ivs.filter((i) => i.status !== "cancelled");
  const blind = await blindState(
    actor.db,
    actor,
    done.map((i) => i.id),
  );
  const gatedIds = new Set(
    done.filter((i) => blind.has(i.id) && !blind.get(i.id)).map((i) => i.id),
  );
  const rows = done.length
    ? await actor.db
        .select({ c: scorecards, name: users.name })
        .from(scorecards)
        .innerJoin(users, eq(users.id, scorecards.userId))
        .where(
          and(
            inArray(
              scorecards.interviewId,
              done.map((i) => i.id),
            ),
            eq(scorecards.status, "submitted"),
          ),
        )
    : [];
  const visible = rows.filter((r) => !gatedIds.has(r.c.interviewId) || r.c.userId === actor.userId);
  const criteriaMap = new Map<string, { key: string; label: string }>();
  for (const r of visible)
    for (const x of r.c.ratings as { key: string; label?: string }[])
      criteriaMap.set(x.key, { key: x.key, label: x.label ?? x.key });
  const matrix = [...criteriaMap.values()].map((cr) => {
    const cells = visible
      .map((r) => {
        const x = (r.c.ratings as { key: string; score: number; evidence?: string }[]).find(
          (y) => y.key === cr.key,
        );
        return x
          ? { scorecard_id: r.c.id, name: r.name, score: x.score, evidence: x.evidence ?? null }
          : null;
      })
      .filter(Boolean) as {
      scorecard_id: string;
      name: string;
      score: number;
      evidence: string | null;
    }[];
    const scores = cells.map((c) => c.score);
    const spread = scores.length ? Math.max(...scores) - Math.min(...scores) : 0;
    return {
      ...cr,
      cells,
      mean: avg(scores),
      spread,
      disagreement: scores.length > 1 && spread >= 2,
    };
  });
  const recs = visible
    .map((r) => r.c.recommendation as Recommendation | null)
    .filter(Boolean) as Recommendation[];
  const signs = new Set(recs.map((r) => Math.sign(RECOMMENDATION_SCORE[r])));
  const notesRows = await actor.db
    .select({ n: debriefNotes, name: users.name })
    .from(debriefNotes)
    .leftJoin(users, eq(users.id, debriefNotes.authorId))
    .where(
      and(eq(debriefNotes.applicationId, app.id), sid ? eq(debriefNotes.stageId, sid) : undefined),
    )
    .orderBy(desc(debriefNotes.createdAt));
  await audit(actor, "scorecard.read", "application", app.id, undefined, {
    debrief: true,
    count: visible.length,
    hidden: rows.length - visible.length,
  });
  const [stage] = sid ? await actor.db.select().from(jobStages).where(eq(jobStages.id, sid)) : [];
  return {
    application_id: app.id,
    stage: stage ? { id: stage.id, name: stage.name } : null,
    blind: gatedIds.size > 0,
    hidden_count: rows.length - visible.length,
    message: gatedIds.size ? "Submit your own scorecard to see the others." : undefined,
    scorecards: visible.map((r) => ({
      id: r.c.id,
      interview_id: r.c.interviewId,
      name: r.name,
      recommendation: r.c.recommendation,
      summary: r.c.summary,
      submitted_at: r.c.submittedAt?.toISOString() ?? null,
      amended_count: r.c.amendedCount,
    })),
    matrix,
    recommendations: {
      tally: Object.fromEntries(
        ["strong_yes", "yes", "no", "strong_no"].map((k) => [
          k,
          recs.filter((r) => r === k).length,
        ]),
      ),
      mean: avg(recs.map((r) => RECOMMENDATION_SCORE[r])),
      disagreement: signs.size > 1,
    },
    // a human writes the decision note; nothing here is generated
    notes: notesRows.map((r) => ({
      id: r.n.id,
      decision: r.n.decision,
      note: r.n.note,
      author: r.name,
      at: r.n.createdAt.toISOString(),
    })),
  };
}

export const DebriefNoteInput = z.object({
  decision: z.enum(["hire", "no_hire", "undecided"]),
  note: z.string().trim().min(5).max(4000),
  stage_id: z.string().uuid().optional(),
  dry_run: z.boolean().default(false),
});
export async function saveDebriefNote(
  actor: Actor,
  applicationId: string,
  raw: z.input<typeof DebriefNoteInput>,
) {
  need(actor, "pipeline.move");
  const input = DebriefNoteInput.parse(raw);
  const [app] = await actor.db
    .select()
    .from(applications)
    .where(
      and(
        eq(applications.id, uuidOr404(applicationId, "application")),
        eq(applications.workspaceId, actor.workspaceId),
        applicationScope(actor, "applications"),
      ),
    );
  if (!app) throw E.notFound("No such application");
  if (input.dry_run)
    return { dry_run: true, would: `save a ${input.decision} note written by you` };
  const [row] = await actor.db
    .insert(debriefNotes)
    .values({
      workspaceId: actor.workspaceId,
      applicationId: app.id,
      stageId: input.stage_id ?? app.stageId,
      decision: input.decision,
      note: input.note,
      authorId: actor.userId,
    })
    .returning();
  await audit(actor, "debrief.note_added", "application", app.id, undefined, {
    decision: input.decision,
  });
  return { ok: true, id: row.id };
}
void interviewParticipants;
