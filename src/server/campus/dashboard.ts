/* eslint-disable @typescript-eslint/no-explicit-any */
/** The live drive dashboard and the walk-in side (token queue, QR check-in) which reuses the Phase 3 walk-in drive. */
import { and, eq, sql } from "drizzle-orm";
import { E, audit, fire, need, type Actor } from "../ats/ctx";
import { campusStudents } from "../db/schema";
import { driveBoard, callNext, registerWalkIn } from "../interviews/drives";
import { addStudent, type StudentRow } from "./students";
import { emit } from "../webhooks/outbound";
import { loadDrive } from "./common";
import { syncScores } from "./results";

/** Copies check-ins and queue tokens from the Phase 3 walk-in drive onto the students, and tells subscribers about each new one. Safe to run any time. */
export async function syncCheckins(
  db: Actor["db"],
  campusDriveId: string,
  interviewDriveId: string | null,
) {
  if (!interviewDriveId) return 0;
  const r = await db.execute<{
    id: string;
    workspace_id: string;
    candidate_id: string;
    token: number | null;
  }>(sql`
    update campus_students s set checked_in_at = iv.checked_in_at, interview_id = iv.id
    from interviews iv
    where s.drive_id = ${campusDriveId} and iv.drive_id = ${interviewDriveId} and iv.application_id = s.application_id
      and iv.status <> 'cancelled' and iv.checked_in_at is not null and s.checked_in_at is null
    returning s.id, s.workspace_id, s.candidate_id, iv.queue_token as token`);
  for (const row of [...r].slice(0, 500))
    await emit(db, row.workspace_id, "campus.checked_in", {
      drive_id: campusDriveId,
      student_id: row.id,
      candidate_id: row.candidate_id,
      token: row.token,
      stage: "checked_in",
    }).catch(() => undefined);
  return [...r].length;
}

export async function liveDashboard(actor: Actor, driveId: string) {
  need(actor, "campus.view");
  const d = await loadDrive(actor, driveId);
  if (d.status === "testing") await syncScores(actor.db, d.id);
  await syncCheckins(actor.db, d.id, d.interviewDriveId);
  const byStatus = await actor.db.execute<{ status: string; n: number }>(
    sql`select status, count(*)::int n from campus_students where drive_id = ${d.id} group by 1`,
  );
  const counts: Record<string, number> = {};
  for (const r of byStatus) counts[r.status] = r.n;
  const [flags] = await actor.db.execute<Record<string, number>>(sql`
    select count(*)::int total,
      count(*) filter (where approved = false and late = false)::int pending_approval,
      count(*) filter (where late)::int late,
      count(*) filter (where checked_in_at is not null)::int checked_in,
      count(*) filter (where result_published_at is not null)::int results_published
    from campus_students where drive_id = ${d.id}`);
  const test = d.assessmentId
    ? (
        await actor.db.execute<Record<string, number>>(sql`
      select count(distinct i.application_id)::int invited,
        count(distinct t.id)::int started,
        count(distinct t.id) filter (where t.status = 'submitted')::int submitted
      from campus_students s
        join assessment_invites i on i.application_id = s.application_id and i.assessment_id = ${d.assessmentId} and i.status <> 'revoked'
        left join assessment_attempts t on t.invite_id = i.id
      where s.drive_id = ${d.id}`)
      )[0]
    : null;
  const branches = await actor.db.execute<{ branch: string | null; n: number }>(
    sql`select coalesce(branch, 'Not given') branch, count(*)::int n from campus_students where drive_id = ${d.id} group by 1 order by n desc limit 8`,
  );
  const perHour = await actor.db.execute<{ h: Date; n: number }>(sql`
    select date_trunc('hour', created_at) h, count(*)::int n from campus_students
    where drive_id = ${d.id} and created_at > now() - interval '24 hours' group by 1 order by 1`);
  let queue: unknown = null;
  if (d.interviewDriveId) {
    const b = await driveBoard(actor, d.interviewDriveId);
    queue = {
      ...b.counts,
      next_up: b.queue
        .filter((q) => q.checked_in_at && q.status === "scheduled" && !q.called)
        .slice(0, 5)
        .map((q) => ({ token: q.token, name: q.name })),
    };
  }
  return {
    drive: { id: d.id, name: d.name, status: d.status },
    totals: {
      registered: flags.total,
      pending_approval: flags.pending_approval,
      late: flags.late,
      checked_in: flags.checked_in,
      results_published: flags.results_published,
    },
    by_status: counts,
    test,
    queue,
    branches: [...branches],
    registrations_per_hour: [...perHour].map((r) => ({
      hour: new Date(r.h).toISOString(),
      n: r.n,
    })),
    as_of: new Date().toISOString(),
  };
}

/**
 * A walk-in on the day: a registered student, or a new person typed in at the desk. They get a place in the Phase 3 queue (a token) and a slot.
 * It reuses registerWalkIn, so a repeat gives back the same token.
 */
export async function walkInStudent(
  actor: Actor,
  driveId: string,
  input: { student_id?: string; student?: StudentRow },
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "campus.manage");
  need(actor, "interviews.manage");
  const d = await loadDrive(actor, driveId);
  if (!d.interviewDriveId) throw E.conflict("Set up walk-in check-in for this drive first");
  if (!d.jobId) throw E.conflict("Link a job to this drive first: the queue works on applications");
  if (opts.dryRun)
    return { dry_run: true, would: "register the student in the walk-in queue and give a token" };
  let studentId = input.student_id;
  let applicationId: string | null = null;
  if (!studentId) {
    if (!input.student) throw E.invalid("Give a student id or the student's details");
    const r: any = await addStudent(actor, d.id, input.student);
    studentId = r.student_id;
    applicationId = r.application_id;
  }
  const [s] = await actor.db
    .select()
    .from(campusStudents)
    .where(and(eq(campusStudents.id, studentId!), eq(campusStudents.driveId, d.id)));
  if (!s) throw E.notFound("No such student in this drive");
  applicationId = applicationId ?? s.applicationId;
  if (!applicationId) throw E.conflict("This student has no application yet");
  const w: any = await registerWalkIn(actor, d.interviewDriveId, applicationId);
  await actor.db
    .update(campusStudents)
    .set({ interviewId: w.interview_id })
    .where(eq(campusStudents.id, s.id));
  await audit(actor, "campus.walk_in", "campus_student", s.id, undefined, { token: w.queue_token });
  await fire(actor, "campus.checked_in", {
    drive_id: d.id,
    student_id: s.id,
    token: w.queue_token,
    stage: "queued",
  });
  return { dry_run: false, student_id: s.id, queue_token: w.queue_token };
}

/** Calls the next checked-in person to a panel (Phase 3 queue). */
export async function callNextStudent(actor: Actor, driveId: string, userIds: string[]) {
  need(actor, "campus.manage");
  const d = await loadDrive(actor, driveId);
  if (!d.interviewDriveId) throw E.conflict("Set up walk-in check-in for this drive first");
  return callNext(actor, d.interviewDriveId, userIds);
}
