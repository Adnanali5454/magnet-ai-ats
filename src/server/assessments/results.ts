/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Recruiter side reads: results board per test, attempt review (answers, code runs, whiteboard, AI evidence, flags), compare, results on a
 * candidate, uploaded files and snapshots. Data scope: applicationScope (Hiring Manager: own jobs, Interviewer: assigned applications only,
 * Agency: nothing). Blind mode hides names here too. Reading a snapshot or a file is audited.
 */
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import {
  assessmentAttempts,
  assessmentInvites,
  assessmentResults,
  assessments,
  attemptAnswers,
  attemptFiles,
  codeRuns,
  integrityEvents,
  integritySnapshots,
  questionVersions,
} from "../db/schema";
import { applicationScope } from "../ats/access";
import { audit, E, need, uuidOr404, type Actor } from "../ats/ctx";
import { can } from "@/lib/roles";
import { decField } from "../ats/pii";
import { aliasOf, blindedApplications } from "../screening/blind";
import type { PlanSection } from "./builder";
import { loadAssessment } from "./builder";
import { effectiveScore } from "./grading";

async function visibleApps(actor: Actor, ids: string[]) {
  if (!ids.length) return new Set<string>();
  const scope = applicationScope(actor, "ap");
  const rows = await actor.db.execute<{ id: string }>(
    sql`select ap.id from applications ap where ap.workspace_id = ${actor.workspaceId} and ap.id in (${sql.join(
      ids.map((i) => sql`${i}`),
      sql`, `,
    )}) ${scope ? sql`and ${scope}` : sql``}`,
  );
  return new Set([...rows].map((r) => r.id));
}

export async function resultsBoard(actor: Actor, assessmentId: string) {
  const a = await loadAssessment(actor, assessmentId);
  const scope = applicationScope(actor, "ap");
  const rows = await actor.db.execute<Record<string, any>>(sql`
    select i.id as invite_id, i.application_id, i.status as invite_status, i.expires_at, i.channel, c.full_name, js.name as stage_name,
      t.id as attempt_id, t.status as attempt_status, t.started_at, t.submitted_at, t.submit_reason,
      r.percent, r.score, r.max_score, r.passed, r.needs_review, r.flag_severity, r.flags, r.section_scores
    from assessment_invites i
    join applications ap on ap.id = i.application_id
    join candidates c on c.id = i.candidate_id
    left join job_stages js on js.id = ap.stage_id
    left join assessment_attempts t on t.invite_id = i.id
    left join assessment_results r on r.attempt_id = t.id
    where i.assessment_id = ${a.id} and i.status <> 'revoked' ${scope ? sql`and ${scope}` : sql``}
    order by r.percent desc nulls last, i.created_at desc limit 1000`);
  const list = [...rows];
  const blind = await blindedApplications(
    actor.db,
    actor,
    list.map((r) => r.application_id),
  );
  const now = Date.now();
  const data = list.map((r) => {
    const b = blind.has(r.application_id);
    const expired =
      ["sent", "started"].includes(r.invite_status) && new Date(r.expires_at).getTime() < now;
    return {
      invite_id: r.invite_id,
      application_id: r.application_id,
      attempt_id: r.attempt_id,
      candidate: b ? aliasOf(r.application_id) : r.full_name,
      blinded: b,
      stage: r.stage_name,
      status: r.attempt_id
        ? r.attempt_status === "in_progress"
          ? "in_progress"
          : "submitted"
        : expired
          ? "expired"
          : "invited",
      percent: r.percent == null ? null : Number(r.percent),
      score: r.score == null ? null : Number(r.score),
      max_score: r.max_score == null ? null : Number(r.max_score),
      passed: r.passed,
      needs_review: r.needs_review ?? 0,
      flag_severity: r.flag_severity ?? "none",
      flags: (r.flags ?? []) as { key: string; label: string; severity: string }[],
      sections: r.section_scores ?? [],
      submitted_at: r.submitted_at ? new Date(r.submitted_at).toISOString() : null,
      minutes:
        r.submitted_at && r.started_at
          ? Math.round(
              (new Date(r.submitted_at).getTime() - new Date(r.started_at).getTime()) / 60000,
            )
          : null,
    };
  });
  const done = data.filter((d) => d.percent != null);
  const pcts = done.map((d) => d.percent as number).sort((x, y) => x - y);
  return {
    assessment: {
      id: a.id,
      name: a.name,
      pass_percent: a.passPercent == null ? null : Number(a.passPercent),
      job_id: a.jobId,
    },
    summary: {
      invited: data.length,
      started: data.filter((d) => d.status === "in_progress" || d.attempt_id).length,
      submitted: done.length,
      average_percent: done.length
        ? Math.round((pcts.reduce((x, y) => x + y, 0) / pcts.length) * 10) / 10
        : null,
      median_percent: pcts.length ? pcts[Math.floor(pcts.length / 2)] : null,
      needing_review: data.filter((d) => d.needs_review > 0).length,
      flagged: data.filter((d) => d.flag_severity === "warn").length,
    },
    data,
  };
}

function answerView(
  v: typeof questionVersions.$inferSelect,
  a: typeof attemptAnswers.$inferSelect,
  runs: (typeof codeRuns.$inferSelect)[],
  showKeys: boolean,
  hideMedia: boolean,
) {
  const ans = (a.answer ?? {}) as any;
  const content = v.content as any;
  const key = v.answerKey as any;
  const common = {
    answer_id: a.id,
    question_id: a.questionId,
    type: v.type,
    title: v.title,
    prompt: content.prompt ?? content.passage ?? null,
    max_points: Number(a.maxPoints),
    auto_score: a.autoScore == null ? null : Number(a.autoScore),
    graded_by: a.gradedBy,
    human_score: a.humanScore == null ? null : Number(a.humanScore),
    human_note: a.humanNote,
    human_at: a.humanAt?.toISOString() ?? null,
    score: effectiveScore(a),
    ai: showKeys && (a.aiGrade as any)?.criteria ? (a.aiGrade as any) : null,
    time_spent_s: Math.round(a.timeSpentMs / 1000),
    answered: !!a.answeredAt,
  };
  if (v.type === "mcq_single" || v.type === "mcq_multiple") {
    const opts = content.options as { id: string; text: string }[];
    return {
      ...common,
      options: opts.map((o) => ({
        ...o,
        ...(showKeys ? { correct: (key.correct ?? []).includes(o.id) } : {}),
        picked: (ans.selected ?? []).includes(o.id),
      })),
    };
  }
  if (v.type === "situational") {
    const opts = content.options as { id: string; text: string }[];
    return {
      ...common,
      scenario: content.scenario,
      options: opts.map((o) => ({
        ...o,
        ...(showKeys ? { share: key.scores?.[o.id] ?? 0 } : {}),
        picked: (ans.selected ?? []).includes(o.id),
      })),
    };
  }
  if (v.type === "typing")
    return {
      ...common,
      typed: ans.typed ?? "",
      passage: content.passage,
      metrics: (a.aiGrade as any)?.typing ?? null,
    };
  if (v.type === "coding")
    return {
      ...common,
      language: ans.language,
      source: ans.source ?? "",
      runs: runs.map((r) => ({
        at: r.createdAt.toISOString(),
        mode: r.mode,
        passed: r.passed,
        total: r.total,
        status: r.status,
        duration_ms: r.durationMs,
      })),
    };
  if (v.type === "whiteboard")
    return {
      ...common,
      png: hideMedia ? null : (ans.png ?? null),
      scene_elements: Array.isArray(ans.scene?.shapes)
        ? ans.scene.shapes.length
        : Array.isArray(ans.scene?.elements)
          ? ans.scene.elements.length
          : 0,
    };
  if (["file_upload", "video_answer", "audio_answer", "take_home"].includes(v.type))
    return {
      ...common,
      text: ans.text ?? "",
      url: ans.url ?? null,
      files: hideMedia ? [] : (ans.files ?? []),
      media_hidden: hideMedia || undefined,
      note: ans.note ?? "",
    };
  if (v.type === "figma_link") return { ...common, url: ans.url ?? "", note: ans.note ?? "" };
  return {
    ...common,
    text: ans.text ?? "",
    ...(showKeys ? { rubric: key.rubric ?? [], accepted: key.accepted ?? undefined } : {}),
  };
}

async function loadAttemptFor(actor: Actor, attemptId: string) {
  need(actor, "assessments.view");
  const [at] = await actor.db
    .select()
    .from(assessmentAttempts)
    .where(
      and(
        eq(assessmentAttempts.id, uuidOr404(attemptId, "attempt")),
        eq(assessmentAttempts.workspaceId, actor.workspaceId),
      ),
    );
  if (!at) throw E.notFound("No such attempt");
  if (!(await visibleApps(actor, [at.applicationId])).has(at.applicationId))
    throw E.notFound("No such attempt");
  return at;
}

/** Photos, uploaded files and video answers can identify a person: a blinded reviewer must unblind (audited) first. */
async function denyWhenBlinded(actor: Actor, applicationId: string) {
  if ((await blindedApplications(actor.db, actor, [applicationId])).has(applicationId))
    throw E.forbidden(
      "This application is blinded. Unblind it (with a reason) to open photos and files.",
    );
}

export async function attemptReview(actor: Actor, attemptId: string) {
  const at = await loadAttemptFor(actor, attemptId);
  const [as] = await actor.db.select().from(assessments).where(eq(assessments.id, at.assessmentId));
  const answers = await actor.db
    .select()
    .from(attemptAnswers)
    .where(eq(attemptAnswers.attemptId, at.id));
  const vers = await actor.db
    .select()
    .from(questionVersions)
    .where(
      inArray(
        questionVersions.questionId,
        answers.map((x) => x.questionId),
      ),
    );
  const vm = new Map(vers.map((v) => [`${v.questionId}:${v.version}`, v]));
  const runs = await actor.db
    .select()
    .from(codeRuns)
    .where(eq(codeRuns.attemptId, at.id))
    .orderBy(desc(codeRuns.createdAt));
  const [res] = await actor.db
    .select()
    .from(assessmentResults)
    .where(eq(assessmentResults.attemptId, at.id));
  const plan = at.plan as PlanSection[];
  const byQ = new Map(answers.map((a) => [a.questionId, a]));
  const events = await actor.db
    .select()
    .from(integrityEvents)
    .where(eq(integrityEvents.attemptId, at.id))
    .orderBy(integrityEvents.occurredAt);
  const snaps = await actor.db
    .select({
      id: integritySnapshots.id,
      taken_at: integritySnapshots.takenAt,
      face_present: integritySnapshots.facePresent,
      faces: integritySnapshots.faces,
      has_image: sql<boolean>`${integritySnapshots.imageEnc} is not null`,
    })
    .from(integritySnapshots)
    .where(eq(integritySnapshots.attemptId, at.id))
    .orderBy(integritySnapshots.takenAt);
  const blind = (await blindedApplications(actor.db, actor, [at.applicationId])).has(
    at.applicationId,
  );
  const [cand] = await actor.db.execute<{ full_name: string; candidate_id: string }>(
    sql`select c.full_name, ap.candidate_id from applications ap join candidates c on c.id = ap.candidate_id where ap.id = ${at.applicationId}`,
  );
  const showKeys = can(actor.roles, "assessments.grade");
  const counts: Record<string, number> = {};
  for (const e of events) counts[e.type] = (counts[e.type] ?? 0) + 1;
  return {
    attempt: {
      id: at.id,
      status: at.status,
      started_at: at.startedAt.toISOString(),
      submitted_at: at.submittedAt?.toISOString() ?? null,
      submit_reason: at.submitReason,
      consent: at.consent,
    },
    assessment: {
      id: as.id,
      name: as.name,
      pass_percent: as.passPercent == null ? null : Number(as.passPercent),
      negative_marking: Number(as.negativeMarking),
    },
    candidate: {
      name: blind ? aliasOf(at.applicationId) : (cand?.full_name ?? ""),
      application_id: at.applicationId,
      blinded: blind,
    },
    result: res
      ? {
          percent: Number(res.percent),
          score: Number(res.score),
          max_score: Number(res.maxScore),
          passed: res.passed,
          needs_review: res.needsReview,
          sections: res.sectionScores,
          flags: res.flags,
          flag_severity: res.flagSeverity,
        }
      : null,
    sections: plan.map((s) => ({
      section_id: s.sectionId,
      title: s.title,
      answers: s.items.flatMap((i) => {
        const a = byQ.get(i.questionId);
        const v = a ? vm.get(`${a.questionId}:${a.questionVersion}`) : undefined;
        return a && v
          ? [
              answerView(
                v,
                a,
                runs.filter((r) => r.questionId === a.questionId),
                showKeys,
                blind,
              ),
            ]
          : [];
      }),
    })),
    integrity: {
      monitored: as.integrityEnabled && !!(at.consent as any)?.integrity,
      webcam: !!(at.consent as any)?.webcam,
      event_counts: counts,
      timeline: events.slice(0, 300).map((e) => ({
        type: e.type,
        at: e.occurredAt.toISOString(),
        question_id: e.questionId,
        length: (e.data as any)?.length ?? null,
      })),
      snapshots: blind ? snaps.map((x) => ({ ...x, has_image: false })) : snaps,
      note: "These are signals for a person to read. They are not proof and nobody is rejected because of them.",
    },
  };
}

/** One snapshot image, decrypted. Audited. Deleted for good after 30 days. */
export async function snapshotImage(actor: Actor, snapshotId: string) {
  need(actor, "assessments.grade");
  const [s] = await actor.db
    .select()
    .from(integritySnapshots)
    .where(eq(integritySnapshots.id, uuidOr404(snapshotId, "snapshot")));
  if (!s) throw E.notFound("No such snapshot");
  const at = await loadAttemptFor(actor, s.attemptId);
  await denyWhenBlinded(actor, at.applicationId);
  if (!s.imageEnc) throw E.notFound("This snapshot has no picture");
  await audit(actor, "assessment.snapshot_viewed", "integrity_snapshot", s.id, undefined, {
    attempt_id: s.attemptId,
  });
  return decField(s.imageEnc, `assessment_snapshot:${s.attemptId}`) as string;
}

export async function fileForDownload(actor: Actor, fileId: string) {
  need(actor, "assessments.view");
  const [f] = await actor.db
    .select()
    .from(attemptFiles)
    .where(eq(attemptFiles.id, uuidOr404(fileId, "file")));
  if (!f) throw E.notFound("No such file");
  const at = await loadAttemptFor(actor, f.attemptId);
  await denyWhenBlinded(actor, at.applicationId);
  await audit(actor, "assessment.file_viewed", "attempt_file", f.id, undefined, {
    attempt_id: f.attemptId,
  });
  return f;
}

export async function compareAttempts(actor: Actor, attemptIds: string[]) {
  if (attemptIds.length < 2 || attemptIds.length > 4)
    throw E.invalid("Pick 2 to 4 attempts to compare");
  const out = [];
  for (const id of attemptIds) out.push(await attemptReview(actor, id));
  const same = new Set(out.map((o) => o.assessment.id));
  if (same.size > 1) throw E.invalid("Compare attempts of the same test");
  const qs = new Map<string, { question_id: string; title: string; type: string; max: number }>();
  for (const o of out)
    for (const s of o.sections)
      for (const a of s.answers)
        qs.set(a.question_id, {
          question_id: a.question_id,
          title: a.title,
          type: a.type,
          max: a.max_points,
        });
  return {
    assessment: out[0].assessment,
    candidates: out.map((o) => ({
      attempt_id: o.attempt.id,
      name: o.candidate.name,
      percent: o.result?.percent ?? null,
      needs_review: o.result?.needs_review ?? 0,
      flags: (o.result?.flags as any[] | undefined)?.map((f) => f.label) ?? [],
      sections: o.result?.sections ?? [],
      scores: Object.fromEntries(
        o.sections.flatMap((s) => s.answers.map((a) => [a.question_id, a.score])),
      ),
    })),
    questions: [...qs.values()],
  };
}

/** Results of one application (Candidate 360 and the pipeline). */
export async function applicationAssessments(actor: Actor, applicationId: string) {
  need(actor, "assessments.view");
  if (!(await visibleApps(actor, [uuidOr404(applicationId, "application")])).has(applicationId))
    throw E.notFound("No such application");
  const rows = await actor.db.execute<Record<string, any>>(sql`
    select a.id as assessment_id, a.name, i.status as invite_status, i.expires_at, t.id as attempt_id, r.percent, r.passed, r.needs_review, r.flag_severity, t.submitted_at
    from assessment_invites i join assessments a on a.id = i.assessment_id
    left join assessment_attempts t on t.invite_id = i.id left join assessment_results r on r.attempt_id = t.id
    where i.application_id = ${applicationId} and i.status <> 'revoked' order by i.created_at desc`);
  return [...rows].map((r) => ({
    assessment_id: r.assessment_id,
    name: r.name,
    status: r.attempt_id
      ? r.submitted_at
        ? "submitted"
        : "in_progress"
      : new Date(r.expires_at) < new Date()
        ? "expired"
        : "invited",
    attempt_id: r.attempt_id,
    percent: r.percent == null ? null : Number(r.percent),
    passed: r.passed,
    needs_review: r.needs_review ?? 0,
    flag_severity: r.flag_severity ?? "none",
    submitted_at: r.submitted_at ? new Date(r.submitted_at).toISOString() : null,
  }));
}
export { assessmentInvites };
