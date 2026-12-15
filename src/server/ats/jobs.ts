/** Jobs: record, hiring team, stages from pipeline templates, scorecards, SLA, templates, clone, archive, reopen, AI job description. */
import { and, asc, desc, eq, ilike, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import {
  applications,
  jobCriteria,
  jobScorecards,
  jobStages,
  jobTeam,
  jobs,
  requisitions,
  users,
} from "../db/schema";
import { runTask } from "../ai/gateway";
import {
  EMPLOYMENT_TYPES,
  JOB_STATUSES,
  LOCATION_TYPES,
  PIPELINE_TEMPLATES,
  PIPELINE_TEMPLATE_KEYS,
  TEAM_ROLES,
  type PipelineTemplateKey,
} from "@/lib/ats";
import { canComp, isInternal, jobScope } from "./access";
import { PROTECTED_RX } from "../screening/rubric";
import {
  E,
  audit,
  isUniqueViolation,
  patchOf,
  fire,
  formatCode,
  has,
  inTx,
  need,
  uuidOr404,
  type Actor,
} from "./ctx";

export const ScreeningQuestion = z.object({
  id: z.string().max(40).optional(),
  question: z.string().min(2).max(300),
  type: z.enum(["text", "yes_no", "choice"]).default("text"),
  options: z.array(z.string().max(100)).max(12).optional(),
  required: z.boolean().default(false),
  /** a knock-out rule: the answer that passes (Phase 2 applies it; it only flags, never rejects) */
  knockoutExpected: z.string().max(100).optional(),
});

export const JobInput = z.object({
  title: z.string().min(2).max(160),
  team: z.string().max(120).optional(),
  designation: z.string().max(120).optional(),
  locationType: z.enum(LOCATION_TYPES).default("onsite"),
  locations: z.array(z.string().max(80)).max(20).default([]),
  employmentType: z.enum(EMPLOYMENT_TYPES).default("full_time"),
  expMinYears: z.number().min(0).max(50).optional(),
  expMaxYears: z.number().min(0).max(50).optional(),
  salaryMin: z.number().min(0).optional(),
  salaryMax: z.number().min(0).optional(),
  salaryCurrency: z.string().length(3).default("INR"),
  salaryVisible: z.boolean().default(false),
  skillsMust: z.array(z.string().max(60)).max(30).default([]),
  skillsNice: z.array(z.string().max(60)).max(30).default([]),
  screeningQuestions: z.array(ScreeningQuestion).max(20).default([]),
  description: z.string().max(20000).default(""),
  pipelineTemplate: z.enum(PIPELINE_TEMPLATE_KEYS).default("tech"),
  headcount: z.number().int().min(1).max(500).default(1),
  recruiterId: z.string().uuid().nullable().optional(),
  hiringManagerId: z.string().uuid().nullable().optional(),
  panelIds: z.array(z.string().uuid()).max(20).optional(),
  targetDate: z.string().date().nullable().optional(),
  requisitionId: z.string().uuid().nullable().optional(),
});
export type JobInput = z.input<typeof JobInput>;
export const JobPatch = patchOf(
  JobInput.omit({ pipelineTemplate: true, requisitionId: true, panelIds: true }),
);

export const StageInput = z.object({
  id: z.string().uuid().optional(),
  name: z.string().min(1).max(60),
  kind: z.enum(["applied", "active", "offer", "hired"]).default("active"),
  slaHours: z
    .number()
    .int()
    .min(1)
    .max(24 * 60)
    .nullable()
    .optional(),
  requiresScorecard: z.boolean().default(false),
});
export const CriterionInput = z.object({
  key: z.string().min(1).max(40),
  label: z.string().min(1).max(120),
  description: z.string().max(500).optional(),
  weight: z.number().min(0).max(10).default(1),
});

type Row = typeof jobs.$inferSelect;
const num = (v: string | null) => (v == null ? null : Number(v));

function view<X extends Record<string, unknown>>(actor: Actor, j: Row, extra: X = {} as X) {
  const showSalary = canComp(actor) || j.salaryVisible;
  return {
    id: j.id,
    code: j.code,
    title: j.title,
    team: j.team,
    designation: j.designation,
    location_type: j.locationType,
    locations: j.locations as string[],
    employment_type: j.employmentType,
    exp_min_years: num(j.expMinYears),
    exp_max_years: num(j.expMaxYears),
    salary_min: showSalary ? num(j.salaryMin) : null,
    salary_max: showSalary ? num(j.salaryMax) : null,
    salary_currency: j.salaryCurrency,
    salary_visible: j.salaryVisible,
    skills_must: j.skillsMust as string[],
    skills_nice: j.skillsNice as string[],
    screening_questions: (j.screeningQuestions as Record<string, unknown>[]).map((q) => {
      if (isInternal(actor)) return q;
      const rest = { ...q };
      delete rest.knockoutExpected; // knock-out rules are internal
      return rest;
    }),
    description: j.description,
    description_status: j.descriptionStatus,
    careers_visible: j.careersVisible,
    valid_through: j.validThrough?.toISOString() ?? null,
    status: j.status,
    pipeline_template: j.pipelineTemplate,
    headcount: j.headcount,
    recruiter_id: j.recruiterId,
    hiring_manager_id: j.hiringManagerId,
    target_date: j.targetDate ? j.targetDate.toISOString().slice(0, 10) : null,
    requisition_id: isInternal(actor) ? j.requisitionId : null,
    is_template: j.isTemplate,
    template_name: j.templateName,
    cloned_from_id: j.clonedFromId,
    opened_at: j.openedAt?.toISOString() ?? null,
    closed_at: j.closedAt?.toISOString() ?? null,
    closed_reason: j.closedReason,
    created_at: j.createdAt.toISOString(),
    ...extra,
  };
}
export type JobView = ReturnType<typeof view>;

export async function loadJob(actor: Actor, id: string, opts: { write?: boolean } = {}) {
  need(actor, "jobs.view");
  const [j] = await actor.db
    .select()
    .from(jobs)
    .where(
      and(
        eq(jobs.id, uuidOr404(id, "job")),
        eq(jobs.workspaceId, actor.workspaceId),
        jobScope(actor, "jobs"),
      ),
    );
  if (!j) throw E.notFound("No such job");
  if (opts.write) need(actor, "jobs.manage");
  return j;
}

const DEFAULT_CRITERIA = [
  { key: "skills", label: "Skills for the role", weight: 2 },
  { key: "communication", label: "Communication", weight: 1 },
  { key: "problem_solving", label: "Problem solving", weight: 1 },
  { key: "team_fit", label: "Adds to the team", weight: 1 },
];

async function nextCode(actor: Actor) {
  const [{ n }] = await actor.db
    .select({ n: sql<number>`count(*)::int` })
    .from(jobs)
    .where(eq(jobs.workspaceId, actor.workspaceId));
  return formatCode("JOB", n + 1);
}

async function insertStages(actor: Actor, jobId: string, template: PipelineTemplateKey) {
  const stages = PIPELINE_TEMPLATES[template].stages;
  const rows = await actor.db
    .insert(jobStages)
    .values(
      stages.map((s, i) => ({
        workspaceId: actor.workspaceId,
        jobId,
        name: s.name,
        position: i,
        kind: s.kind,
        slaHours: s.slaHours,
        requiresScorecard: s.requiresScorecard,
      })),
    )
    .returning();
  const need_ = rows.filter((r) => r.requiresScorecard);
  if (need_.length)
    await actor.db.insert(jobScorecards).values(
      need_.map((r) => ({
        workspaceId: actor.workspaceId,
        jobId,
        stageId: r.id,
        name: `${r.name} scorecard`,
        criteria: DEFAULT_CRITERIA,
      })),
    );
  return rows;
}

async function writeTeam(
  actor: Actor,
  jobId: string,
  input: { recruiterId?: string | null; hiringManagerId?: string | null; panelIds?: string[] },
) {
  const want: { userId: string; role: string }[] = [];
  if (input.recruiterId) want.push({ userId: input.recruiterId, role: "recruiter" });
  if (input.hiringManagerId) want.push({ userId: input.hiringManagerId, role: "hiring_manager" });
  for (const p of input.panelIds ?? []) want.push({ userId: p, role: "panel" });
  if (!want.length) return;
  await actor.db
    .insert(jobTeam)
    .values(want.map((w) => ({ workspaceId: actor.workspaceId, jobId, ...w })))
    .onConflictDoNothing();
}

export async function createJob(actor: Actor, raw: JobInput) {
  need(actor, "jobs.manage");
  const input = JobInput.parse(raw);
  if (input.requisitionId) {
    const [r] = await actor.db
      .select()
      .from(requisitions)
      .where(
        and(
          eq(requisitions.id, input.requisitionId),
          eq(requisitions.workspaceId, actor.workspaceId),
        ),
      );
    if (!r) throw E.invalid("No such requisition");
    if (r.status !== "approved") throw E.conflict("The requisition is not approved yet");
    const [{ used }] = await actor.db
      .select({ used: sql<number>`coalesce(sum(${jobs.headcount}), 0)::int` })
      .from(jobs)
      .where(eq(jobs.requisitionId, r.id));
    if (used + input.headcount > r.headcount)
      throw E.conflict(
        `The requisition has ${Math.max(r.headcount - used, 0)} open position(s) left`,
      );
  }
  if (
    input.expMinYears != null &&
    input.expMaxYears != null &&
    input.expMinYears > input.expMaxYears
  )
    throw E.invalid("Experience minimum is higher than the maximum");
  if (input.salaryMin != null && input.salaryMax != null && input.salaryMin > input.salaryMax)
    throw E.invalid("Salary minimum is higher than the maximum");
  let row: Row | undefined;
  for (let i = 0; i < 3 && !row; i++) {
    try {
      row = await inTx(actor, async (tx) => {
        const [created] = await tx.db
          .insert(jobs)
          .values({
            workspaceId: actor.workspaceId,
            code: await nextCode(tx),
            requisitionId: input.requisitionId ?? null,
            title: input.title,
            team: input.team,
            designation: input.designation,
            locationType: input.locationType,
            locations: input.locations,
            employmentType: input.employmentType,
            expMinYears: input.expMinYears?.toString(),
            expMaxYears: input.expMaxYears?.toString(),
            salaryMin: input.salaryMin?.toString(),
            salaryMax: input.salaryMax?.toString(),
            salaryCurrency: input.salaryCurrency,
            salaryVisible: input.salaryVisible,
            skillsMust: input.skillsMust,
            skillsNice: input.skillsNice,
            screeningQuestions: input.screeningQuestions.map((q, n) => ({
              ...q,
              id: q.id ?? `q${n + 1}`,
            })),
            description: input.description,
            pipelineTemplate: input.pipelineTemplate,
            headcount: input.headcount,
            recruiterId: input.recruiterId ?? actor.userId,
            hiringManagerId: input.hiringManagerId ?? null,
            targetDate: input.targetDate ? new Date(input.targetDate) : null,
            createdBy: actor.userId,
          })
          .returning();
        await insertStages(tx, created.id, input.pipelineTemplate);
        await writeTeam(tx, created.id, {
          recruiterId: created.recruiterId,
          hiringManagerId: created.hiringManagerId,
          panelIds: input.panelIds,
        });
        return created;
      });
    } catch (e) {
      if (i === 2 || !isUniqueViolation(e, "jobs_code_uq")) throw e;
    }
  }
  if (!row) throw E.conflict("Could not allocate a job code");
  await audit(actor, "job.created", "job", row.id, undefined, { code: row.code, title: row.title });
  await fire(actor, "job.created", { job_id: row.id, code: row.code, title: row.title });
  return getJob(actor, row.id);
}

export async function updateJob(actor: Actor, id: string, rawPatch: z.input<typeof JobPatch>) {
  const j = await loadJob(actor, id, { write: true });
  const p = JobPatch.parse(rawPatch);
  const set: Partial<typeof jobs.$inferInsert> = {};
  const map: Record<string, string> = {};
  for (const [k, v] of Object.entries(p)) {
    if (v === undefined) continue;
    map[k] = String(v);
  }
  if (p.title !== undefined) set.title = p.title;
  if (p.team !== undefined) set.team = p.team;
  if (p.designation !== undefined) set.designation = p.designation;
  if (p.locationType) set.locationType = p.locationType;
  if (p.locations) set.locations = p.locations;
  if (p.employmentType) set.employmentType = p.employmentType;
  if (p.expMinYears !== undefined) set.expMinYears = p.expMinYears.toString();
  if (p.expMaxYears !== undefined) set.expMaxYears = p.expMaxYears.toString();
  if (p.salaryMin !== undefined) set.salaryMin = p.salaryMin.toString();
  if (p.salaryMax !== undefined) set.salaryMax = p.salaryMax.toString();
  if (p.salaryCurrency) set.salaryCurrency = p.salaryCurrency;
  if (p.salaryVisible !== undefined) set.salaryVisible = p.salaryVisible;
  if (p.skillsMust) set.skillsMust = p.skillsMust;
  if (p.skillsNice) set.skillsNice = p.skillsNice;
  if (p.screeningQuestions)
    set.screeningQuestions = p.screeningQuestions.map((q, n) => ({
      ...q,
      id: q.id ?? `q${n + 1}`,
    }));
  if (p.headcount) set.headcount = p.headcount;
  if (p.recruiterId !== undefined) set.recruiterId = p.recruiterId;
  if (p.hiringManagerId !== undefined) set.hiringManagerId = p.hiringManagerId;
  if (p.targetDate !== undefined) set.targetDate = p.targetDate ? new Date(p.targetDate) : null;
  if (p.description !== undefined && p.description !== j.description) {
    set.description = p.description;
    set.descriptionStatus = "draft"; // an edited description needs a fresh human approval
    set.descriptionApprovedAt = null;
    set.descriptionApprovedBy = null;
    // an open job whose approved text changes goes on hold until someone approves the new text (nothing unapproved stays public)
    if (j.status === "open" && j.descriptionStatus === "approved") set.status = "on_hold";
  }
  if (!Object.keys(set).length) return getJob(actor, id);
  await inTx(actor, async (tx) => {
    await tx.db.update(jobs).set(set).where(eq(jobs.id, j.id));
    // a replaced recruiter or hiring manager loses the access their team row gave them
    for (const [field, role] of [
      ["recruiterId", "recruiter"],
      ["hiringManagerId", "hiring_manager"],
    ] as const) {
      if (p[field] === undefined || p[field] === j[field]) continue;
      await tx.db.delete(jobTeam).where(and(eq(jobTeam.jobId, j.id), eq(jobTeam.role, role)));
    }
    if (p.recruiterId || p.hiringManagerId)
      await writeTeam(tx, j.id, { recruiterId: p.recruiterId, hiringManagerId: p.hiringManagerId });
  });
  await audit(
    actor,
    "job.updated",
    "job",
    j.id,
    { fields: Object.keys(map) },
    { fields: Object.keys(set) },
  );
  await fire(actor, "job.updated", { job_id: j.id, fields: Object.keys(set) });
  return getJob(actor, j.id);
}

export async function approveDescription(actor: Actor, id: string) {
  const j = await loadJob(actor, id, { write: true });
  if (!j.description.trim()) throw E.invalid("Write the job description first");
  await actor.db
    .update(jobs)
    .set({
      descriptionStatus: "approved",
      descriptionApprovedBy: actor.userId,
      descriptionApprovedAt: new Date(),
    })
    .where(eq(jobs.id, j.id));
  await audit(actor, "job.description_approved", "job", j.id);
  return getJob(actor, j.id);
}

export type JobAction = "publish" | "hold" | "close" | "archive" | "reopen";
export async function jobAction(actor: Actor, id: string, action: JobAction, reason?: string) {
  const j = await loadJob(actor, id, { write: true });
  const from = j.status;
  let to: (typeof JOB_STATUSES)[number];
  const patch: Partial<typeof jobs.$inferInsert> = {};
  switch (action) {
    case "publish":
      if (!["draft", "on_hold"].includes(from))
        throw E.conflict(`A ${from} job cannot be published`);
      if (j.descriptionStatus !== "approved")
        throw E.conflict("Approve the job description before publishing");
      to = "open";
      patch.openedAt = j.openedAt ?? new Date();
      break;
    case "hold":
      if (from !== "open") throw E.conflict("Only an open job can be put on hold");
      to = "on_hold";
      break;
    case "close":
      if (!["open", "on_hold", "draft"].includes(from))
        throw E.conflict(`A ${from} job cannot be closed`);
      to = "closed";
      patch.closedAt = new Date();
      patch.closedReason = reason ?? null;
      break;
    case "archive":
      if (from === "archived") throw E.conflict("Already archived");
      to = "archived";
      break;
    case "reopen":
      if (!["closed", "archived", "on_hold"].includes(from))
        throw E.conflict("This job is not closed");
      if (j.descriptionStatus !== "approved")
        throw E.conflict("Approve the job description before reopening");
      to = "open";
      patch.closedAt = null;
      patch.closedReason = null;
      patch.openedAt = j.openedAt ?? new Date();
      break;
  }
  await actor.db
    .update(jobs)
    .set({ ...patch, status: to })
    .where(eq(jobs.id, j.id));
  await audit(actor, `job.${action}`, "job", j.id, { status: from }, { status: to, reason });
  if (action === "publish" || action === "reopen")
    await fire(actor, "job.published", { job_id: j.id, code: j.code, title: j.title });
  if (action === "close")
    await fire(actor, "job.closed", {
      job_id: j.id,
      code: j.code,
      title: j.title,
      reason: reason ?? null,
    });
  return getJob(actor, j.id);
}

/** Clone a job (or a template) with its stages, scorecards, skills and questions. The clone is a draft with an unapproved description. */
export async function cloneJob(
  actor: Actor,
  id: string,
  opts: { title?: string; asTemplate?: boolean; templateName?: string } = {},
) {
  const j = await loadJob(actor, id, { write: true });
  const stages = await actor.db
    .select()
    .from(jobStages)
    .where(eq(jobStages.jobId, j.id))
    .orderBy(asc(jobStages.position));
  const cards = await actor.db.select().from(jobScorecards).where(eq(jobScorecards.jobId, j.id));
  let row: Row | undefined;
  for (let i = 0; i < 3 && !row; i++) {
    try {
      row = await inTx(actor, async (tx) => {
        const [created] = await tx.db
          .insert(jobs)
          .values({
            ...j,
            id: undefined,
            code: await nextCode(tx),
            title: opts.title ?? (opts.asTemplate ? j.title : `${j.title} (copy)`),
            status: "draft",
            requisitionId: null,
            descriptionStatus: "draft",
            descriptionApprovedAt: null,
            descriptionApprovedBy: null,
            openedAt: null,
            closedAt: null,
            closedReason: null,
            clonedFromId: j.id,
            isTemplate: !!opts.asTemplate,
            templateName: opts.asTemplate ? (opts.templateName ?? j.title) : null,
            createdBy: actor.userId,
            recruiterId: opts.asTemplate ? null : (actor.userId ?? j.recruiterId),
            createdAt: undefined,
            updatedAt: undefined,
          })
          .returning();
        {
          const newStages = await tx.db
            .insert(jobStages)
            .values(
              stages.map((s) => ({
                workspaceId: s.workspaceId,
                jobId: created.id,
                name: s.name,
                position: s.position,
                kind: s.kind,
                slaHours: s.slaHours,
                requiresScorecard: s.requiresScorecard,
              })),
            )
            .returning();
          const byPos = new Map(newStages.map((s) => [s.position, s.id]));
          const posOf = new Map(stages.map((s) => [s.id, s.position]));
          const cc = cards.filter((c) => c.stageId && posOf.has(c.stageId));
          if (cc.length)
            await tx.db.insert(jobScorecards).values(
              cc.map((c) => ({
                workspaceId: c.workspaceId,
                jobId: created.id,
                stageId: byPos.get(posOf.get(c.stageId!)!)!,
                name: c.name,
                criteria: c.criteria,
              })),
            );
          if (!opts.asTemplate)
            await writeTeam(tx, created.id, { recruiterId: created.recruiterId });
        }
        return created;
      });
    } catch (e) {
      if (i === 2 || !isUniqueViolation(e, "jobs_code_uq")) throw e;
    }
  }
  if (!row) throw E.conflict("Could not allocate a job code");
  await audit(actor, opts.asTemplate ? "job.saved_as_template" : "job.cloned", "job", row.id, {
    from: j.id,
  });
  return getJob(actor, row.id);
}

export async function listJobs(
  actor: Actor,
  q: { status?: string; q?: string; templates?: boolean; mine?: boolean; limit?: number } = {},
) {
  need(actor, "jobs.view");
  const rows = await actor.db
    .select()
    .from(jobs)
    .where(
      and(
        eq(jobs.workspaceId, actor.workspaceId),
        eq(jobs.isTemplate, !!q.templates),
        q.status ? eq(jobs.status, q.status) : undefined,
        q.q ? ilike(jobs.title, `%${q.q.replace(/[%_]/g, "")}%`) : undefined,
        q.mine && actor.userId
          ? sql`(${jobs.recruiterId} = ${actor.userId} or ${jobs.hiringManagerId} = ${actor.userId})`
          : undefined,
        jobScope(actor, "jobs"),
      ),
    )
    .orderBy(desc(jobs.createdAt))
    .limit(Math.min(q.limit ?? 100, 200));
  if (!rows.length) return [];
  const counts = await actor.db.execute<{
    job_id: string;
    total: number;
    active: number;
    new_count: number;
  }>(sql`
    select job_id, count(*)::int total, count(*) filter (where status = 'active')::int active,
           count(*) filter (where status = 'active' and stage_entered_at > now() - interval '7 days' and stage_id = (select id from job_stages s where s.job_id = a.job_id order by position limit 1))::int new_count
    from applications a where job_id in (${sql.join(
      rows.map((r) => sql`${r.id}`),
      sql`, `,
    )}) group by job_id`);
  const cm = new Map([...counts].map((c) => [c.job_id, c]));
  const people = [
    ...new Set(
      rows.flatMap((r) => [r.recruiterId, r.hiringManagerId]).filter((x): x is string => !!x),
    ),
  ];
  const mgr = people.length
    ? await actor.db
        .select({ id: users.id, name: users.name })
        .from(users)
        .where(inArray(users.id, people))
    : [];
  const nm = new Map(mgr.map((u) => [u.id, u.name]));
  return rows.map((r) =>
    view(actor, r, {
      applications_total: cm.get(r.id)?.total ?? 0,
      applications_active: cm.get(r.id)?.active ?? 0,
      recruiter_name: r.recruiterId ? (nm.get(r.recruiterId) ?? null) : null,
      hiring_manager_name: r.hiringManagerId ? (nm.get(r.hiringManagerId) ?? null) : null,
    }),
  );
}

export async function getJob(actor: Actor, id: string) {
  const j = await loadJob(actor, id);
  const [stages, cards, team, crit, counts] = await Promise.all([
    actor.db
      .select()
      .from(jobStages)
      .where(eq(jobStages.jobId, j.id))
      .orderBy(asc(jobStages.position)),
    actor.db.select().from(jobScorecards).where(eq(jobScorecards.jobId, j.id)),
    actor.db
      .select({ userId: jobTeam.userId, role: jobTeam.role, name: users.name, email: users.email })
      .from(jobTeam)
      .innerJoin(users, eq(users.id, jobTeam.userId))
      .where(eq(jobTeam.jobId, j.id)),
    actor.db
      .select()
      .from(jobCriteria)
      .where(eq(jobCriteria.jobId, j.id))
      .orderBy(desc(jobCriteria.version))
      .limit(1),
    actor.db.execute<{ stage_id: string; n: number }>(
      sql`select stage_id, count(*)::int n from applications where job_id = ${j.id} and status = 'active' group by stage_id`,
    ),
  ]);
  const cm = new Map([...counts].map((c) => [c.stage_id, c.n]));
  const internal = isInternal(actor);
  return view(actor, j, {
    stages: stages.map((s) => ({
      id: s.id,
      name: s.name,
      position: s.position,
      kind: s.kind,
      sla_hours: s.slaHours,
      requires_scorecard: s.requiresScorecard,
      active_count: cm.get(s.id) ?? 0,
    })),
    scorecards: (has(actor, "agency") && !internal ? [] : cards).map((c) => ({
      id: c.id,
      stage_id: c.stageId,
      name: c.name,
      criteria: c.criteria,
    })),
    hiring_team: team.map((t) => ({
      user_id: t.userId,
      role: t.role,
      name: t.name,
      email: internal ? t.email : undefined,
    })),
    criteria:
      internal && crit[0]
        ? {
            version: crit[0].version,
            criteria: crit[0].criteria,
            knockouts: crit[0].knockouts,
            approved_at: crit[0].approvedAt?.toISOString() ?? null,
          }
        : null,
    jd_meta: internal ? j.jdMeta : {},
  });
}

export async function setStages(actor: Actor, id: string, raw: z.input<typeof StageInput>[]) {
  const j = await loadJob(actor, id, { write: true });
  const input = z.array(StageInput).min(2).max(15).parse(raw);
  if (input[0].kind !== "applied") throw E.invalid("The first stage must be the Applied stage");
  if (input[input.length - 1].kind !== "hired")
    throw E.invalid("The last stage must be the Hired stage");
  if (input.slice(1, -1).some((s) => s.kind === "hired" || s.kind === "applied"))
    throw E.invalid(
      "Only the last stage can be the Hired stage and only the first the Applied stage",
    );
  const existing = await inTx(actor, async (tx) => {
    await tx.db.execute(sql`select id from jobs where id = ${j.id} for update`);
    const existing = await tx.db.select().from(jobStages).where(eq(jobStages.jobId, j.id));
    const keep = new Set(input.map((s) => s.id).filter(Boolean));
    const removed = existing.filter((s) => !keep.has(s.id));
    if (removed.length) {
      const [{ n }] = await tx.db
        .select({ n: sql<number>`count(*)::int` })
        .from(applications)
        .where(
          and(
            inArray(
              applications.stageId,
              removed.map((s) => s.id),
            ),
          ),
        );
      if (n > 0)
        throw E.conflict(
          "Move or reopen the candidates (also rejected, withdrawn or hired ones) out of a stage before removing it",
        );
      await tx.db.delete(jobStages).where(
        inArray(
          jobStages.id,
          removed.map((s) => s.id),
        ),
      );
    }
    for (const [i, s] of input.entries()) {
      const vals = {
        name: s.name,
        position: i,
        kind: s.kind,
        slaHours: s.slaHours ?? null,
        requiresScorecard: s.requiresScorecard,
      };
      if (s.id && existing.some((e) => e.id === s.id))
        await tx.db.update(jobStages).set(vals).where(eq(jobStages.id, s.id));
      else
        await tx.db
          .insert(jobStages)
          .values({ workspaceId: actor.workspaceId, jobId: j.id, ...vals });
    }
    return existing;
  });
  await audit(
    actor,
    "job.stages_changed",
    "job",
    j.id,
    { stages: existing.map((s) => s.name) },
    { stages: input.map((s) => s.name) },
  );
  return getJob(actor, j.id);
}

export async function setScorecard(
  actor: Actor,
  id: string,
  stageId: string,
  raw: { name?: string; criteria: z.input<typeof CriterionInput>[] },
) {
  const j = await loadJob(actor, id, { write: true });
  const criteria = z.array(CriterionInput).min(1).max(15).parse(raw.criteria);
  const [stage] = await actor.db
    .select()
    .from(jobStages)
    .where(and(eq(jobStages.id, uuidOr404(stageId, "stage")), eq(jobStages.jobId, j.id)));
  if (!stage) throw E.notFound("No such stage");
  await actor.db
    .insert(jobScorecards)
    .values({
      workspaceId: actor.workspaceId,
      jobId: j.id,
      stageId,
      name: raw.name ?? `${stage.name} scorecard`,
      criteria,
    })
    .onConflictDoUpdate({
      target: jobScorecards.stageId,
      set: { name: raw.name ?? `${stage.name} scorecard`, criteria },
    });
  await audit(actor, "job.scorecard_changed", "job", j.id, undefined, {
    stage: stage.name,
    criteria: criteria.length,
  });
  return getJob(actor, j.id);
}

export async function setTeam(
  actor: Actor,
  id: string,
  members: { userId: string; role: (typeof TEAM_ROLES)[number] }[],
) {
  const j = await loadJob(actor, id, { write: true });
  const m = z
    .array(z.object({ userId: z.string().uuid(), role: z.enum(TEAM_ROLES) }))
    .max(40)
    .parse(members);
  await inTx(actor, async (tx) => {
    await tx.db.delete(jobTeam).where(eq(jobTeam.jobId, j.id));
    if (m.length)
      await tx.db
        .insert(jobTeam)
        .values(m.map((x) => ({ workspaceId: actor.workspaceId, jobId: j.id, ...x })));
    const rec = m.find((x) => x.role === "recruiter")?.userId ?? null;
    const hm = m.find((x) => x.role === "hiring_manager")?.userId ?? null;
    await tx.db
      .update(jobs)
      .set({ recruiterId: rec, hiringManagerId: hm })
      .where(eq(jobs.id, j.id));
  });
  await audit(actor, "job.team_changed", "job", j.id, undefined, { members: m.length });
  return getJob(actor, j.id);
}

export async function setCriteria(
  actor: Actor,
  id: string,
  input: { criteria: unknown[]; knockouts?: unknown[]; approve?: boolean },
  opts: { viaSession?: boolean } = {},
) {
  const j = await loadJob(actor, id, { write: true });
  // Same rules as the screening rubric: a person approves in the web app only, and protected attributes are refused.
  if (input.approve && !opts.viaSession)
    throw E.forbidden(
      "A rubric must be reviewed and approved in the Magnet web app by a person, not through an API key or an agent.",
    );
  const strings: string[] = [];
  const collect = (v: unknown) => {
    if (typeof v === "string") strings.push(v);
    else if (Array.isArray(v)) v.forEach(collect);
    else if (v && typeof v === "object") Object.values(v).forEach(collect);
  };
  collect(input.criteria);
  collect(input.knockouts ?? []);
  if (strings.some((s) => PROTECTED_RX.test(s)))
    throw E.invalid(
      "A criterion cannot be about age, gender, marital status, religion, caste, nationality, disability, appearance or college prestige. Rewrite it around work evidence.",
    );
  const [last] = await actor.db
    .select()
    .from(jobCriteria)
    .where(eq(jobCriteria.jobId, j.id))
    .orderBy(desc(jobCriteria.version))
    .limit(1);
  await actor.db.insert(jobCriteria).values({
    workspaceId: actor.workspaceId,
    jobId: j.id,
    version: (last?.version ?? 0) + 1,
    criteria: input.criteria,
    knockouts: input.knockouts ?? [],
    createdBy: actor.userId,
    approvedBy: input.approve ? actor.userId : null,
    approvedAt: input.approve ? new Date() : null,
  });
  await audit(actor, "job.criteria_changed", "job", j.id, undefined, {
    version: (last?.version ?? 0) + 1,
  });
  return getJob(actor, j.id);
}

/** AI job description writer. Returns a draft and stores the extras on the job; a human edits and approves (approveDescription). */
export async function draftDescription(
  actor: Actor,
  id: string,
  input: { notes: string; skills?: string[] },
) {
  const j = await loadJob(actor, id, { write: true });
  need(actor, "ai.use");
  const skills = input.skills ?? [...(j.skillsMust as string[]), ...(j.skillsNice as string[])];
  const { output, meta } = await runTask(
    { db: actor.db, workspaceId: actor.workspaceId, userId: actor.userId ?? undefined },
    "jd_write",
    { title: j.title, notes: input.notes, skills },
  );
  const markdown = [
    output.summary,
    "",
    "## What you will do",
    ...output.responsibilities.map((r) => `- ${r}`),
    "",
    "## What we are looking for",
    ...output.requirements.map((r) => `- ${r}`),
  ].join("\n");
  const draft = {
    description: markdown,
    seo_title: output.seoTitle,
    social: output.social,
    inclusive_flags: output.inclusiveFlags,
    screening_criteria: output.screeningCriteria,
    model: meta.model,
    mock: meta.mock,
    prompt_version: meta.promptVersion,
    generated_at: new Date().toISOString(),
    generated_by: actor.userId,
  };
  await actor.db
    .update(jobs)
    .set({ jdMeta: { ...(j.jdMeta as object), draft } })
    .where(eq(jobs.id, j.id));
  await audit(actor, "job.description_drafted", "job", j.id, undefined, {
    model: meta.model,
    prompt: meta.promptVersion,
  });
  return draft;
}
