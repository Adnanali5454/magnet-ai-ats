/**
 * Interviews: create, book, reschedule, cancel, complete, no-show, list. Staff doors (REST, MCP, web) and the candidate self-schedule
 * page (public.ts) share the placement code here, so the rules are the same everywhere.
 * Double booking: every person on the panel (and the candidate) is locked with a transaction advisory lock, the conflict check is
 * repeated under the lock, and only then is the interview written. The provider event is created after the commit; if the provider fails
 * the row goes back to what it was.
 */
import { and, asc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { z } from "zod";
import { AtsError, audit, E, fire, has, need, uuidOr404, type Actor } from "../ats/ctx";
import { applicationScope } from "../ats/access";
import { maskIdentityRows, storedAlias } from "../screening/blind";
import {
  applicationAssignments,
  applicationEvents,
  applications,
  candidates,
  interviewParticipants,
  interviewerLoad,
  interviewSlots,
  interviews,
  jobs,
  noShows,
  scorecards,
  users,
} from "../db/schema";
import type { Db } from "../db/client";
import { calendarProvider, organizerFor, type ProviderId } from "../calendar";
import { CalendarError } from "../calendar/types";
import { DEFAULT_TZ, isValidTimeZone } from "../calendar/tz";
import { getJobQueue } from "../queue/service";
import { log } from "../log";
import {
  INTERVIEW_TYPES,
  MIN_NOTICE_MINUTES,
  ONLINE_TYPES,
  PARTICIPANT_ROLES,
  PROVIDERS,
  PUBLIC_SLOT_DAYS,
  type InterviewType,
} from "@/lib/interviews";
import { interviewScope, loadInterview } from "./access";
import type { MessageKind } from "./messages";
import { loadPeople } from "./people";
import { conflictReason, findSlots, isFree, type Person } from "./slots";
import { mintToken, openToken, scheduleLink } from "./token";

type IvRow = typeof interviews.$inferSelect;
const MIN = 60_000;
const DAY = 86_400_000;
const uuid = z.string().uuid();

export const ParticipantInput = z.object({
  user_id: uuid,
  role: z.enum(PARTICIPANT_ROLES).default("panelist"),
  scores: z.boolean().default(true),
});

export const CreateInput = z.object({
  application_id: uuid,
  type: z.enum(INTERVIEW_TYPES).default("video"),
  round: z.number().int().min(1).max(20).optional(),
  title: z.string().trim().max(200).optional(),
  duration_min: z.number().int().min(10).max(480).default(45),
  timezone: z.string().default(DEFAULT_TZ),
  provider: z.enum(PROVIDERS).default("manual"),
  /** people who must all attend */
  participants: z.array(ParticipantInput).max(12).default([]),
  /** round robin: pool_size of these are picked per slot */
  pool: z.array(uuid).max(30).default([]),
  pool_size: z.number().int().min(1).max(5).default(1),
  /** fixed = book `start` now; self_schedule = send the candidate a link; propose = offer `slots` */
  mode: z.enum(["fixed", "self_schedule", "propose"]).default("self_schedule"),
  start: z.string().datetime({ offset: true }).optional(),
  slots: z
    .array(z.string().datetime({ offset: true }))
    .max(20)
    .default([]),
  meeting_url: z.string().url().max(500).optional(),
  location: z.string().trim().max(300).optional(),
  due_at: z.string().datetime({ offset: true }).optional(),
  notes: z.string().trim().max(2000).optional(),
  max_reschedules: z.number().int().min(0).max(10).default(2),
  /** Magnet Admin / Recruiter may book outside working hours or over a load limit; true overlaps are never allowed */
  override: z.boolean().default(false),
  idempotency_key: z.string().trim().min(8).max(100).optional(),
  dry_run: z.boolean().default(false),
});
export type CreateInput = z.infer<typeof CreateInput>;

const iso = (d: Date | null | undefined) => d?.toISOString() ?? null;

/** Internal actor for candidate self-service. Only code in public.ts that verified a token builds one. */
export function candidateActor(db: Db, workspaceId: string): Actor {
  return {
    db,
    workspaceId,
    userId: null,
    email: "",
    name: "Candidate",
    roles: ["magnet_admin"],
    label: "candidate (self-schedule link)",
  };
}

export async function enqueueMessage(kind: MessageKind, interviewId: string, key?: string) {
  try {
    await getJobQueue().enqueue(
      "interviews.message",
      { interviewId, kind },
      { singletonKey: key ?? `${interviewId}:${kind}:${Date.now()}` },
    );
  } catch (e) {
    log.warn("interviews: could not queue message", { kind, error: String(e) });
  }
}

async function timeline(actor: Actor, iv: IvRow, type: string, data: Record<string, unknown>) {
  await actor.db.insert(applicationEvents).values({
    workspaceId: actor.workspaceId,
    candidateId: iv.candidateId,
    applicationId: iv.applicationId,
    jobId: iv.jobId,
    type,
    actorId: actor.userId,
    actorLabel: actor.label,
    data: { interview_id: iv.id, ...data },
  });
}

/* ------------------------------------------------------------------ shape */

export async function shapeInterviews(actor: Actor, rows: IvRow[]) {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const parts = await actor.db
    .select({
      interviewId: interviewParticipants.interviewId,
      userId: interviewParticipants.userId,
      role: interviewParticipants.role,
      scores: interviewParticipants.scores,
      fromPool: interviewParticipants.fromPool,
      name: users.name,
    })
    .from(interviewParticipants)
    .innerJoin(users, eq(users.id, interviewParticipants.userId))
    .where(inArray(interviewParticipants.interviewId, ids));
  const cands = await actor.db
    .select({ id: candidates.id, name: candidates.fullName })
    .from(candidates)
    .where(inArray(candidates.id, [...new Set(rows.map((r) => r.candidateId))]));
  const js = await actor.db
    .select({ id: jobs.id, title: jobs.title })
    .from(jobs)
    .where(inArray(jobs.id, [...new Set(rows.map((r) => r.jobId))]));
  const manage = can(actor);
  // the viewer's own scorecard state (never anybody else's, so nothing leaks before submit)
  const mine = actor.userId
    ? await actor.db
        .select({ interviewId: scorecards.interviewId, status: scorecards.status })
        .from(scorecards)
        .where(and(inArray(scorecards.interviewId, ids), eq(scorecards.userId, actor.userId)))
    : [];
  const named = await maskIdentityRows(
    actor.db,
    actor,
    rows.map((r) => ({
      r,
      name: cands.find((c) => c.id === r.candidateId)?.name ?? "",
    })),
    (x) => ({ candidateId: x.r.candidateId, applicationId: x.r.applicationId }),
    (x, alias) => ({ ...x, name: alias }),
  );
  const nameOf = new Map(named.map((x) => [x.r.id, x.name]));
  return rows.map((r) => ({
    id: r.id,
    application_id: r.applicationId,
    candidate: { id: r.candidateId, name: nameOf.get(r.id) ?? "" },
    job: { id: r.jobId, title: js.find((j) => j.id === r.jobId)?.title ?? "" },
    stage_id: r.stageId,
    type: r.type,
    round: r.round,
    title: r.title,
    status: r.status,
    starts_at: iso(r.startsAt),
    ends_at: iso(r.endsAt),
    duration_min: r.durationMin,
    timezone: r.timezone,
    provider: r.provider,
    location: r.location,
    meeting_url: r.meetingUrl,
    recording_enabled: r.recordingEnabled,
    reschedule_count: r.rescheduleCount,
    max_reschedules: r.maxReschedules,
    due_at: iso(r.dueAt),
    queue_token: r.queueToken,
    checked_in_at: iso(r.checkedInAt),
    notes: r.notes,
    /** the viewer's own scorecard: none | draft | submitted, or null when they do not score this interview */
    my_scorecard: parts.some((p) => p.interviewId === r.id && p.userId === actor.userId && p.scores)
      ? (mine.find((m) => m.interviewId === r.id)?.status ?? "none")
      : null,
    schedule_link:
      manage && r.status !== "cancelled" && r.scheduleTokenEnc
        ? scheduleLink(openToken(r.scheduleTokenEnc, r.id)!)
        : null,
    participants: parts
      .filter((p) => p.interviewId === r.id)
      .map((p) => ({ user_id: p.userId, name: p.name, role: p.role, scores: p.scores })),
  }));
}
const can = (a: Actor) => has(a, "magnet_admin", "recruiter", "coordinator", "hiring_manager");

export async function getInterview(actor: Actor, id: string) {
  need(actor, "interviews.view");
  const iv = await loadInterview(actor, id);
  return (await shapeInterviews(actor, [iv]))[0];
}

export interface ListFilter {
  from?: string;
  to?: string;
  status?: string;
  job_id?: string;
  candidate_id?: string;
  application_id?: string;
  mine?: boolean;
  limit?: number;
}
export async function listInterviews(actor: Actor, f: ListFilter = {}) {
  need(actor, "interviews.view");
  const where = [
    eq(interviews.workspaceId, actor.workspaceId),
    interviewScope(actor, "interviews"),
    f.from ? gte(interviews.startsAt, new Date(f.from)) : undefined,
    f.to ? lte(interviews.startsAt, new Date(f.to)) : undefined,
    f.status ? eq(interviews.status, f.status) : undefined,
    f.job_id ? eq(interviews.jobId, uuidOr404(f.job_id, "job")) : undefined,
    f.candidate_id ? eq(interviews.candidateId, uuidOr404(f.candidate_id, "candidate")) : undefined,
    f.application_id
      ? eq(interviews.applicationId, uuidOr404(f.application_id, "application"))
      : undefined,
    f.mine && actor.userId
      ? sql`exists (select 1 from interview_participants ip where ip.interview_id = ${interviews.id} and ip.user_id = ${actor.userId})`
      : undefined,
  ];
  const rows = await actor.db
    .select()
    .from(interviews)
    .where(and(...where))
    .orderBy(asc(sql`coalesce(${interviews.startsAt}, ${interviews.createdAt})`))
    .limit(Math.min(f.limit ?? 200, 500));
  return shapeInterviews(actor, rows);
}

/* ----------------------------------------------------------- availability */

export interface FindSlotsInput {
  duration_min: number;
  /** people who must all be free */
  participants: string[];
  pool?: string[];
  pool_size?: number;
  from?: string;
  to?: string;
  step_min?: number;
  /** show this interview's own time as free (reschedule) */
  exclude_interview_id?: string;
  limit?: number;
}
export async function findSlotsFor(actor: Actor, input: FindSlotsInput) {
  need(actor, "interviews.view");
  return computeSlots(actor.db, actor.workspaceId, input);
}
export async function computeSlots(
  db: Db,
  workspaceId: string,
  input: FindSlotsInput,
  opts: { failClosed?: boolean } = {},
) {
  const now = Date.now();
  const from = input.from ? new Date(input.from).getTime() : now;
  const to = input.to ? new Date(input.to).getTime() : from + PUBLIC_SLOT_DAYS * DAY;
  if (!(to > from) || to - from > 62 * DAY) throw E.invalid("Choose a range of up to 60 days");
  const warnings: string[] = [];
  const ids = [...new Set([...input.participants, ...(input.pool ?? [])])];
  const people = await loadPeople(
    db,
    workspaceId,
    ids,
    { from, to },
    {
      excludeInterviewId: input.exclude_interview_id,
      warnings,
    },
  );
  const byId = new Map(people.map((p) => [p.id, p]));
  // public flow: when a required interviewer's availability is unknown nothing is offered, and unknown pool members are skipped
  if (opts.failClosed) {
    if (input.participants.some((i) => byId.get(i)?.availabilityUnknown))
      return { slots: [], warnings };
    for (const p of people) if (p.availabilityUnknown) byId.delete(p.id);
  }
  const slots = findSlots({
    from,
    to,
    now,
    durationMin: input.duration_min,
    stepMin: input.step_min ?? 30,
    minNoticeMin: MIN_NOTICE_MINUTES,
    required: input.participants.map((i) => byId.get(i)!).filter(Boolean),
    pool: (input.pool ?? []).map((i) => byId.get(i)!).filter(Boolean),
    poolSize: input.pool_size ?? 1,
    limit: input.limit ?? 400,
  });
  return {
    slots: slots.map((s) => ({
      starts_at: new Date(s.start).toISOString(),
      ends_at: new Date(s.end).toISOString(),
      user_ids: s.userIds,
    })),
    warnings,
  };
}

/* ----------------------------------------------------------------- create */

export async function ensureStaff(actor: Actor, ids: string[]) {
  if (!ids.length) return;
  const rows = await actor.db.execute<{ user_id: string }>(
    sql`select distinct user_id from user_roles where workspace_id = ${actor.workspaceId} and user_id in ${ids}`,
  );
  const ok = new Set(rows.map((r) => r.user_id));
  const bad = ids.filter((i) => !ok.has(i));
  if (bad.length)
    throw E.invalid("Some interviewers are not part of this workspace", { user_ids: bad });
}

export async function createInterview(actor: Actor, raw: z.input<typeof CreateInput>) {
  need(actor, "interviews.manage");
  const input = CreateInput.parse(raw);
  if (!isValidTimeZone(input.timezone)) throw E.invalid("Unknown time zone");
  if (input.idempotency_key) {
    const [dup] = await actor.db
      .select()
      .from(interviews)
      .where(
        and(
          eq(interviews.workspaceId, actor.workspaceId),
          eq(interviews.idempotencyKey, input.idempotency_key),
        ),
      );
    if (dup) return { ...(await getInterview(actor, dup.id)), idempotent_replay: true };
  }
  const [app] = await actor.db
    .select()
    .from(applications)
    .where(
      and(
        eq(applications.id, uuidOr404(input.application_id, "application")),
        eq(applications.workspaceId, actor.workspaceId),
        applicationScope(actor, "applications"),
      ),
    );
  if (!app) throw E.notFound("No such application");
  if (app.status !== "active") throw E.conflict(`This application is ${app.status}`);
  const poolIds = input.pool.filter((p) => !input.participants.some((x) => x.user_id === p));
  await ensureStaff(actor, [...input.participants.map((p) => p.user_id), ...poolIds]);
  if (input.mode === "fixed" && !input.start) throw E.invalid("Choose a start time");
  if (input.mode === "propose" && !input.slots.length) throw E.invalid("Offer at least one slot");
  if (input.mode !== "fixed" && !input.participants.length && !poolIds.length)
    throw E.invalid("Choose at least one interviewer");
  if (input.mode === "fixed" && !input.participants.length && !poolIds.length)
    throw E.invalid("Choose at least one interviewer");
  const online = ONLINE_TYPES.includes(input.type as InterviewType);
  if (online && input.provider === "manual" && input.mode === "fixed" && !input.meeting_url)
    throw E.invalid("Add a meeting link, or choose Teams, Meet or a LMS live room");

  const [{ n }] = await actor.db.execute<{ n: number }>(
    sql`select count(*)::int n from interviews where application_id = ${app.id} and status <> 'cancelled'`,
  );
  const round = input.round ?? n + 1;
  if (input.dry_run)
    return {
      dry_run: true,
      would: `create a ${input.type} interview (round ${round}) and ${input.mode === "fixed" ? "book it" : "send the candidate a link"}`,
    };

  const id = (
    await actor.db
      .insert(interviews)
      .values({
        workspaceId: actor.workspaceId,
        applicationId: app.id,
        candidateId: app.candidateId,
        jobId: app.jobId,
        stageId: app.stageId,
        type: input.type,
        round,
        title: input.title,
        status: "requested",
        durationMin: input.duration_min,
        timezone: input.timezone,
        provider: input.provider,
        location: input.location,
        meetingUrl: input.meeting_url,
        notes: input.notes,
        dueAt: input.due_at ? new Date(input.due_at) : null,
        maxReschedules: input.max_reschedules,
        scheduleMode: input.mode === "propose" ? "slots" : "availability",
        idempotencyKey: input.idempotency_key,
        externalMeta: { request: { pool: poolIds, poolSize: input.pool_size } },
        createdBy: actor.userId,
      })
      .returning({ id: interviews.id })
  )[0].id;
  if (input.participants.length)
    await actor.db.insert(interviewParticipants).values(
      input.participants.map((p) => ({
        workspaceId: actor.workspaceId,
        interviewId: id,
        userId: p.user_id,
        role: p.role,
        scores: p.scores && !["shadow", "observer"].includes(p.role),
      })),
    );
  if (input.mode !== "fixed") {
    const t = mintToken(id);
    await actor.db
      .update(interviews)
      .set({
        scheduleTokenHash: t.hash,
        scheduleTokenEnc: t.enc,
        scheduleTokenExpiresAt: new Date(Date.now() + 14 * DAY),
      })
      .where(eq(interviews.id, id));
  }
  if (input.mode === "propose")
    await actor.db.insert(interviewSlots).values(
      input.slots.map((s) => ({
        workspaceId: actor.workspaceId,
        interviewId: id,
        startsAt: new Date(s),
        endsAt: new Date(new Date(s).getTime() + input.duration_min * MIN),
      })),
    );
  const [iv] = await actor.db.select().from(interviews).where(eq(interviews.id, id));
  await audit(actor, "interview.created", "interview", id, undefined, {
    type: input.type,
    round,
    mode: input.mode,
  });
  await timeline(actor, iv, "interview_requested", { type: input.type, round });

  if (input.mode === "fixed") {
    try {
      await placeInterview(actor, id, new Date(input.start!).getTime(), {
        by: "staff",
        override: input.override && has(actor, "magnet_admin", "recruiter"),
      });
    } catch (e) {
      // nothing half made: a failed first booking removes the new interview
      await actor.db.delete(interviews).where(eq(interviews.id, id));
      throw e;
    }
  } else {
    await enqueueMessage(
      input.type === "assignment" || input.type === "case_study" ? "task" : "invite",
      id,
    );
  }
  return getInterview(actor, id);
}

/* ------------------------------------------------------------- placement */

export interface PlaceOpts {
  by: "staff" | "candidate";
  override?: boolean;
  dryRun?: boolean;
  /** recording consent decision (candidate flow); undefined keeps what is stored */
  recording?: { consentId: string | null };
}
const lockKey = (k: string) => sql`select pg_advisory_xact_lock(hashtextextended(${k}, 0))`;

const REASONS: Record<string, string> = {
  outside_hours: "is outside working hours",
  busy: "is already busy then",
  buffer: "does not leave the buffer between meetings",
  day_limit: "has reached the daily interview limit",
  week_limit: "has reached the weekly interview limit",
};

/** Candidate-facing changes are refused once the application is rejected, withdrawn or hired. */
export async function assertApplicationOpen(db: Db, applicationId: string) {
  const [ap] = await db
    .select({ status: applications.status })
    .from(applications)
    .where(eq(applications.id, applicationId));
  if (!ap || ap.status !== "active")
    throw E.conflict(
      "This application is closed, so interviews can no longer be booked or changed",
    );
}

export async function placeInterview(
  actor: Actor,
  interviewId: string,
  startMs: number,
  opts: PlaceOpts,
) {
  const db = actor.db;
  const [iv0] = await db.select().from(interviews).where(eq(interviews.id, interviewId));
  if (!iv0) throw E.notFound("No such interview");
  if (iv0.status === "cancelled" || iv0.status === "completed")
    throw E.conflict(`This interview is ${iv0.status}`);
  const now = Date.now();
  const end = startMs + iv0.durationMin * MIN;
  if (startMs < now + (opts.by === "candidate" ? MIN_NOTICE_MINUTES * MIN : 0))
    throw E.invalid(
      opts.by === "candidate"
        ? "That time is too soon. Pick a later slot."
        : "That time is in the past",
    );
  const meta = ((iv0.externalMeta as { request?: { pool?: string[]; poolSize?: number } } | null)
    ?.request ?? {}) as { pool?: string[]; poolSize?: number };
  const parts0 = await db
    .select()
    .from(interviewParticipants)
    .where(eq(interviewParticipants.interviewId, iv0.id));
  const required = parts0.filter((p) => !p.fromPool);
  const poolIds = (meta.pool ?? []).filter((p) => !required.some((r) => r.userId === p));
  const ids = [...required.map((p) => p.userId), ...poolIds];
  if (!ids.length) throw E.invalid("This interview has no interviewers yet");

  const warnings: string[] = [];
  const window = { from: startMs - DAY, to: end + DAY };
  const people = await loadPeople(db, actor.workspaceId, ids, window, {
    excludeInterviewId: iv0.id,
    warnings,
  });
  if (
    opts.by === "candidate" &&
    people.some((p) => p.availabilityUnknown && required.some((r) => r.userId === p.id))
  )
    throw Object.assign(
      E.conflict("That time cannot be confirmed right now. Please try again soon."),
      {
        details: { code: "availability_unknown" },
      },
    );
  const choose = (list: Person[]) => {
    const need = Math.max(1, meta.poolSize ?? 1);
    if (!poolIds.length) return [] as Person[];
    const unknownIds = new Set(
      opts.by === "candidate" ? people.filter((p) => p.availabilityUnknown).map((p) => p.id) : [],
    );
    const free = list.filter(
      (p) => poolIds.includes(p.id) && !unknownIds.has(p.id) && isFree(p, startMs, end),
    );
    if (free.length < need) return null;
    const wk = (p: Person) => p.interviews.length;
    return [...free]
      .sort(
        (a, b) =>
          wk(a) - wk(b) ||
          (a.lastAssignedAt ?? 0) - (b.lastAssignedAt ?? 0) ||
          a.id.localeCompare(b.id),
      )
      .slice(0, need);
  };
  const check = (list: Person[]) => {
    const problems: string[] = [];
    for (const r of required) {
      const p = list.find((x) => x.id === r.userId);
      if (!p) continue;
      const reason = conflictReason(p, startMs, end);
      if (!reason) continue;
      const hard = reason === "busy" || !opts.override;
      if (hard)
        problems.push(`${(p as { name?: string }).name || "An interviewer"} ${REASONS[reason]}`);
    }
    return problems;
  };
  const problems = check(people);
  const picked = choose(people);
  if (!picked) problems.push("Nobody in the interviewer pool is free then");
  if (problems.length)
    throw Object.assign(E.conflict(problems[0]), {
      details: { problems, code: "slot_unavailable" },
    });
  if (opts.dryRun)
    return {
      dry_run: true,
      ok: true,
      starts_at: new Date(startMs).toISOString(),
      ends_at: new Date(end).toISOString(),
      user_ids: [...required.map((r) => r.userId), ...(picked ?? []).map((p) => p.id)],
      warnings,
    };

  const prev = {
    status: iv0.status,
    startsAt: iv0.startsAt,
    endsAt: iv0.endsAt,
    version: iv0.version,
    rescheduleCount: iv0.rescheduleCount,
    recordingEnabled: iv0.recordingEnabled,
    recordingConsentId: iv0.recordingConsentId,
    scheduleTokenExpiresAt: iv0.scheduleTokenExpiresAt,
    remindersSent: iv0.remindersSent,
    meetingUrl: iv0.meetingUrl,
  };
  const wasBooked = iv0.status === "scheduled" || iv0.status === "no_show";
  const addedPool: string[] = [];

  await db.transaction(async (tx) => {
    const t = tx as unknown as Db;
    // lock every person and the candidate in a fixed order so two bookings cannot deadlock or both win
    for (const k of [...ids, `cand:${iv0.candidateId}`].sort()) await tx.execute(lockKey(k));
    const fresh = await loadPeople(t, actor.workspaceId, ids, window, {
      excludeInterviewId: iv0.id,
      calendars: false,
    });
    for (const f of fresh) f.busy = people.find((p) => p.id === f.id)?.busy ?? [];
    const again = check(fresh);
    const pick = choose(fresh);
    if (!pick || again.length)
      throw Object.assign(E.conflict(again[0] ?? "Nobody in the interviewer pool is free then"), {
        details: { problems: again, code: "slot_unavailable" },
      });
    const mine = await tx.execute<{ n: number }>(
      sql`select count(*)::int n from interviews where candidate_id = ${iv0.candidateId} and id <> ${iv0.id} and status = 'scheduled'
          and starts_at < ${new Date(end).toISOString()}::timestamptz and ends_at > ${new Date(startMs).toISOString()}::timestamptz`,
    );
    if (mine[0].n > 0) throw E.conflict("The candidate already has another interview at that time");
    // re-read under the lock so two concurrent reschedules cannot both count from the same number
    const [cur] = await tx.select().from(interviews).where(eq(interviews.id, iv0.id));
    if (!cur || cur.status === "cancelled" || cur.status === "completed")
      throw E.conflict(`This interview is ${cur?.status ?? "gone"}`);
    if (opts.by === "candidate") await assertApplicationOpen(t, cur.applicationId);
    const rec = opts.recording;
    await tx
      .update(interviews)
      .set({
        status: "scheduled",
        startsAt: new Date(startMs),
        endsAt: new Date(end),
        version: cur.version + 1,
        rescheduleCount: wasBooked ? cur.rescheduleCount + 1 : cur.rescheduleCount,
        scheduleTokenExpiresAt: iv0.scheduleTokenHash ? new Date(end + DAY) : null,
        remindersSent: {},
        cancelReason: null,
        cancelledBy: null,
        ...(rec ? { recordingEnabled: !!rec.consentId, recordingConsentId: rec.consentId } : {}),
      })
      .where(eq(interviews.id, iv0.id));
    await tx
      .delete(interviewParticipants)
      .where(
        and(
          eq(interviewParticipants.interviewId, iv0.id),
          eq(interviewParticipants.fromPool, true),
        ),
      );
    for (const p of pick) {
      addedPool.push(p.id);
      await tx.insert(interviewParticipants).values({
        workspaceId: actor.workspaceId,
        interviewId: iv0.id,
        userId: p.id,
        role: "panelist",
        fromPool: true,
      });
      await tx
        .insert(interviewerLoad)
        .values({
          workspaceId: actor.workspaceId,
          userId: p.id,
          workingHours: p.workingHours,
          lastAssignedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: [interviewerLoad.workspaceId, interviewerLoad.userId],
          set: { lastAssignedAt: new Date() },
        });
    }
    // an assigned interviewer may open the candidate (Interviewer scope is "assigned applications")
    for (const uid of [...required.map((r) => r.userId), ...pick.map((p) => p.id)])
      await tx
        .insert(applicationAssignments)
        .values({
          workspaceId: actor.workspaceId,
          applicationId: iv0.applicationId,
          userId: uid,
          role: "interviewer",
        })
        .onConflictDoNothing();
  });

  // provider sync (outside the transaction)
  const revert = async () => {
    await db.update(interviews).set(prev).where(eq(interviews.id, iv0.id));
    await db
      .delete(interviewParticipants)
      .where(
        and(
          eq(interviewParticipants.interviewId, iv0.id),
          eq(interviewParticipants.fromPool, true),
        ),
      );
  };
  try {
    await syncProvider(actor, iv0.id, { first: !iv0.externalEventId });
  } catch (e) {
    await revert();
    const msg =
      e instanceof CalendarError
        ? e.message
        : "The calendar could not be updated. Nothing was changed. Try again in a moment.";
    log.warn("interviews: provider sync failed", { interview: iv0.id, error: String(e) });
    throw new AtsError(502, "calendar_failed", msg);
  }

  const [iv] = await db.select().from(interviews).where(eq(interviews.id, iv0.id));
  const type = wasBooked ? "interview.rescheduled" : "interview.scheduled";
  await audit(
    actor,
    type,
    "interview",
    iv.id,
    { starts_at: iso(prev.startsAt) },
    { starts_at: iso(iv.startsAt), by: opts.by },
  );
  await timeline(actor, iv, wasBooked ? "interview_rescheduled" : "interview_scheduled", {
    starts_at: iso(iv.startsAt),
    type: iv.type,
    round: iv.round,
  });
  await fire(actor, type, {
    interview_id: iv.id,
    application_id: iv.applicationId,
    candidate_id: iv.candidateId,
    job_id: iv.jobId,
    type: iv.type,
    round: iv.round,
    starts_at: iso(iv.startsAt),
    ends_at: iso(iv.endsAt),
    provider: iv.provider,
  });
  await enqueueMessage(wasBooked ? "rescheduled" : "confirmation", iv.id);
  return { dry_run: false, ok: true, warnings, interview: (await shapeInterviews(actor, [iv]))[0] };
}

/** Creates or updates the provider event for a scheduled interview and stores the link. */
async function syncProvider(actor: Actor, interviewId: string, o: { first: boolean }) {
  const db = actor.db;
  const [iv] = await db.select().from(interviews).where(eq(interviews.id, interviewId));
  if (!iv.startsAt || !iv.endsAt) return;
  const parts = await db
    .select({
      userId: interviewParticipants.userId,
      role: interviewParticipants.role,
      email: users.email,
      name: users.name,
    })
    .from(interviewParticipants)
    .innerJoin(users, eq(users.id, interviewParticipants.userId))
    .where(eq(interviewParticipants.interviewId, iv.id));
  const lead = parts.find((p) => p.role === "lead") ?? parts[0];
  const [leadLoad] = lead
    ? await db
        .select()
        .from(interviewerLoad)
        .where(
          and(
            eq(interviewerLoad.workspaceId, iv.workspaceId),
            eq(interviewerLoad.userId, lead.userId),
          ),
        )
    : [];
  const provider = await calendarProvider(db, iv.workspaceId, iv.provider as ProviderId);
  const [cand] = await db
    .select({ name: candidates.fullName })
    .from(candidates)
    .where(eq(candidates.id, iv.candidateId));
  const [job] = await db.select({ title: jobs.title }).from(jobs).where(eq(jobs.id, iv.jobId));
  const organizer = organizerFor(
    iv.provider as ProviderId,
    leadLoad?.calendarEmail ?? lead?.email ?? null,
  );
  const subject =
    iv.title ||
    `${job?.title ?? "Interview"}: ${(await storedAlias(db, iv.candidateId)) ?? cand?.name ?? "Candidate"} (round ${iv.round})`;
  const attendees = parts.map((p) => ({ email: p.email, name: p.name }));
  const online = ONLINE_TYPES.includes(iv.type as InterviewType) || iv.provider !== "manual";
  const meta = (iv.externalMeta ?? {}) as Record<string, unknown>;
  if (o.first || !iv.externalEventId) {
    const r = await provider.createEvent({
      organizer,
      subject,
      start: iv.startsAt,
      end: iv.endsAt,
      timezone: iv.timezone,
      attendees,
      location: iv.location ?? undefined,
      online: online && iv.provider !== "manual",
      idempotencyKey: `${iv.id}:create`,
      manualUrl: iv.meetingUrl ?? undefined,
      recording: iv.recordingEnabled,
    });
    await db
      .update(interviews)
      .set({
        externalEventId: r.externalId,
        meetingUrl: r.meetingUrl ?? iv.meetingUrl,
        // provider_meeting_url: only a link the provider generated is trusted when fetching a transcript later
        externalMeta: {
          ...meta,
          organizer,
          link_pending: !!r.pending,
          ...(iv.provider !== "manual" && r.meetingUrl
            ? { provider_meeting_url: r.meetingUrl }
            : {}),
        },
      })
      .where(eq(interviews.id, iv.id));
  } else {
    const org = (meta.organizer as string | undefined) ?? organizer;
    const r = await provider.updateEvent(
      { externalId: iv.externalEventId, organizer: org },
      {
        subject,
        start: iv.startsAt,
        end: iv.endsAt,
        timezone: iv.timezone,
        attendees,
        location: iv.location ?? undefined,
      },
    );
    await db
      .update(interviews)
      .set({
        meetingUrl: r.meetingUrl ?? iv.meetingUrl,
        ...(iv.provider !== "manual" && r.meetingUrl
          ? { externalMeta: { ...meta, provider_meeting_url: r.meetingUrl } }
          : {}),
      })
      .where(eq(interviews.id, iv.id));
  }
}

/* ------------------------------------------------- staff reschedule/cancel */

export const BookInput = z.object({
  starts_at: z.string().datetime({ offset: true }),
  override: z.boolean().default(false),
  dry_run: z.boolean().default(false),
});

export async function bookInterview(actor: Actor, id: string, raw: z.input<typeof BookInput>) {
  need(actor, "interviews.manage");
  const input = BookInput.parse(raw);
  const iv = await loadInterview(actor, id);
  const start = new Date(input.starts_at).getTime();
  if (iv.status === "scheduled" && iv.startsAt?.getTime() === start)
    return {
      dry_run: false,
      ok: true,
      idempotent_replay: true,
      interview: (await shapeInterviews(actor, [iv]))[0],
    };
  return placeInterview(actor, iv.id, start, {
    by: "staff",
    override: input.override && has(actor, "magnet_admin", "recruiter"),
    dryRun: input.dry_run,
  });
}

export async function cancelInterview(
  actor: Actor | null,
  db: Db,
  workspaceId: string,
  id: string,
  o: {
    reason?: string;
    by: "staff" | "candidate";
    dryRun?: boolean;
    actor?: Actor;
    /** already loaded by the caller (closing an application) */
    row?: IvRow;
    /** no message to the candidate: the human-approved close message is the only one that goes out */
    silent?: boolean;
  },
) {
  const a = o.actor ?? actor ?? candidateActor(db, workspaceId);
  const iv =
    o.row ??
    (actor
      ? await loadInterview(actor, id)
      : (await db.select().from(interviews).where(eq(interviews.id, id)))[0]);
  if (!iv) throw E.notFound("No such interview");
  if (iv.status === "cancelled")
    return {
      dry_run: false,
      ok: true,
      idempotent_replay: true,
      interview: (await shapeInterviews(a, [iv]))[0],
    };
  if (iv.status === "completed") throw E.conflict("This interview is already done");
  if (o.dryRun) return { dry_run: true, would: "cancel the interview and its calendar event" };
  await db
    .update(interviews)
    .set({
      status: "cancelled",
      cancelReason: o.reason ?? null,
      cancelledBy: o.by,
      version: iv.version + 1,
    })
    .where(eq(interviews.id, iv.id));
  let syncFailed = false;
  if (iv.externalEventId && iv.provider !== "manual") {
    try {
      const p = await calendarProvider(db, iv.workspaceId, iv.provider as ProviderId);
      const org = ((iv.externalMeta ?? {}) as { organizer?: string }).organizer ?? "";
      await p.cancelEvent({ externalId: iv.externalEventId, organizer: org }, o.reason);
    } catch (e) {
      syncFailed = true;
      log.warn("interviews: provider cancel failed", { interview: iv.id, error: String(e) });
      await db
        .update(interviews)
        .set({ externalMeta: { ...((iv.externalMeta ?? {}) as object), cancel_pending: true } })
        .where(eq(interviews.id, iv.id));
    }
  }
  const [after] = await db.select().from(interviews).where(eq(interviews.id, iv.id));
  await audit(
    a,
    "interview.cancelled",
    "interview",
    iv.id,
    { status: iv.status },
    { by: o.by, reason: o.reason, sync_failed: syncFailed },
  );
  await timeline(a, after, "interview_cancelled", { by: o.by, reason: o.reason });
  await fire(a, "interview.cancelled", {
    interview_id: iv.id,
    application_id: iv.applicationId,
    candidate_id: iv.candidateId,
    job_id: iv.jobId,
    by: o.by,
  });
  if (!o.silent && (iv.startsAt || iv.status === "requested"))
    await enqueueMessage("cancelled", iv.id);
  return {
    dry_run: false,
    ok: true,
    sync_failed: syncFailed,
    interview: (await shapeInterviews(a, [after]))[0],
  };
}

export async function cancelByStaff(
  actor: Actor,
  id: string,
  input: { reason?: string; dry_run?: boolean },
) {
  need(actor, "interviews.manage");
  return cancelInterview(actor, actor.db, actor.workspaceId, id, {
    reason: input.reason,
    by: "staff",
    dryRun: input.dry_run,
  });
}

export async function completeInterview(
  actor: Actor,
  id: string,
  input: { dry_run?: boolean } = {},
) {
  need(actor, "interviews.manage");
  const iv = await loadInterview(actor, id);
  if (iv.status === "completed") return { ok: true, idempotent_replay: true };
  if (iv.status !== "scheduled") throw E.conflict(`This interview is ${iv.status}`);
  if (input.dry_run) return { dry_run: true, would: "mark the interview done" };
  await markCompleted(actor, iv);
  return { ok: true, dry_run: false };
}
/** Used by the Done button and when a participant submits a scorecard after the end time. */
export async function markCompleted(actor: Actor, iv: IvRow) {
  await actor.db
    .update(interviews)
    .set({ status: "completed", version: iv.version + 1 })
    .where(and(eq(interviews.id, iv.id), eq(interviews.status, "scheduled")));
  await audit(actor, "interview.completed", "interview", iv.id);
  await timeline(actor, iv, "interview_completed", { type: iv.type, round: iv.round });
  await fire(actor, "interview.completed", {
    interview_id: iv.id,
    application_id: iv.applicationId,
    candidate_id: iv.candidateId,
    job_id: iv.jobId,
    type: iv.type,
    round: iv.round,
  });
}

export const NoShowInput = z.object({
  who: z.enum(["candidate", "interviewer"]).default("candidate"),
  note: z.string().trim().max(500).optional(),
  follow_up: z.boolean().default(true),
  dry_run: z.boolean().default(false),
});
export async function markNoShow(actor: Actor, id: string, raw: z.input<typeof NoShowInput>) {
  need(actor, "interviews.manage");
  const input = NoShowInput.parse(raw);
  const iv = await loadInterview(actor, id);
  if (iv.status === "no_show") return { ok: true, idempotent_replay: true };
  if (iv.status !== "scheduled") throw E.conflict("Only a scheduled interview can be a no show");
  if (input.dry_run)
    return {
      dry_run: true,
      would: `mark ${input.who} as a no show${input.follow_up ? " and send a follow up with a new link" : ""}`,
    };
  await actor.db
    .update(interviews)
    .set({
      status: "no_show",
      version: iv.version + 1,
      // keep the link working for a new booking
      scheduleTokenExpiresAt: new Date(Date.now() + 14 * DAY),
    })
    .where(eq(interviews.id, iv.id));
  await actor.db
    .insert(noShows)
    .values({
      workspaceId: actor.workspaceId,
      interviewId: iv.id,
      candidateId: iv.candidateId,
      who: input.who,
      note: input.note,
      markedBy: actor.userId,
    })
    .onConflictDoNothing();
  await audit(actor, "interview.no_show", "interview", iv.id, undefined, { who: input.who });
  await timeline(actor, iv, "interview_no_show", { who: input.who });
  await fire(actor, "interview.no_show", {
    interview_id: iv.id,
    application_id: iv.applicationId,
    candidate_id: iv.candidateId,
    job_id: iv.jobId,
    who: input.who,
  });
  if (input.who === "candidate" && input.follow_up) {
    if (!iv.scheduleTokenEnc) {
      const t = mintToken(iv.id);
      await actor.db
        .update(interviews)
        .set({ scheduleTokenHash: t.hash, scheduleTokenEnc: t.enc })
        .where(eq(interviews.id, iv.id));
    }
    await enqueueMessage("no_show_followup", iv.id, `${iv.id}:no_show_followup`);
    await actor.db
      .update(noShows)
      .set({ followUpSentAt: new Date() })
      .where(eq(noShows.interviewId, iv.id));
  }
  return { ok: true, dry_run: false };
}

export async function resendLink(actor: Actor, id: string) {
  need(actor, "interviews.manage");
  const iv = await loadInterview(actor, id);
  if (!iv.scheduleTokenEnc) throw E.conflict("This interview has no self-schedule link");
  if (iv.status === "cancelled") throw E.conflict("This interview is cancelled");
  await actor.db
    .update(interviews)
    .set({
      scheduleTokenExpiresAt: new Date(Math.max(Date.now(), iv.endsAt?.getTime() ?? 0) + 14 * DAY),
    })
    .where(eq(interviews.id, iv.id));
  await enqueueMessage(iv.status === "scheduled" ? "confirmation" : "invite", iv.id);
  await audit(actor, "interview.link_resent", "interview", iv.id);
  return { ok: true, schedule_link: scheduleLink(openToken(iv.scheduleTokenEnc, iv.id)!) };
}

/**
 * An application was rejected, withdrawn or hired: its open interviews go away. The candidate is not messaged from here; the only
 * message is the human-approved one chosen when the application was closed.
 */
export async function cancelOpenInterviewsFor(
  actor: Actor,
  applicationId: string,
  why: "rejected" | "withdrawn" | "hired",
) {
  const rows = await actor.db
    .select()
    .from(interviews)
    .where(
      and(
        eq(interviews.applicationId, applicationId),
        eq(interviews.workspaceId, actor.workspaceId),
        inArray(interviews.status, ["requested", "scheduled", "no_show"]),
      ),
    );
  const now = Date.now();
  let cancelled = 0;
  for (const iv of rows) {
    // an interview that already took place stays on the record
    if (iv.status === "scheduled" && iv.endsAt && iv.endsAt.getTime() < now) continue;
    try {
      await cancelInterview(null, actor.db, actor.workspaceId, iv.id, {
        by: "staff",
        reason: `Application ${why}`,
        actor,
        row: iv,
        silent: true,
      });
      cancelled++;
    } catch (e) {
      log.warn("interviews: could not cancel on close", { interview: iv.id, error: String(e) });
    }
  }
  return cancelled;
}
