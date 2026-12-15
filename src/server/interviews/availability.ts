/** Interviewer settings: time zone, working hours, buffers, load limits, which calendar to read. Everyone edits their own; coordinators and up edit anyone's. */
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { audit, E, has, need, type Actor } from "../ats/ctx";
import { interviewerLoad, users } from "../db/schema";
import { DEFAULT_TZ, isValidTimeZone } from "../calendar/tz";
import { DEFAULT_WORKING_HOURS, parseWorkingHours } from "./slots";

const hhmm = z.string().regex(/^\d{1,2}:\d{2}$/);
const day = z.array(z.tuple([hhmm, hhmm])).max(4);
export const AvailabilityInput = z.object({
  timezone: z.string().default(DEFAULT_TZ),
  working_hours: z
    .object({ mon: day, tue: day, wed: day, thu: day, fri: day, sat: day, sun: day })
    .partial(),
  buffer_before_min: z.number().int().min(0).max(120).default(0),
  buffer_after_min: z.number().int().min(0).max(120).default(15),
  max_per_day: z.number().int().min(1).max(20).default(4),
  max_per_week: z.number().int().min(1).max(60).default(15),
  calendar_provider: z.enum(["none", "microsoft", "google"]).default("none"),
  calendar_email: z.string().email().nullable().optional(),
  dry_run: z.boolean().default(false),
});

const shape = (
  r: typeof interviewerLoad.$inferSelect | undefined,
  u: { id: string; name: string; email: string },
) => ({
  user_id: u.id,
  name: u.name,
  timezone: r?.timezone ?? DEFAULT_TZ,
  working_hours: r ? parseWorkingHours(r.workingHours) : DEFAULT_WORKING_HOURS,
  buffer_before_min: r?.bufferBeforeMin ?? 0,
  buffer_after_min: r?.bufferAfterMin ?? 15,
  max_per_day: r?.maxPerDay ?? 4,
  max_per_week: r?.maxPerWeek ?? 15,
  calendar_provider: r?.calendarProvider ?? "none",
  calendar_email: r?.calendarEmail ?? null,
  configured: !!r,
});

export async function getAvailability(actor: Actor, userId?: string) {
  need(actor, "interviews.view");
  const id = userId ?? actor.userId;
  if (!id) throw E.forbidden();
  if (
    id !== actor.userId &&
    !has(actor, "magnet_admin", "recruiter", "coordinator", "hiring_manager")
  )
    throw E.forbidden();
  const [u] = await actor.db.select().from(users).where(eq(users.id, id));
  if (!u) throw E.notFound("No such person");
  const [r] = await actor.db
    .select()
    .from(interviewerLoad)
    .where(and(eq(interviewerLoad.workspaceId, actor.workspaceId), eq(interviewerLoad.userId, id)));
  return shape(r, u);
}

export async function saveAvailability(
  actor: Actor,
  userId: string | undefined,
  raw: z.input<typeof AvailabilityInput>,
) {
  need(actor, "interviews.view");
  const input = AvailabilityInput.parse(raw);
  const id = userId ?? actor.userId;
  if (!id) throw E.forbidden();
  if (id !== actor.userId && !has(actor, "magnet_admin", "recruiter", "coordinator"))
    throw E.forbidden();
  if (!isValidTimeZone(input.timezone)) throw E.invalid("Unknown time zone");
  for (const ws of Object.values(input.working_hours))
    for (const [a, b] of ws ?? [])
      if (a >= b && a.padStart(5, "0") >= b.padStart(5, "0"))
        throw E.invalid("A working window must end after it starts");
  if (input.dry_run) return { dry_run: true, would: "save working hours and limits" };
  const values = {
    timezone: input.timezone,
    workingHours: input.working_hours,
    bufferBeforeMin: input.buffer_before_min,
    bufferAfterMin: input.buffer_after_min,
    maxPerDay: input.max_per_day,
    maxPerWeek: input.max_per_week,
    calendarProvider: input.calendar_provider,
    calendarEmail: input.calendar_email ?? null,
  };
  await actor.db
    .insert(interviewerLoad)
    .values({ workspaceId: actor.workspaceId, userId: id, ...values })
    .onConflictDoUpdate({
      target: [interviewerLoad.workspaceId, interviewerLoad.userId],
      set: values,
    });
  await audit(actor, "interviewer.availability_saved", "user", id, undefined, {
    timezone: input.timezone,
    calendar: input.calendar_provider,
  });
  return getAvailability(actor, id);
}

/** People who can sit on a panel, with this week's load. Staff roles only; Agency never. */
export async function listInterviewers(actor: Actor) {
  need(actor, "interviews.view");
  if (!has(actor, "magnet_admin", "recruiter", "coordinator", "hiring_manager", "viewer"))
    throw E.forbidden();
  const rows = await actor.db.execute<{
    id: string;
    name: string;
    email: string;
    roles: string[];
    week: number;
  }>(sql`
    select u.id, u.name, u.email, array_agg(distinct r.key) roles,
      (select count(*)::int from interview_participants ip join interviews iv on iv.id = ip.interview_id
         where ip.user_id = u.id and iv.status = 'scheduled'
           and iv.starts_at >= date_trunc('week', now()) and iv.starts_at < date_trunc('week', now()) + interval '7 days') week
    from users u join user_roles ur on ur.user_id = u.id and ur.workspace_id = ${actor.workspaceId}
    join roles r on r.id = ur.role_id
    where u.active and r.key in ('magnet_admin','recruiter','hiring_manager','interviewer','coordinator')
    group by u.id order by u.name`);
  const ids = rows.map((r) => r.id);
  const cfg = ids.length
    ? await actor.db
        .select()
        .from(interviewerLoad)
        .where(
          and(
            eq(interviewerLoad.workspaceId, actor.workspaceId),
            inArray(interviewerLoad.userId, ids),
          ),
        )
    : [];
  return rows.map((r) => ({
    user_id: r.id,
    name: r.name,
    roles: r.roles,
    interviews_this_week: r.week,
    max_per_week: cfg.find((c) => c.userId === r.id)?.maxPerWeek ?? 15,
    calendar_provider: cfg.find((c) => c.userId === r.id)?.calendarProvider ?? "none",
    configured: cfg.some((c) => c.userId === r.id),
  }));
}
