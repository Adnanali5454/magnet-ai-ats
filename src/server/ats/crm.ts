/** Tags, notes (with @mentions), tasks, talent pools, saved views, sources and the Home counts. */
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import {
  applicationEvents,
  applications,
  candidateTags,
  candidates,
  jobs,
  notes,
  poolMembers,
  savedViews,
  sources,
  tags,
  talentPools,
  tasks,
  users,
} from "../db/schema";
import { uuidv7 } from "../db/id";
import type { Db } from "../db/client";
import { applicationScope, candidateScope, isBroad, isInternal, jobScope } from "./access";
import { loadVisibleCandidate } from "./candidates";
import { E, audit, isUniqueViolation, fire, has, need, uuidOr404, type Actor } from "./ctx";
import { approvalsWaitingCount } from "./requisitions";
import { aadNote, decField, encField } from "./pii";
import { maskIdentityRows, maskNameInText, storedAlias } from "../screening/blind";

const TAG_COLORS = ["teal", "red", "amber", "violet", "blue", "green", "slate"] as const;

// ---- tags -------------------------------------------------------------------------------------------------------------------------

export async function listTags(actor: Actor) {
  if (!isInternal(actor)) return [];
  const rows = await actor.db.execute<{ id: string; name: string; color: string; n: number }>(sql`
    select t.id, t.name, t.color, (select count(*)::int from candidate_tags ct where ct.tag_id = t.id) n
    from tags t where t.workspace_id = ${actor.workspaceId} order by t.name`);
  return [...rows].map((r) => ({ id: r.id, name: r.name, color: r.color, candidates: r.n }));
}

export async function createTag(actor: Actor, name: string, color?: string) {
  need(actor, "notes.write");
  const n = z.string().trim().min(1).max(40).parse(name).toLowerCase();
  const explicit = color && (TAG_COLORS as readonly string[]).includes(color) ? color : undefined;
  // an existing tag keeps its colour unless the caller names a new one
  const [t] = await actor.db
    .insert(tags)
    .values({ workspaceId: actor.workspaceId, name: n, color: explicit ?? "teal" })
    .onConflictDoUpdate({
      target: [tags.workspaceId, tags.name],
      set: { color: explicit ?? sql`${tags.color}` },
    })
    .returning();
  return { id: t.id, name: t.name, color: t.color };
}

export async function deleteTag(actor: Actor, id: string) {
  need(actor, "pools.manage");
  const res = await actor.db
    .delete(tags)
    .where(and(eq(tags.id, uuidOr404(id, "tag")), eq(tags.workspaceId, actor.workspaceId)))
    .returning({ id: tags.id });
  if (!res.length) throw E.notFound("No such tag");
  await audit(actor, "tag.deleted", "tag", id);
  return { ok: true };
}

export async function addTag(actor: Actor, candidateId: string, name: string) {
  need(actor, "notes.write");
  const c = await loadVisibleCandidate(actor, candidateId);
  const t = await createTag(actor, name);
  const res = await actor.db
    .insert(candidateTags)
    .values({
      workspaceId: actor.workspaceId,
      candidateId: c.id,
      tagId: t.id,
      addedBy: actor.userId,
    })
    .onConflictDoNothing()
    .returning({ id: candidateTags.id });
  if (res.length) {
    await actor.db.insert(applicationEvents).values({
      workspaceId: actor.workspaceId,
      candidateId: c.id,
      type: "tag_added",
      actorId: actor.userId,
      actorLabel: actor.label,
      data: { tag: t.name },
    });
    await audit(actor, "candidate.tag_added", "candidate", c.id, undefined, { tag: t.name });
  }
  return t;
}

export async function removeTag(actor: Actor, candidateId: string, name: string) {
  need(actor, "notes.write");
  const c = await loadVisibleCandidate(actor, candidateId);
  const [t] = await actor.db
    .select()
    .from(tags)
    .where(and(eq(tags.workspaceId, actor.workspaceId), eq(tags.name, name.trim().toLowerCase())));
  if (!t) return { ok: true };
  await actor.db
    .delete(candidateTags)
    .where(and(eq(candidateTags.candidateId, c.id), eq(candidateTags.tagId, t.id)));
  await audit(actor, "candidate.tag_removed", "candidate", c.id, { tag: t.name });
  return { ok: true };
}

// ---- notes ------------------------------------------------------------------------------------------------------------------------

export const NoteInput = z.object({
  body: z.string().trim().min(1).max(5000),
  applicationId: z.string().uuid().optional(),
  isPrivate: z.boolean().default(false),
  mentions: z.array(z.string().uuid()).max(10).default([]),
});

/** An application id that must belong to this candidate, this workspace and the actor's scope. */
async function checkApplication(actor: Actor, candidateId: string, applicationId: string) {
  const [ap] = await actor.db
    .select({ id: applications.id })
    .from(applications)
    .where(
      and(
        eq(applications.id, applicationId),
        eq(applications.workspaceId, actor.workspaceId),
        eq(applications.candidateId, candidateId),
        applicationScope(actor, "applications"),
      ),
    );
  if (!ap) throw E.invalid("That application does not belong to this candidate");
}

export async function addNote(actor: Actor, candidateId: string, raw: z.input<typeof NoteInput>) {
  need(actor, "notes.write");
  const c = await loadVisibleCandidate(actor, candidateId);
  const input = NoteInput.parse(raw);
  if (input.applicationId) await checkApplication(actor, c.id, input.applicationId);
  // @mentions: only real active staff are kept; the text keeps "@Name" as typed
  const mentions = input.mentions.length
    ? (
        await actor.db
          .select({ id: users.id })
          .from(users)
          .where(and(inArray(users.id, input.mentions), eq(users.active, true)))
      ).map((u) => u.id)
    : [];
  const id = uuidv7();
  await actor.db.insert(notes).values({
    id,
    workspaceId: actor.workspaceId,
    candidateId: c.id,
    applicationId: input.applicationId,
    authorId: actor.userId,
    bodyEnc: encField(input.body, aadNote(id))!,
    isPrivate: input.isPrivate,
    mentions,
  });
  await actor.db.insert(applicationEvents).values({
    workspaceId: actor.workspaceId,
    candidateId: c.id,
    applicationId: input.applicationId,
    type: "note_added",
    actorId: actor.userId,
    actorLabel: actor.label,
    data: { note_id: id, private: input.isPrivate, mentions: mentions.length },
  });
  const who = (await storedAlias(actor.db, c.id)) ?? c.fullName;
  for (const m of mentions)
    await actor.db
      .insert(tasks)
      .values({
        workspaceId: actor.workspaceId,
        kind: "follow_up",
        title: `${actor.name} mentioned you on ${who}`,
        candidateId: c.id,
        assigneeId: m,
        createdBy: actor.userId,
        dueAt: new Date(),
        dedupeKey: `mention:${id}:${m}`,
      })
      .onConflictDoNothing();
  await audit(actor, "note.created", "candidate", c.id, undefined, {
    note_id: id,
    private: input.isPrivate,
  });
  await fire(actor, "note.created", { note_id: id, candidate_id: c.id });
  return { id, mentions };
}

export async function listNotes(actor: Actor, candidateId: string) {
  const c = await loadVisibleCandidate(actor, candidateId);
  if (has(actor, "agency") && !isInternal(actor)) return [];
  const rows = await actor.db
    .select({ n: notes, author: users.name })
    .from(notes)
    .leftJoin(users, eq(users.id, notes.authorId))
    .where(eq(notes.candidateId, c.id))
    .orderBy(desc(notes.createdAt));
  const internal = isInternal(actor);
  const scope = applicationScope(actor, "applications");
  const visibleApps = scope
    ? new Set(
        (
          await actor.db
            .select({ id: applications.id })
            .from(applications)
            .where(and(eq(applications.candidateId, c.id), scope))
        ).map((a) => a.id),
      )
    : null;
  return rows
    .filter(({ n }) => {
      if (visibleApps && n.applicationId && !visibleApps.has(n.applicationId)) return false; // notes on jobs you cannot see
      if (n.authorId === actor.userId) return true; // your own notes
      if (!internal) return false; // interviewers: own notes only
      return !n.isPrivate || has(actor, "magnet_admin");
    })
    .map(({ n, author }) => ({
      id: n.id,
      body: decField(n.bodyEnc, aadNote(n.id)),
      author: author ?? "Unknown",
      author_id: n.authorId,
      is_private: n.isPrivate,
      mentions: n.mentions as string[],
      created_at: n.createdAt.toISOString(),
    }));
}

// ---- tasks ------------------------------------------------------------------------------------------------------------------------

export const TaskInput = z.object({
  title: z.string().trim().min(2).max(200),
  candidateId: z.string().uuid().optional(),
  applicationId: z.string().uuid().optional(),
  jobId: z.string().uuid().optional(),
  assigneeId: z.string().uuid().optional(),
  dueAt: z.string().datetime().optional(),
});

export async function createTask(actor: Actor, raw: z.input<typeof TaskInput>) {
  need(actor, "notes.write");
  const input = TaskInput.parse(raw);
  if (input.candidateId) await loadVisibleCandidate(actor, input.candidateId);
  if (input.applicationId) {
    if (!input.candidateId) throw E.invalid("Say which candidate the application belongs to");
    await checkApplication(actor, input.candidateId, input.applicationId);
  }
  if (input.jobId) {
    const [j] = await actor.db
      .select({ id: jobs.id })
      .from(jobs)
      .where(
        and(
          eq(jobs.id, input.jobId),
          eq(jobs.workspaceId, actor.workspaceId),
          jobScope(actor, "jobs"),
        ),
      );
    if (!j) throw E.invalid("No such job");
  }
  const [t] = await actor.db
    .insert(tasks)
    .values({
      workspaceId: actor.workspaceId,
      title: input.title,
      candidateId: input.candidateId,
      applicationId: input.applicationId,
      jobId: input.jobId,
      assigneeId: input.assigneeId ?? actor.userId,
      dueAt: input.dueAt ? new Date(input.dueAt) : null,
      createdBy: actor.userId,
    })
    .returning();
  await audit(actor, "task.created", "task", t.id, undefined, { title: t.title });
  await fire(actor, "task.created", { task_id: t.id, candidate_id: t.candidateId });
  return taskView(t);
}

const taskView = (t: typeof tasks.$inferSelect, extra: Record<string, unknown> = {}) => ({
  id: t.id,
  title: t.title,
  kind: t.kind,
  status: t.status,
  candidate_id: t.candidateId,
  application_id: t.applicationId,
  job_id: t.jobId,
  assignee_id: t.assigneeId,
  due_at: t.dueAt?.toISOString() ?? null,
  done_at: t.doneAt?.toISOString() ?? null,
  ...extra,
});

export async function listTasks(
  actor: Actor,
  q: { status?: string; mine?: boolean; candidateId?: string; limit?: number } = {},
) {
  if (!isInternal(actor) && !has(actor, "interviewer")) return [];
  const rows = await actor.db
    .select({ t: tasks, cand: candidates.fullName })
    .from(tasks)
    .leftJoin(candidates, eq(candidates.id, tasks.candidateId))
    .where(
      and(
        eq(tasks.workspaceId, actor.workspaceId),
        q.status ? eq(tasks.status, q.status) : undefined,
        q.mine !== false && !has(actor, "magnet_admin")
          ? eq(tasks.assigneeId, actor.userId ?? uuidv7())
          : q.mine
            ? eq(tasks.assigneeId, actor.userId ?? uuidv7())
            : undefined,
        q.candidateId ? eq(tasks.candidateId, q.candidateId) : undefined,
        isBroad(actor)
          ? undefined
          : sql`(${tasks.candidateId} is null or ${candidateScope(actor, "candidates")})`,
      ),
    )
    .orderBy(asc(tasks.dueAt), desc(tasks.id))
    .limit(Math.min(q.limit ?? 100, 300));
  const views = rows.map(({ t, cand }) => ({
    t,
    cand,
    view: taskView(t, { candidate_name: cand }),
  }));
  const masked = await maskIdentityRows(
    actor.db,
    actor,
    views,
    (v) => ({ candidateId: v.t.candidateId, applicationId: v.t.applicationId }),
    (v, alias) => ({
      ...v,
      view: {
        ...v.view,
        candidate_name: alias,
        title: maskNameInText(String(v.view.title ?? ""), v.cand, alias),
      },
    }),
  );
  return masked.map((v) => v.view);
}

export async function completeTask(actor: Actor, id: string, done = true) {
  const [t] = await actor.db
    .select()
    .from(tasks)
    .where(and(eq(tasks.id, uuidOr404(id, "task")), eq(tasks.workspaceId, actor.workspaceId)));
  if (!t) throw E.notFound("No such task");
  if (t.assigneeId !== actor.userId && !has(actor, "magnet_admin", "recruiter"))
    throw E.forbidden();
  const [u] = await actor.db
    .update(tasks)
    .set({ status: done ? "done" : "open", doneAt: done ? new Date() : null })
    .where(eq(tasks.id, t.id))
    .returning();
  await audit(actor, done ? "task.done" : "task.reopened", "task", t.id);
  return taskView(u);
}

// ---- talent pools -----------------------------------------------------------------------------------------------------------------

export const POOL_KINDS = [
  "manual",
  "skill",
  "city",
  "college",
  "batch",
  "silver_medalist",
] as const;

export async function listPools(actor: Actor) {
  if (!isInternal(actor)) return [];
  const rows = await actor.db.execute<{
    id: string;
    name: string;
    description: string | null;
    kind: string;
    n: number;
    archived: boolean;
  }>(sql`
    select p.id, p.name, p.description, p.kind, p.archived, (select count(*)::int from pool_members m where m.pool_id = p.id) n
    from talent_pools p where p.workspace_id = ${actor.workspaceId} order by p.name`);
  return [...rows].map((r) => ({
    id: r.id,
    name: r.name,
    description: r.description,
    kind: r.kind,
    members: r.n,
    archived: r.archived,
  }));
}

export async function createPool(
  actor: Actor,
  input: { name: string; description?: string; kind?: (typeof POOL_KINDS)[number] },
) {
  need(actor, "pools.manage");
  const p = z
    .object({
      name: z.string().trim().min(2).max(80),
      description: z.string().max(500).optional(),
      kind: z.enum(POOL_KINDS).default("manual"),
    })
    .parse(input);
  try {
    const [row] = await actor.db
      .insert(talentPools)
      .values({ workspaceId: actor.workspaceId, ...p, ownerId: actor.userId })
      .returning();
    await audit(actor, "pool.created", "pool", row.id, undefined, { name: row.name });
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      kind: row.kind,
      members: 0,
      archived: false,
    };
  } catch (e) {
    if (isUniqueViolation(e, "talent_pools_name_uq"))
      throw E.conflict("A pool with this name already exists");
    throw e;
  }
}

export async function getPool(actor: Actor, id: string) {
  if (!isInternal(actor)) throw E.forbidden();
  const [p] = await actor.db
    .select()
    .from(talentPools)
    .where(
      and(
        eq(talentPools.id, uuidOr404(id, "pool")),
        eq(talentPools.workspaceId, actor.workspaceId),
      ),
    );
  if (!p) throw E.notFound("No such pool");
  const members = await actor.db
    .select({
      id: candidates.id,
      name: candidates.fullName,
      headline: candidates.headline,
      city: candidates.city,
      note: poolMembers.note,
      addedAt: poolMembers.createdAt,
    })
    .from(poolMembers)
    .innerJoin(candidates, eq(candidates.id, poolMembers.candidateId))
    .where(and(eq(poolMembers.poolId, p.id), candidateScope(actor, "candidates")))
    .orderBy(desc(poolMembers.createdAt))
    .limit(500);
  const shown = await maskIdentityRows(
    actor.db,
    actor,
    members.map((m) => ({
      candidate_id: m.id,
      full_name: m.name,
      headline: m.headline as string | null,
      city: m.city as string | null,
      note: m.note,
      added_at: m.addedAt.toISOString(),
    })),
    (m) => ({ candidateId: m.candidate_id }),
    (m, alias) => ({ ...m, full_name: alias, headline: null, city: null }),
  );
  return {
    id: p.id,
    name: p.name,
    description: p.description,
    kind: p.kind,
    members: shown,
  };
}

export async function addToPool(actor: Actor, poolId: string, candidateId: string, note?: string) {
  need(actor, "pools.manage");
  const c = await loadVisibleCandidate(actor, candidateId);
  const [p] = await actor.db
    .select()
    .from(talentPools)
    .where(
      and(
        eq(talentPools.id, uuidOr404(poolId, "pool")),
        eq(talentPools.workspaceId, actor.workspaceId),
      ),
    );
  if (!p) throw E.notFound("No such pool");
  const res = await actor.db
    .insert(poolMembers)
    .values({
      workspaceId: actor.workspaceId,
      poolId: p.id,
      candidateId: c.id,
      note,
      addedBy: actor.userId,
    })
    .onConflictDoNothing()
    .returning({ id: poolMembers.id });
  if (res.length) {
    await actor.db.insert(applicationEvents).values({
      workspaceId: actor.workspaceId,
      candidateId: c.id,
      type: "pool_added",
      actorId: actor.userId,
      actorLabel: actor.label,
      data: { pool: p.name },
    });
    await audit(actor, "pool.member_added", "pool", p.id, undefined, { candidate_id: c.id });
    await fire(actor, "pool.member_added", { pool_id: p.id, candidate_id: c.id });
  }
  return { ok: true, added: res.length > 0 };
}

export async function removeFromPool(actor: Actor, poolId: string, candidateId: string) {
  need(actor, "pools.manage");
  await loadVisibleCandidate(actor, candidateId);
  await actor.db
    .delete(poolMembers)
    .where(
      and(
        eq(poolMembers.poolId, uuidOr404(poolId, "pool")),
        eq(poolMembers.candidateId, candidateId),
      ),
    );
  await audit(actor, "pool.member_removed", "pool", poolId, undefined, {
    candidate_id: candidateId,
  });
  return { ok: true };
}

// ---- saved views, sources ---------------------------------------------------------------------------------------------------------

export async function listViews(actor: Actor, scope: "pipeline" | "candidates", jobId?: string) {
  if (!actor.userId) return [];
  const rows = await actor.db
    .select()
    .from(savedViews)
    .where(
      and(
        eq(savedViews.workspaceId, actor.workspaceId),
        eq(savedViews.scope, scope),
        jobId ? eq(savedViews.jobId, jobId) : undefined,
        sql`(${savedViews.userId} = ${actor.userId} or ${savedViews.shared})`,
      ),
    )
    .orderBy(asc(savedViews.name));
  return rows.map((v) => ({
    id: v.id,
    name: v.name,
    scope: v.scope,
    job_id: v.jobId,
    config: v.config,
    shared: v.shared,
    mine: v.userId === actor.userId,
  }));
}
export async function saveView(
  actor: Actor,
  input: {
    scope: "pipeline" | "candidates";
    name: string;
    jobId?: string;
    config: Record<string, unknown>;
    shared?: boolean;
  },
) {
  if (!actor.userId) throw E.forbidden();
  const p = z
    .object({
      scope: z.enum(["pipeline", "candidates"]),
      name: z.string().trim().min(1).max(60),
      jobId: z.string().uuid().optional(),
      config: z.record(z.string(), z.unknown()),
      shared: z.boolean().default(false),
    })
    .parse(input);
  const [v] = await actor.db
    .insert(savedViews)
    .values({
      workspaceId: actor.workspaceId,
      userId: actor.userId,
      scope: p.scope,
      name: p.name,
      jobId: p.jobId,
      config: p.config,
      shared: p.shared && has(actor, "magnet_admin", "recruiter"),
    })
    .returning();
  return { id: v.id, name: v.name };
}
export async function deleteView(actor: Actor, id: string) {
  await actor.db
    .delete(savedViews)
    .where(
      and(
        eq(savedViews.id, uuidOr404(id, "view")),
        eq(savedViews.userId, actor.userId ?? uuidv7()),
      ),
    );
  return { ok: true };
}
export async function listSources(actor: Actor) {
  const rows = await actor.db
    .select()
    .from(sources)
    .where(and(eq(sources.workspaceId, actor.workspaceId), eq(sources.active, true)))
    .orderBy(asc(sources.name));
  return rows.map((s) => ({ id: s.id, key: s.key, name: s.name, kind: s.kind }));
}

// ---- Home -------------------------------------------------------------------------------------------------------------------------

export interface HomeNumbers {
  jobsOpen: number;
  candidates: number;
  applicationsToReview: number;
  interviewsToday: number;
  feedbackDue: number;
  tasksDue: number;
  approvalsWaiting: number;
}

/** Real counts for the Home cards. interviewsToday = scheduled interviews today (India time) where the person is on the panel. */
export async function homeNumbers(actor: Actor): Promise<HomeNumbers> {
  const js = jobScope(actor, "j");
  const as_ = applicationScope(actor, "ap");
  const cs = candidateScope(actor, "c");
  const endOfDay = new Date();
  endOfDay.setHours(23, 59, 59, 999);
  const dayStart = new Date();
  dayStart.setHours(0, 0, 0, 0);
  const [a, b, c, d, e, f] = await Promise.all([
    actor.db.execute<{ n: number }>(
      sql`select count(*)::int n from jobs j where j.workspace_id = ${actor.workspaceId} and j.status = 'open' and not j.is_template and ${js ?? sql`true`}`,
    ),
    actor.db.execute<{ n: number }>(
      sql`select count(*)::int n from candidates c where c.workspace_id = ${actor.workspaceId} and c.status <> 'anonymised' and ${cs ?? sql`true`}`,
    ),
    actor.db.execute<{ n: number }>(
      sql`select count(*)::int n from applications ap join job_stages s on s.id = ap.stage_id where ap.workspace_id = ${actor.workspaceId} and ap.status = 'active' and s.kind = 'applied' and ${as_ ?? sql`true`}`,
    ),
    actor.userId
      ? actor.db.execute<{ n: number }>(
          sql`select count(*)::int n from tasks where workspace_id = ${actor.workspaceId} and assignee_id = ${actor.userId} and status = 'open' and due_at <= ${endOfDay.toISOString()}::timestamptz`,
        )
      : Promise.resolve([{ n: 0 }]),
    actor.userId
      ? actor.db.execute<{ n: number }>(sql`select count(*)::int n from application_assignments aa
          join applications ap on ap.id = aa.application_id and ap.status = 'active'
          join job_stages s on s.id = ap.stage_id and s.requires_scorecard
          where aa.user_id = ${actor.userId} and aa.workspace_id = ${actor.workspaceId}
            and not exists (select 1 from application_events e where e.application_id = ap.id and e.type = 'scorecard_submitted'
              and e.actor_id = ${actor.userId} and e.data->>'stage_id' = s.id::text)`)
      : Promise.resolve([{ n: 0 }]),
    actor.userId
      ? actor.db.execute<{ n: number }>(sql`select count(distinct i.id)::int n from interviews i
          join interview_participants ip on ip.interview_id = i.id and ip.user_id = ${actor.userId}
          where i.workspace_id = ${actor.workspaceId} and i.status = 'scheduled'
            and i.starts_at >= ${dayStart.toISOString()}::timestamptz and i.starts_at <= ${endOfDay.toISOString()}::timestamptz`)
      : Promise.resolve([{ n: 0 }]),
  ]);
  return {
    jobsOpen: [...a][0]?.n ?? 0,
    candidates: [...b][0]?.n ?? 0,
    applicationsToReview: [...c][0]?.n ?? 0,
    interviewsToday: [...f][0]?.n ?? 0,
    feedbackDue: [...e][0]?.n ?? 0,
    tasksDue: [...d][0]?.n ?? 0,
    approvalsWaiting: await approvalsWaitingCount(actor),
  };
}

export async function ensureAtsDefaults(db: Db, workspaceId: string) {
  const { DEFAULT_REJECT_REASONS, DEFAULT_WITHDRAW_REASONS, DEFAULT_SOURCES } =
    await import("@/lib/ats");
  const { rejectionReasons } = await import("../db/schema");
  await db
    .insert(rejectionReasons)
    .values([
      ...DEFAULT_REJECT_REASONS.map(([key, label], i) => ({
        workspaceId,
        key,
        label,
        kind: "reject",
        position: i,
      })),
      ...DEFAULT_WITHDRAW_REASONS.map(([key, label], i) => ({
        workspaceId,
        key,
        label,
        kind: "withdraw",
        position: i,
      })),
    ])
    .onConflictDoNothing();
  await db
    .insert(sources)
    .values(DEFAULT_SOURCES.map(([key, name, kind]) => ({ workspaceId, key, name, kind })))
    .onConflictDoNothing();
}
