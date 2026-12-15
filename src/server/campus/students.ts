/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Students of a campus drive. One path enrols everyone (the public registration form, the TPO's uploaded list, staff): it finds the person by
 * e-mail or phone first, so a duplicate never makes a second candidate or a second application, then adds the student to the drive once.
 */
import { and, asc, count, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import { parseIn } from "../offers/parse";
import { AtsError, E, audit, fire, need, type Actor } from "../ats/ctx";
import { createCandidate, findDuplicates } from "../ats/candidates";
import { addApplication } from "../ats/applications";
import { aadCandidate, decField } from "../ats/pii";
import { applications, campusDrives, campusStudents, candidates, consents } from "../db/schema";
import type { Db } from "../db/client";
import { maskIdentityRows, notBlindedSql } from "../screening/blind";
import {
  STATUS_LABEL,
  campusSystemActor,
  iso,
  loadDrive,
  refOf,
  RESULT_STATUSES,
  type StudentStatus,
} from "./common";

export const StudentRow = z.object({
  name: z.string().trim().min(2).max(160),
  email: z.string().trim().email().max(200),
  phone: z
    .string()
    .trim()
    .regex(/^\+?[\d][\d\s()-]{6,20}$/, "Enter a phone number")
    .optional(),
  roll_no: z.string().trim().max(40).optional(),
  branch: z.string().trim().max(80).optional(),
  grad_year: z.number().int().min(2000).max(2100).optional(),
  cgpa: z.number().min(0).max(10).optional(),
});
export type StudentRow = z.input<typeof StudentRow>;

export interface EnrolOpts {
  source: "form" | "tpo_upload" | "staff" | "walk_in";
  approved: boolean;
  late?: boolean;
  whatsappOk?: boolean;
  consentChannel?: string;
  label: string;
  /**
   * Staff only. Without it a person who is already a candidate (any source) is NEVER linked, never gets consent rows and is not
   * described to the caller: the answer is `already_registered`. Public forms and TPO lists must not set it.
   */
  linkExisting?: boolean;
}
export interface EnrolResult {
  student_id: string | null;
  candidate_id: string | null;
  application_id: string | null;
  /** the student was already in this drive: nothing was added */
  duplicate: boolean;
  new_candidate: boolean;
  /** the phone number belongs to another record than the e-mail: a person may want to merge them */
  phone_elsewhere: boolean;
}

type DriveRow = typeof campusDrives.$inferSelect;

export async function enrolStudent(
  db: Db,
  drive: DriveRow,
  rawRow: StudentRow,
  opts: EnrolOpts,
): Promise<EnrolResult> {
  const row = parseIn(StudentRow, rawRow);
  const sys = campusSystemActor(db, drive.workspaceId, opts.label);
  const find = async () => {
    const d = (await findDuplicates(sys, { email: row.email, phone: row.phone })) as any[];
    const byEmail = d.find((x) => x.candidate_id && x.matched_on.includes("email"));
    const hit = byEmail ?? d.find((x) => x.candidate_id);
    return {
      id: (hit?.candidate_id as string | undefined) ?? null,
      phoneElsewhere:
        !!byEmail && d.some((x) => x.candidate_id && x.candidate_id !== byEmail.candidate_id),
    };
  };
  let found = await find();
  let newCandidate = false;
  if (!found.id) {
    try {
      const r = await createCandidate(sys, {
        fullName: row.name,
        email: row.email,
        phone: row.phone,
        sourceKey: "campus",
        consent: {
          purpose: "processing",
          given: true,
          channel: opts.consentChannel ?? "campus_form",
        },
      });
      found = { id: (r.candidate as any).id, phoneElsewhere: false };
      newCandidate = true;
    } catch (e) {
      // two requests for the same person at once: the other one won, use that candidate
      if (e instanceof AtsError && e.code === "conflict") found = await find();
      if (!found.id) throw e;
    }
  }
  const candidateId = found.id!;
  if (!newCandidate) {
    // A match is somebody else's record until proven otherwise: the form cannot speak for them. No consent rows, no phone opt-in, no link,
    // and nothing in the answer says who the person is. A person already in THIS drive (their own retry) is the one thing we can confirm.
    const [mine] = await db
      .select({ id: campusStudents.id })
      .from(campusStudents)
      .where(
        and(eq(campusStudents.driveId, drive.id), eq(campusStudents.candidateId, candidateId)),
      );
    if (!opts.linkExisting)
      return {
        student_id: mine?.id ?? null,
        candidate_id: null,
        application_id: null,
        duplicate: true,
        new_candidate: false,
        phone_elsewhere: false,
      };
  }
  // consent from the form counts only for a candidate this call created
  if (newCandidate && opts.whatsappOk && row.phone)
    await db.insert(consents).values({
      workspaceId: drive.workspaceId,
      candidateId,
      purpose: "whatsapp",
      channel: opts.consentChannel ?? "campus_form",
      given: true,
      givenAt: new Date(),
      source: opts.label,
    });

  // already a student of this drive: idempotent
  const [again] = await db
    .select()
    .from(campusStudents)
    .where(and(eq(campusStudents.driveId, drive.id), eq(campusStudents.candidateId, candidateId)));
  if (again)
    return {
      student_id: again.id,
      candidate_id: candidateId,
      application_id: again.applicationId,
      duplicate: true,
      new_candidate: false,
      phone_elsewhere: found.phoneElsewhere,
    };

  let applicationId: string | null = null;
  if (drive.jobId) {
    const [app] = await db
      .select({ id: applications.id })
      .from(applications)
      .where(and(eq(applications.candidateId, candidateId), eq(applications.jobId, drive.jobId)));
    if (app) applicationId = app.id;
    else {
      try {
        const a = await addApplication(sys, {
          candidateId,
          jobId: drive.jobId,
          sourceKey: "campus",
          answers: [
            ...(row.roll_no ? [{ question: "Roll number", answer: row.roll_no }] : []),
            ...(row.branch ? [{ question: "Branch", answer: row.branch }] : []),
            ...(row.cgpa != null ? [{ question: "CGPA", answer: String(row.cgpa) }] : []),
          ],
        });
        applicationId = a.id;
      } catch (e) {
        if (!(e instanceof AtsError && e.code === "conflict")) throw e;
        const [app2] = await db
          .select({ id: applications.id })
          .from(applications)
          .where(
            and(eq(applications.candidateId, candidateId), eq(applications.jobId, drive.jobId)),
          );
        applicationId = app2?.id ?? null;
      }
    }
  }
  const [s] = await db
    .insert(campusStudents)
    .values({
      workspaceId: drive.workspaceId,
      driveId: drive.id,
      collegeId: drive.collegeId,
      candidateId,
      applicationId,
      displayName: newCandidate ? row.name : null,
      rollNo: row.roll_no,
      branch: row.branch,
      gradYear: row.grad_year,
      cgpa: row.cgpa != null ? String(row.cgpa) : null,
      status: opts.late ? "late" : "registered",
      source: opts.source,
      approved: opts.approved,
      late: !!opts.late,
    })
    .onConflictDoNothing()
    .returning();
  if (!s) {
    const [other] = await db
      .select()
      .from(campusStudents)
      .where(
        and(eq(campusStudents.driveId, drive.id), eq(campusStudents.candidateId, candidateId)),
      );
    return {
      student_id: other.id,
      candidate_id: candidateId,
      application_id: other.applicationId,
      duplicate: true,
      new_candidate: false,
      phone_elsewhere: found.phoneElsewhere,
    };
  }
  await audit(
    sys,
    opts.late ? "campus.student_late" : "campus.student_registered",
    "campus_student",
    s.id,
    undefined,
    {
      drive_id: drive.id,
      source: opts.source,
    },
  );
  await fire(sys, opts.late ? "campus.student_late" : "campus.student_registered", {
    drive_id: drive.id,
    college_id: drive.collegeId,
    student_id: s.id,
    candidate_id: candidateId,
    application_id: applicationId,
    source: opts.source,
  });
  return {
    student_id: s.id,
    candidate_id: candidateId,
    application_id: applicationId,
    duplicate: false,
    new_candidate: newCandidate,
    phone_elsewhere: found.phoneElsewhere,
  };
}

export const studentRef = refOf;

/** What a student looks like to staff: contact details only with the contact privilege. */
export async function listStudents(
  actor: Actor,
  driveId: string,
  f: { status?: string; q?: string; approved?: boolean; limit?: number; offset?: number } = {},
) {
  need(actor, "campus.view");
  const d = await loadDrive(actor, driveId);
  const where = [
    eq(campusStudents.driveId, d.id),
    f.status ? eq(campusStudents.status, f.status) : undefined,
    f.approved != null ? eq(campusStudents.approved, f.approved) : undefined,
    // a search must not confirm who a blinded candidate is, by name or by roll number
    f.q
      ? and(
          or(
            ilike(candidates.fullName, `%${f.q.replace(/[%_]/g, "")}%`),
            ilike(campusStudents.rollNo, `%${f.q.replace(/[%_]/g, "")}%`),
          ),
          notBlindedSql(actor, "candidates"),
        )
      : undefined,
  ].filter(Boolean) as any[];
  const rows = await actor.db
    .select({ s: campusStudents, c: candidates })
    .from(campusStudents)
    .innerJoin(candidates, eq(candidates.id, campusStudents.candidateId))
    .where(and(...where))
    .orderBy(asc(campusStudents.createdAt), asc(campusStudents.id))
    .limit(Math.min(f.limit ?? 200, 500))
    .offset(f.offset ?? 0);
  const [{ n }] = await actor.db
    .select({ n: count() })
    .from(campusStudents)
    .innerJoin(candidates, eq(candidates.id, campusStudents.candidateId))
    .where(and(...where));
  const contact = actor.roles.some((r) => ["magnet_admin", "recruiter", "coordinator"].includes(r));
  const shaped = await maskIdentityRows(
    actor.db,
    actor,
    rows,
    (r) => ({ candidateId: r.s.candidateId, applicationId: r.s.applicationId }),
    (r, alias) => ({ ...r, c: { ...r.c, fullName: alias }, masked: true }),
  );
  return {
    total: n,
    students: shaped.map((r) => ({
      id: r.s.id,
      candidate_id: r.s.candidateId,
      application_id: r.s.applicationId,
      name: r.c.fullName,
      email:
        contact && !(r as any).masked
          ? decField(r.c.emailEnc, aadCandidate(r.c.id, "email"))
          : null,
      roll_no: (r as any).masked ? null : r.s.rollNo,
      branch: r.s.branch,
      grad_year: r.s.gradYear,
      cgpa: r.s.cgpa == null ? null : Number(r.s.cgpa),
      status: r.s.status,
      status_label: STATUS_LABEL[r.s.status] ?? r.s.status,
      source: r.s.source,
      approved: r.s.approved,
      late: r.s.late,
      test_percent: r.s.testPercent == null ? null : Number(r.s.testPercent),
      result_status: r.s.resultStatus,
      result_published_at: iso(r.s.resultPublishedAt),
      checked_in_at: iso(r.s.checkedInAt),
      registered_at: iso(r.s.createdAt),
      reference: refOf(r.s.id),
    })),
  };
}

export const StaffStudentInput = StudentRow;
export async function addStudent(
  actor: Actor,
  driveId: string,
  row: StudentRow,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "campus.manage");
  const d = await loadDrive(actor, driveId);
  const parsed = parseIn(StudentRow, row);
  if (opts.dryRun) return { dry_run: true, would: `add ${parsed.name} to ${d.name}` };
  const r = await enrolStudent(actor.db, d, parsed, {
    source: "staff",
    approved: true,
    linkExisting: true,
    label: `${actor.label} (campus staff add)`,
  });
  return { dry_run: false, ...r };
}

/**
 * Approve students: the TPO's go-ahead when a drive asks for it, and staff's go-ahead for people who registered after the deadline (late).
 * Late students become normal registered students.
 */
export async function approveStudents(
  actor: Actor,
  driveId: string,
  input: { student_ids?: string[]; all_pending?: boolean; include_late?: boolean },
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "campus.manage");
  const d = await loadDrive(actor, driveId);
  return approveIn(actor.db, d, input, opts, actor.label, actor);
}

export async function approveIn(
  db: Db,
  d: DriveRow,
  input: { student_ids?: string[]; all_pending?: boolean; include_late?: boolean },
  opts: { dryRun?: boolean },
  label: string,
  actor?: Actor,
) {
  if (!input.student_ids?.length && !input.all_pending)
    throw E.invalid("Choose students or all pending");
  const base = [
    eq(campusStudents.driveId, d.id),
    input.student_ids?.length ? inArray(campusStudents.id, input.student_ids) : undefined,
  ].filter(Boolean) as any[];
  const rows = await db
    .select()
    .from(campusStudents)
    .where(and(...base));
  // a late student is only let in on purpose (include_late); "approve all pending" never lets late students in by accident
  const target = rows.filter(
    (s) =>
      s.status !== "withdrawn" &&
      (input.include_late ? !s.approved || s.late : !s.approved && !s.late),
  );
  if (opts.dryRun)
    return {
      dry_run: true,
      would_approve: target.length,
      of_them_late: target.filter((s) => s.late).length,
    };
  const ids = target.map((s) => s.id);
  if (ids.length)
    await db
      .update(campusStudents)
      .set({
        approved: true,
        status: sql`case when ${campusStudents.status} = 'late' then 'registered' else ${campusStudents.status} end`,
        late: false,
      })
      .where(inArray(campusStudents.id, ids));
  const sys = actor ?? campusSystemActor(db, d.workspaceId, label);
  await audit(sys, "campus.student_approved", "campus_drive", d.id, undefined, {
    count: ids.length,
    by: label,
  });
  await fire(sys, "campus.student_approved", { drive_id: d.id, count: ids.length });
  return { dry_run: false, approved: ids.length };
}

export async function withdrawStudent(
  actor: Actor,
  studentId: string,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "campus.manage");
  const [s] = await actor.db
    .select()
    .from(campusStudents)
    .where(
      and(eq(campusStudents.id, studentId), eq(campusStudents.workspaceId, actor.workspaceId)),
    );
  if (!s) throw E.notFound("No such student");
  if (opts.dryRun) return { dry_run: true, would: "mark the student as withdrawn" };
  await actor.db
    .update(campusStudents)
    .set({ status: "withdrawn" })
    .where(eq(campusStudents.id, s.id));
  await audit(actor, "campus.student_withdrawn", "campus_student", s.id);
  return { ok: true, dry_run: false };
}

/** A person's own decision for some students (before results are published); the bulk publish uses these. */
export async function setDecision(
  actor: Actor,
  driveId: string,
  input: { student_ids: string[]; result_status: (typeof RESULT_STATUSES)[number]; note?: string },
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "campus.manage");
  const d = await loadDrive(actor, driveId);
  if (!RESULT_STATUSES.includes(input.result_status))
    throw E.invalid("Choose shortlisted, waitlisted or not_selected");
  const rows = await actor.db
    .select({ id: campusStudents.id, published: campusStudents.resultPublishedAt })
    .from(campusStudents)
    .where(and(eq(campusStudents.driveId, d.id), inArray(campusStudents.id, input.student_ids)));
  const open = rows.filter((r) => !r.published);
  if (opts.dryRun)
    return { dry_run: true, would_set: open.length, already_published: rows.length - open.length };
  if (open.length)
    await actor.db
      .update(campusStudents)
      .set({ resultStatus: input.result_status, note: input.note ?? null })
      .where(
        inArray(
          campusStudents.id,
          open.map((r) => r.id),
        ),
      );
  await audit(actor, "campus.decision_set", "campus_drive", d.id, undefined, {
    count: open.length,
    result_status: input.result_status,
  });
  return { dry_run: false, set: open.length, already_published: rows.length - open.length };
}

export type { StudentStatus };
