/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Test builder (plan 7.15): a test is sections of fixed questions and random draws from the bank (by tags, difficulty and type), with timers
 * per test and per section, negative marking, an accessibility extra-time default and light-proctoring switches (off by default).
 * `resolvePlan` turns the definition into what ONE candidate gets; it is reproducible from the attempt id.
 */
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { assessments, jobs, questionBank } from "../db/schema";
import { audit, E, need, uuidOr404, type Actor } from "../ats/ctx";
import { jobScope } from "../ats/access";
import { runTask } from "../ai/gateway";
import { activeRubricRow } from "../screening/score";
import { rowToRubric } from "../screening/rubric";
import { seeded, shuffled, type QuestionType } from "@/lib/assessments";
import { candidateContent, createQuestion, loadVersions } from "./questions";
import type { DraftedQuestion } from "./prompts";

const Item = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("fixed"),
    question_id: z.string().uuid(),
    points: z.number().min(0).max(100).default(1),
  }),
  z.object({
    kind: z.literal("draw"),
    count: z.number().int().min(1).max(100),
    tags: z.array(z.string().trim().min(1).max(40)).max(10).default([]),
    difficulty: z
      .array(z.enum(["easy", "medium", "hard"]))
      .max(3)
      .default([]),
    types: z.array(z.string()).max(13).default([]),
    points: z.number().min(0).max(100).default(1),
  }),
]);
const Section = z.object({
  id: z.string().trim().min(1).max(20),
  title: z.string().trim().min(1).max(120),
  time_limit_min: z.number().int().min(1).max(600).nullable().default(null),
  items: z.array(Item).max(100),
});
export type SectionDef = z.infer<typeof Section>;

export const AssessmentInput = z.object({
  name: z.string().trim().min(2).max(160),
  description: z.string().trim().max(2000).optional(),
  job_id: z.string().uuid().nullable().optional(),
  mode: z.enum(["timed", "take_home"]).default("timed"),
  sections: z.array(Section).max(12).default([]),
  time_limit_min: z.number().int().min(1).max(600).nullable().optional(),
  negative_marking: z.number().min(0).max(1).default(0),
  pass_percent: z.number().min(0).max(100).nullable().optional(),
  extra_time_pct: z.number().int().min(0).max(300).default(50),
  shuffle_questions: z.boolean().default(true),
  shuffle_options: z.boolean().default(true),
  integrity_enabled: z.boolean().default(false),
  webcam_enabled: z.boolean().default(false),
  match_weight: z.number().int().min(0).max(10).default(0),
  take_home_days: z.number().int().min(1).max(30).default(5),
  /** cap on test starts per network address per hour for this test (campus drives share one address); empty = server default */
  starts_per_ip_per_hour: z.number().int().min(1).max(5000).nullable().optional(),
});
export type AssessmentInput = z.input<typeof AssessmentInput>;
export const AssessmentPatch = AssessmentInput.partial();

export function view(a: typeof assessments.$inferSelect) {
  return {
    id: a.id,
    job_id: a.jobId,
    name: a.name,
    description: a.description,
    mode: a.mode,
    status: a.status,
    sections: a.sections as SectionDef[],
    time_limit_min: a.timeLimitMin,
    negative_marking: Number(a.negativeMarking),
    pass_percent: a.passPercent == null ? null : Number(a.passPercent),
    extra_time_pct: a.extraTimePct,
    shuffle_questions: a.shuffleQuestions,
    shuffle_options: a.shuffleOptions,
    integrity_enabled: a.integrityEnabled,
    webcam_enabled: a.webcamEnabled,
    match_weight: a.matchWeight,
    auto_advance: a.autoAdvance as {
      enabled?: boolean;
      min_percent?: number;
      to_stage_id?: string;
      enabled_by?: string;
      enabled_at?: string;
    },
    stage_rule: a.stageRule as Record<string, unknown>,
    take_home_days: a.takeHomeDays,
    starts_per_ip_per_hour: a.startsPerIpPerHour,
    version: a.version,
    updated_at: a.updatedAt.toISOString(),
  };
}
export type AssessmentView = ReturnType<typeof view>;

/** A job the actor may use for tests (job scope applies: a Hiring Manager only sees their own jobs). */
export async function loadJobFor(
  actor: Actor,
  jobId: string,
  cap: "assessments.view" | "assessments.manage",
) {
  need(actor, cap);
  const [j] = await actor.db
    .select()
    .from(jobs)
    .where(
      and(
        eq(jobs.id, uuidOr404(jobId, "job")),
        eq(jobs.workspaceId, actor.workspaceId),
        jobScope(actor, "jobs"),
      ),
    );
  if (!j) throw E.notFound("No such job");
  return j;
}

/** Row of a test the actor may see (for a test tied to a job, the job scope applies). */
export async function loadAssessment(
  actor: Actor,
  id: string,
  cap: "assessments.view" | "assessments.manage" = "assessments.view",
) {
  need(actor, cap);
  const [a] = await actor.db
    .select()
    .from(assessments)
    .where(
      and(
        eq(assessments.id, uuidOr404(id, "test")),
        eq(assessments.workspaceId, actor.workspaceId),
      ),
    );
  if (!a) throw E.notFound("No such test");
  if (a.jobId) await loadJobFor(actor, a.jobId, cap);
  else if (
    !actor.roles.some((r) => ["magnet_admin", "recruiter", "coordinator", "viewer"].includes(r))
  )
    throw E.notFound("No such test");
  return a;
}

async function checkDefinition(actor: Actor, sections: SectionDef[]) {
  const ids = sections.flatMap((s) =>
    s.items.filter((i) => i.kind === "fixed").map((i) => (i as any).question_id as string),
  );
  if (ids.length) {
    const rows = await actor.db
      .select({ id: questionBank.id })
      .from(questionBank)
      .where(
        and(
          inArray(questionBank.id, ids),
          eq(questionBank.workspaceId, actor.workspaceId),
          eq(questionBank.status, "active"),
        ),
      );
    const ok = new Set(rows.map((r) => r.id));
    const missing = ids.filter((i) => !ok.has(i));
    if (missing.length)
      throw E.invalid("Some questions are not in the bank or are not approved yet", { missing });
  }
  const seen = new Set<string>();
  for (const s of sections) {
    if (seen.has(s.id)) throw E.invalid(`Section id "${s.id}" is used twice`);
    seen.add(s.id);
  }
}

export async function createAssessment(
  actor: Actor,
  raw: AssessmentInput,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "jobs.manage");
  const i = AssessmentInput.parse(raw);
  if (i.webcam_enabled && !i.integrity_enabled)
    throw E.invalid("Webcam snapshots need the integrity notice to be switched on");
  if (i.job_id) await loadJobFor(actor, i.job_id, "assessments.manage");
  await checkDefinition(actor, i.sections);
  if (opts.dryRun)
    return {
      dry_run: true,
      valid: true,
      would_create: { name: i.name, sections: i.sections.length },
    };
  const [row] = await actor.db
    .insert(assessments)
    .values({
      workspaceId: actor.workspaceId,
      jobId: i.job_id ?? null,
      name: i.name,
      description: i.description ?? null,
      mode: i.mode,
      sections: i.sections,
      timeLimitMin: i.time_limit_min ?? null,
      negativeMarking: String(i.negative_marking),
      passPercent: i.pass_percent == null ? null : String(i.pass_percent),
      extraTimePct: i.extra_time_pct,
      shuffleQuestions: i.shuffle_questions,
      shuffleOptions: i.shuffle_options,
      integrityEnabled: i.integrity_enabled,
      webcamEnabled: i.webcam_enabled,
      matchWeight: i.match_weight,
      takeHomeDays: i.take_home_days,
      startsPerIpPerHour: i.starts_per_ip_per_hour ?? null,
      createdBy: actor.userId,
    })
    .returning();
  await audit(actor, "assessment.created", "assessment", row.id, undefined, {
    name: row.name,
    job_id: row.jobId,
  });
  return view(row);
}

export async function updateAssessment(
  actor: Actor,
  id: string,
  raw: z.input<typeof AssessmentPatch>,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "jobs.manage");
  const a = await loadAssessment(actor, id, "assessments.manage");
  const p = AssessmentPatch.parse(raw);
  if (p.sections) await checkDefinition(actor, p.sections);
  const integrity = p.integrity_enabled ?? a.integrityEnabled;
  if ((p.webcam_enabled ?? a.webcamEnabled) && !integrity)
    throw E.invalid("Webcam snapshots need the integrity notice to be switched on");
  if (p.job_id) await loadJobFor(actor, p.job_id, "assessments.manage");
  if (opts.dryRun) return { dry_run: true, valid: true, fields: Object.keys(p) };
  const set: Record<string, unknown> = { version: a.version + 1 };
  if (p.name !== undefined) set.name = p.name;
  if (p.description !== undefined) set.description = p.description;
  if (p.job_id !== undefined) set.jobId = p.job_id;
  if (p.mode !== undefined) set.mode = p.mode;
  if (p.sections !== undefined) set.sections = p.sections;
  if (p.time_limit_min !== undefined) set.timeLimitMin = p.time_limit_min;
  if (p.negative_marking !== undefined) set.negativeMarking = String(p.negative_marking);
  if (p.pass_percent !== undefined)
    set.passPercent = p.pass_percent == null ? null : String(p.pass_percent);
  if (p.extra_time_pct !== undefined) set.extraTimePct = p.extra_time_pct;
  if (p.shuffle_questions !== undefined) set.shuffleQuestions = p.shuffle_questions;
  if (p.shuffle_options !== undefined) set.shuffleOptions = p.shuffle_options;
  if (p.integrity_enabled !== undefined) set.integrityEnabled = p.integrity_enabled;
  if (p.webcam_enabled !== undefined) set.webcamEnabled = p.webcam_enabled;
  if (p.match_weight !== undefined) set.matchWeight = p.match_weight;
  if (p.take_home_days !== undefined) set.takeHomeDays = p.take_home_days;
  if (p.starts_per_ip_per_hour !== undefined) set.startsPerIpPerHour = p.starts_per_ip_per_hour;
  if (!p.integrity_enabled && p.integrity_enabled !== undefined) set.webcamEnabled = false;
  const [row] = await actor.db
    .update(assessments)
    .set(set)
    .where(eq(assessments.id, a.id))
    .returning();
  await audit(
    actor,
    "assessment.updated",
    "assessment",
    a.id,
    { version: a.version },
    { fields: Object.keys(p) },
  );
  return view(row);
}

export async function setAssessmentStatus(
  actor: Actor,
  id: string,
  status: "published" | "draft" | "archived",
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "jobs.manage");
  const a = await loadAssessment(actor, id, "assessments.manage");
  if (status === "published") {
    const problems = await poolProblems(actor, a);
    if (problems.length)
      throw E.invalid(`This test cannot be published yet: ${problems[0]}`, { problems });
  }
  if (opts.dryRun) return { dry_run: true, would: `set status to ${status}` };
  const [row] = await actor.db
    .update(assessments)
    .set({ status })
    .where(eq(assessments.id, a.id))
    .returning();
  await audit(actor, `assessment.${status}`, "assessment", a.id, { status: a.status }, { status });
  return view(row);
}

async function poolProblems(actor: Actor, a: typeof assessments.$inferSelect): Promise<string[]> {
  const sections = a.sections as SectionDef[];
  const out: string[] = [];
  if (!sections.some((s) => s.items.length)) out.push("add at least one question");
  const used = new Set<string>();
  for (const s of sections)
    for (const it of s.items) if (it.kind === "fixed") used.add(it.question_id);
  for (const s of sections)
    for (const it of s.items) {
      if (it.kind !== "draw") continue;
      const pool = await drawPool(actor.db, a.workspaceId, it, used);
      if (pool.length < it.count)
        out.push(
          `section "${s.title}" draws ${it.count} but only ${pool.length} matching questions are in the bank`,
        );
    }
  return out;
}

type DrawItem = Extract<z.infer<typeof Item>, { kind: "draw" }>;
async function drawPool(db: Actor["db"], workspaceId: string, it: DrawItem, exclude: Set<string>) {
  const conds = [eq(questionBank.workspaceId, workspaceId), eq(questionBank.status, "active")];
  if (it.types.length) conds.push(inArray(questionBank.type, it.types));
  if (it.difficulty.length) conds.push(inArray(questionBank.difficulty, it.difficulty));
  if (it.tags.length)
    conds.push(
      sql`${questionBank.tags} ?| array[${sql.join(
        it.tags.map((t) => sql`${t.toLowerCase()}`),
        sql`, `,
      )}]::text[]`,
    );
  const rows = await db
    .select({ id: questionBank.id, version: questionBank.version })
    .from(questionBank)
    .where(and(...conds))
    .orderBy(questionBank.id);
  return rows.filter((r) => !exclude.has(r.id));
}

export interface PlanItem {
  questionId: string;
  version: number;
  points: number;
  optionOrder: string[] | null;
}
export interface PlanSection {
  sectionId: string;
  title: string;
  timeLimitMin: number | null;
  items: PlanItem[];
}

/** What one candidate gets: fixed questions, random draws (seeded), shuffled order and option order. Reproducible from the seed. */
export async function resolvePlan(
  db: Actor["db"],
  a: typeof assessments.$inferSelect,
  seed: string,
): Promise<PlanSection[]> {
  const rnd = seeded(`${a.id}:${seed}`);
  const sections = a.sections as SectionDef[];
  const fixed = new Set<string>();
  for (const s of sections)
    for (const it of s.items) if (it.kind === "fixed") fixed.add(it.question_id);
  const chosen = new Set<string>();
  const plan: PlanSection[] = [];
  const need: { questionId: string; points: number; sec: number }[] = [];
  const perSection: { questionId: string; points: number }[][] = [];
  for (let si = 0; si < sections.length; si++) {
    const list: { questionId: string; points: number }[] = [];
    for (const it of sections[si].items) {
      if (it.kind === "fixed") {
        list.push({ questionId: it.question_id, points: it.points });
        chosen.add(it.question_id);
      } else {
        const pool = (await drawPool(db, a.workspaceId, it, new Set([...fixed, ...chosen]))).map(
          (r) => r.id,
        );
        for (const id of shuffled(pool, rnd).slice(0, it.count)) {
          list.push({ questionId: id, points: it.points });
          chosen.add(id);
        }
      }
    }
    perSection.push(list);
  }
  void need;
  const ids = perSection.flat().map((x) => x.questionId);
  const versions = ids.length
    ? await db
        .select({
          id: questionBank.id,
          version: questionBank.version,
          type: questionBank.type,
          content: questionBank.content,
        })
        .from(questionBank)
        .where(inArray(questionBank.id, ids))
    : [];
  const meta = new Map(versions.map((v) => [v.id, v]));
  for (let si = 0; si < sections.length; si++) {
    const list = a.shuffleQuestions ? shuffled(perSection[si], rnd) : perSection[si];
    plan.push({
      sectionId: sections[si].id,
      title: sections[si].title,
      timeLimitMin: sections[si].time_limit_min,
      items: list
        .filter((x) => meta.has(x.questionId))
        .map((x) => {
          const m = meta.get(x.questionId)!;
          const opts = ((m.content as any).options as { id: string }[] | undefined)?.map(
            (o) => o.id,
          );
          return {
            questionId: x.questionId,
            version: m.version,
            points: x.points,
            optionOrder: opts ? (a.shuffleOptions ? shuffled(opts, rnd) : opts) : null,
          };
        }),
    });
  }
  return plan;
}

/** Candidate-safe view of a plan (no keys). `preview` and the live test page both use it. */
export async function renderPlan(db: Actor["db"], plan: PlanSection[]) {
  const vers = await loadVersions(
    db,
    plan.flatMap((s) => s.items.map((i) => ({ questionId: i.questionId, version: i.version }))),
  );
  return plan.map((s) => ({
    section_id: s.sectionId,
    title: s.title,
    time_limit_min: s.timeLimitMin,
    questions: s.items.map((i) => {
      const v = vers.get(`${i.questionId}:${i.version}`)!;
      return {
        id: i.questionId,
        type: v.type as QuestionType,
        title: v.title,
        points: i.points,
        content: candidateContent(
          v.type as QuestionType,
          v.content as any,
          i.optionOrder ?? undefined,
        ),
      };
    }),
  }));
}

export async function previewAssessment(actor: Actor, id: string) {
  const a = await loadAssessment(actor, id, "assessments.manage");
  const plan = await resolvePlan(actor.db, a, `preview:${actor.userId}`);
  return {
    assessment: {
      id: a.id,
      name: a.name,
      mode: a.mode,
      time_limit_min: a.timeLimitMin,
      integrity_enabled: a.integrityEnabled,
      webcam_enabled: a.webcamEnabled,
    },
    sections: await renderPlan(actor.db, plan),
    note: "Preview only: nothing is saved and no candidate sees this.",
  };
}

export async function listAssessments(actor: Actor, f: { job_id?: string; status?: string } = {}) {
  need(actor, "assessments.view");
  const conds = [eq(assessments.workspaceId, actor.workspaceId)];
  if (f.job_id) {
    await loadJobFor(actor, f.job_id, "assessments.view");
    conds.push(eq(assessments.jobId, f.job_id));
  }
  if (f.status) conds.push(eq(assessments.status, f.status));
  const scope = jobScope(actor, "jobs");
  const rows = await actor.db
    .select({ a: assessments })
    .from(assessments)
    .leftJoin(jobs, eq(jobs.id, assessments.jobId))
    .where(and(...conds, scope ? sql`(${assessments.jobId} is null or ${scope})` : undefined))
    .orderBy(desc(assessments.updatedAt))
    .limit(200);
  const counts = await actor.db.execute<{
    assessment_id: string;
    invited: number;
    completed: number;
  }>(
    sql`select assessment_id, count(*)::int invited, count(*) filter (where status = 'completed')::int completed from assessment_invites where workspace_id = ${actor.workspaceId} group by assessment_id`,
  );
  const cm = new Map([...counts].map((c) => [c.assessment_id, c]));
  return rows.map(({ a }) => ({
    ...view(a),
    invited: cm.get(a.id)?.invited ?? 0,
    completed: cm.get(a.id)?.completed ?? 0,
  }));
}

export async function getAssessment(actor: Actor, id: string) {
  const a = await loadAssessment(actor, id);
  const base = view(a);
  const total = base.sections.reduce(
    (n, s) => n + s.items.reduce((m, i) => m + (i.kind === "fixed" ? 1 : i.count), 0),
    0,
  );
  const maxPoints = base.sections.reduce(
    (n, s) =>
      n + s.items.reduce((m, i) => m + (i.kind === "fixed" ? i.points : i.points * i.count), 0),
    0,
  );
  return {
    ...base,
    question_count: total,
    max_points: maxPoints,
    problems: await poolProblems(actor, a),
  };
}

/**
 * The owner's per-test switch for "move forward on score" (off by default). Only a Magnet Admin can switch it on, only from the web
 * app, and it only moves people forward to the stage chosen here; nobody is ever rejected by a score.
 */
export async function setAutoAdvance(
  actor: Actor,
  id: string,
  cfg: { enabled: boolean; min_percent?: number; to_stage_id?: string },
  opts: { viaSession: boolean; dryRun?: boolean },
) {
  const a = await loadAssessment(actor, id, "assessments.manage");
  if (cfg.enabled) {
    if (!actor.roles.includes("magnet_admin"))
      throw E.forbidden("Only a Magnet Admin can switch on moving people forward by score");
    if (!opts.viaSession)
      throw E.forbidden("Switch this on in the Magnet web app, not with an API key");
    if (!a.jobId) throw E.invalid("Connect the test to a job first");
    if (cfg.min_percent == null || !cfg.to_stage_id)
      throw E.invalid("Choose the pass percent and the stage to move to");
    const stages = await actor.db.execute<{ id: string }>(
      sql`select id from job_stages where job_id = ${a.jobId} and id = ${cfg.to_stage_id}`,
    );
    if (![...stages].length) throw E.invalid("That stage is not part of the job");
  }
  if (opts.dryRun) return { dry_run: true, would: cfg.enabled ? "switch on" : "switch off" };
  const value = cfg.enabled
    ? {
        enabled: true,
        min_percent: cfg.min_percent,
        to_stage_id: cfg.to_stage_id,
        enabled_by: actor.email,
        enabled_at: new Date().toISOString(),
      }
    : { enabled: false };
  const [row] = await actor.db
    .update(assessments)
    .set({ autoAdvance: value })
    .where(eq(assessments.id, a.id))
    .returning();
  await audit(
    actor,
    cfg.enabled ? "assessment.auto_advance_on" : "assessment.auto_advance_off",
    "assessment",
    a.id,
    a.autoAdvance,
    value,
  );
  return view(row);
}

/** AI question drafts from the job's approved rubric. They are saved as drafts; a person approves each one in the web app. */
export async function draftQuestionsFromJob(
  actor: Actor,
  jobId: string,
  input: { count: number; types: string[]; difficulty: string },
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "jobs.manage");
  const job = await loadJobFor(actor, jobId, "assessments.manage");
  const row = await activeRubricRow(actor.db, job.id);
  if (!row)
    throw E.conflict(
      "This job has no approved rubric yet. Approve a rubric in the Screening tab first.",
    );
  const rubric = rowToRubric(row);
  const criteria = rubric.criteria.map((c) => ({
    label: c.label,
    description: c.description ?? "",
    keywords: c.keywords ?? [],
  }));
  if (opts.dryRun)
    return {
      dry_run: true,
      would: `draft ${input.count} question(s) for "${job.title}" from ${criteria.length} rubric criteria`,
      criteria: criteria.map((c) => c.label),
    };
  const { output, meta } = await runTask(
    { db: actor.db, workspaceId: actor.workspaceId, userId: actor.userId ?? undefined },
    "question_draft",
    {
      jobTitle: job.title,
      criteria,
      types: input.types,
      count: input.count,
      difficulty: input.difficulty,
    },
  );
  const created: unknown[] = [];
  const rejected: string[] = [];
  for (const d of output.questions as DraftedQuestion[]) {
    try {
      created.push(await createQuestion(actor, draftToInput(d, job.id), { draft: true }));
    } catch (e) {
      rejected.push(e instanceof Error ? e.message : "invalid draft");
    }
  }
  await audit(actor, "assessment.questions_drafted", "job", job.id, undefined, {
    drafted: created.length,
    rejected: rejected.length,
    model: meta.model,
    mock: meta.mock,
  });
  return {
    drafted: created.length,
    rejected,
    questions: created,
    model: {
      provider: meta.providerLabel,
      model: meta.model,
      prompt_version: meta.promptVersion,
      mock: meta.mock,
    },
  };
}

function draftToInput(d: DraftedQuestion, jobId: string) {
  const choice = d.type === "mcq_single" || d.type === "mcq_multiple";
  const options = d.options.map((o, n) => ({ id: String.fromCharCode(97 + n), text: o.text }));
  const correct = d.options.flatMap((o, n) => (o.correct ? [String.fromCharCode(97 + n)] : []));
  const type = choice && d.type === "mcq_single" && correct.length > 1 ? "mcq_multiple" : d.type;
  return {
    type,
    title: d.title.slice(0, 200),
    tags: d.tags.slice(0, 6),
    difficulty: d.difficulty,
    job_id: jobId,
    content: choice ? { prompt: d.prompt, options } : { prompt: d.prompt },
    answer_key: choice
      ? { correct, explanation: d.explanation }
      : d.rubric.length
        ? {
            rubric: d.rubric.map((r) => ({
              label: r.label,
              points: r.points,
              description: r.description,
            })),
          }
        : { rubric: [{ label: "Answers the question", points: 10, description: "" }] },
  } as const;
}
