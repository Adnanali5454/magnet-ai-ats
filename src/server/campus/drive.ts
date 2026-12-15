/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Campus drives (plan 7.16): one drive is one college, one job and a list of stages. The walk-in side (slots, QR check-in, token queue) is the
 * Phase 3 walk-in drive in src/server/interviews/drives.ts, linked here and not copied. The test is a Phase 3B assessment.
 */
import { randomBytes } from "node:crypto";
import { and, asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { parseIn } from "../offers/parse";
import { E, audit, fire, isUniqueViolation, need, patchOf, type Actor } from "../ats/ctx";
import { assessments, campusDrives, campusStages, colleges, jobs } from "../db/schema";
import { createDrive as createWalkInDrive } from "../interviews/drives";
import { appUrl } from "../env";
import {
  DEFAULT_STAGES,
  DRIVE_MODES,
  DRIVE_STATUSES,
  STAGE_KINDS,
  iso,
  loadCollege,
  loadDrive,
  slugify,
} from "./common";
import { closeTesting } from "./results";

const dt = z.string().datetime({ offset: true });
export const CampusDriveInput = z.object({
  college_id: z.string().uuid(),
  job_id: z.string().uuid().optional(),
  name: z.string().trim().min(3).max(160),
  mode: z.enum(DRIVE_MODES).default("on_campus"),
  venue: z.string().trim().max(300).optional(),
  timezone: z.string().default("Asia/Kolkata"),
  starts_at: dt.optional(),
  ends_at: dt.optional(),
  registration_opens_at: dt.optional(),
  registration_closes_at: dt.optional(),
  assessment_id: z.string().uuid().optional(),
  tpo_approval: z.boolean().default(false),
  capacity: z.number().int().min(1).max(20000).optional(),
  stages: z
    .array(z.object({ kind: z.enum(STAGE_KINDS), name: z.string().trim().min(2).max(80) }))
    .min(1)
    .max(10)
    .optional(),
});
export type CampusDriveInput = z.input<typeof CampusDriveInput>;
export const CampusDrivePatch = patchOf(CampusDriveInput.omit({ college_id: true, stages: true }));

export const micrositeLink = (slug: string) => `${appUrl()}/drive/${slug}`;

async function checkLinks(actor: Actor, i: { job_id?: string; assessment_id?: string }) {
  if (i.job_id) {
    const [j] = await actor.db
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(eq(jobs.id, i.job_id), eq(jobs.workspaceId, actor.workspaceId)));
    if (!j) throw E.invalid("That job does not exist");
  }
  if (i.assessment_id) {
    const [a] = await actor.db
      .select({ id: assessments.id })
      .from(assessments)
      .where(
        and(eq(assessments.id, i.assessment_id), eq(assessments.workspaceId, actor.workspaceId)),
      );
    if (!a) throw E.invalid("That test does not exist");
  }
}

const window = (i: { registration_opens_at?: string; registration_closes_at?: string }) => {
  if (
    i.registration_opens_at &&
    i.registration_closes_at &&
    new Date(i.registration_closes_at) <= new Date(i.registration_opens_at)
  )
    throw E.invalid("Registration must close after it opens");
};

export function driveView(
  d: typeof campusDrives.$inferSelect,
  college?: { name: string; tier: string } | null,
) {
  return {
    id: d.id,
    college_id: d.collegeId,
    college: college?.name ?? null,
    college_tier: college?.tier ?? null,
    job_id: d.jobId,
    name: d.name,
    slug: d.slug,
    mode: d.mode,
    status: d.status,
    venue: d.venue,
    timezone: d.timezone,
    starts_at: iso(d.startsAt),
    ends_at: iso(d.endsAt),
    registration_opens_at: iso(d.registrationOpensAt),
    registration_closes_at: iso(d.registrationClosesAt),
    assessment_id: d.assessmentId,
    interview_drive_id: d.interviewDriveId,
    tpo_approval: d.tpoApproval,
    capacity: d.capacity,
    microsite_published: d.micrositePublished,
    microsite_link: d.micrositePublished ? micrositeLink(d.slug) : null,
  };
}

export async function createCampusDrive(
  actor: Actor,
  raw: CampusDriveInput,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "campus.manage");
  const i = parseIn(CampusDriveInput, raw);
  const college = await loadCollege(actor, i.college_id);
  await checkLinks(actor, i);
  window(i);
  const stages = i.stages ?? DEFAULT_STAGES;
  if (opts.dryRun)
    return {
      dry_run: true,
      would: `create the drive ${i.name} for ${college.name} with ${stages.length} stages`,
    };
  for (let attempt = 0; attempt < 5; attempt++) {
    const slug = `${slugify(i.name)}-${randomBytes(2).toString("hex")}`;
    try {
      const d = await actor.db.transaction(async (tx) => {
        const [row] = await tx
          .insert(campusDrives)
          .values({
            workspaceId: actor.workspaceId,
            collegeId: college.id,
            jobId: i.job_id,
            name: i.name,
            slug,
            mode: i.mode,
            venue: i.venue,
            timezone: i.timezone,
            startsAt: i.starts_at ? new Date(i.starts_at) : null,
            endsAt: i.ends_at ? new Date(i.ends_at) : null,
            registrationOpensAt: i.registration_opens_at ? new Date(i.registration_opens_at) : null,
            registrationClosesAt: i.registration_closes_at
              ? new Date(i.registration_closes_at)
              : null,
            assessmentId: i.assessment_id,
            tpoApproval: i.tpo_approval,
            capacity: i.capacity,
            createdBy: actor.userId,
          })
          .returning();
        await tx.insert(campusStages).values(
          stages.map((s, n) => ({
            workspaceId: actor.workspaceId,
            driveId: row.id,
            position: n + 1,
            kind: s.kind,
            name: s.name,
            status: n === 0 ? "active" : "pending",
          })),
        );
        return row;
      });
      await audit(actor, "campus.drive_created", "campus_drive", d.id, undefined, {
        college: college.name,
        name: d.name,
      });
      await fire(actor, "campus.drive_created", {
        drive_id: d.id,
        college_id: college.id,
        job_id: d.jobId,
      });
      return driveView(d, college);
    } catch (e) {
      if (!isUniqueViolation(e, "campus_drives_slug_uq")) throw e;
    }
  }
  throw E.conflict("Could not make a unique link for this drive. Try another name.");
}

export async function updateCampusDrive(
  actor: Actor,
  id: string,
  raw: z.input<typeof CampusDrivePatch>,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "campus.manage");
  const before = await loadDrive(actor, id);
  const p = parseIn(CampusDrivePatch, raw);
  await checkLinks(actor, p);
  window({
    registration_opens_at: p.registration_opens_at ?? iso(before.registrationOpensAt) ?? undefined,
    registration_closes_at:
      p.registration_closes_at ?? iso(before.registrationClosesAt) ?? undefined,
  });
  if (opts.dryRun)
    return { dry_run: true, would: `change ${Object.keys(p).join(", ") || "nothing"}` };
  const [d] = await actor.db
    .update(campusDrives)
    .set({
      ...(p.job_id !== undefined && { jobId: p.job_id }),
      ...(p.name !== undefined && { name: p.name }),
      ...(p.mode !== undefined && { mode: p.mode }),
      ...(p.venue !== undefined && { venue: p.venue }),
      ...(p.timezone !== undefined && { timezone: p.timezone }),
      ...(p.starts_at !== undefined && { startsAt: new Date(p.starts_at) }),
      ...(p.ends_at !== undefined && { endsAt: new Date(p.ends_at) }),
      ...(p.registration_opens_at !== undefined && {
        registrationOpensAt: new Date(p.registration_opens_at),
      }),
      ...(p.registration_closes_at !== undefined && {
        registrationClosesAt: new Date(p.registration_closes_at),
      }),
      ...(p.assessment_id !== undefined && { assessmentId: p.assessment_id }),
      ...(p.tpo_approval !== undefined && { tpoApproval: p.tpo_approval }),
      ...(p.capacity !== undefined && { capacity: p.capacity }),
    })
    .where(eq(campusDrives.id, before.id))
    .returning();
  await audit(actor, "campus.drive_updated", "campus_drive", d.id, driveView(before), driveView(d));
  return driveView(d);
}

const NEXT: Record<string, string[]> = {
  draft: ["registration_open", "closed"],
  registration_open: ["testing", "results", "draft", "closed"],
  testing: ["registration_open", "results", "closed"],
  results: ["testing", "closed"],
  closed: ["results"],
};
const STAGE_FOR: Record<string, string> = {
  registration_open: "registration",
  testing: "test",
  results: "results",
};

export async function setCampusDriveStatus(
  actor: Actor,
  id: string,
  status: (typeof DRIVE_STATUSES)[number],
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "campus.manage");
  const d = await loadDrive(actor, id);
  if (!NEXT[d.status]?.includes(status))
    throw E.conflict(
      `A ${d.status.replace("_", " ")} drive cannot go to ${status.replace("_", " ")}`,
    );
  if (opts.dryRun)
    return {
      dry_run: true,
      would: `move the drive to ${status.replace("_", " ")}${status === "results" ? " (collects test scores and marks students who did not attend)" : ""}`,
    };
  let closed: unknown = null;
  // moving on to results collects the scores and settles the no-shows, so nobody has to fix them by hand
  if (status === "results" && d.status !== "results") closed = await closeTesting(actor, d.id);
  await actor.db.update(campusDrives).set({ status }).where(eq(campusDrives.id, d.id));
  const stageKind = STAGE_FOR[status];
  if (stageKind) {
    const stages = await actor.db
      .select()
      .from(campusStages)
      .where(eq(campusStages.driveId, d.id))
      .orderBy(asc(campusStages.position));
    const at = stages.findIndex((s) => s.kind === stageKind);
    for (const [n, s] of stages.entries())
      await actor.db
        .update(campusStages)
        .set({ status: at < 0 ? s.status : n < at ? "done" : n === at ? "active" : "pending" })
        .where(eq(campusStages.id, s.id));
  }
  await audit(
    actor,
    "campus.drive_status_changed",
    "campus_drive",
    d.id,
    { status: d.status },
    { status },
  );
  await fire(actor, "campus.drive_status_changed", { drive_id: d.id, from: d.status, to: status });
  return { ok: true, dry_run: false, status, closed_testing: closed };
}

export async function getCampusDrive(actor: Actor, id: string) {
  need(actor, "campus.view");
  const d = await loadDrive(actor, id);
  const [college] = await actor.db.select().from(colleges).where(eq(colleges.id, d.collegeId));
  const stages = await actor.db
    .select()
    .from(campusStages)
    .where(eq(campusStages.driveId, d.id))
    .orderBy(asc(campusStages.position));
  return {
    ...driveView(d, college),
    microsite: d.microsite,
    stages: stages.map((s) => ({
      id: s.id,
      position: s.position,
      kind: s.kind,
      name: s.name,
      status: s.status,
    })),
  };
}

export async function listCampusDrives(
  actor: Actor,
  f: { college_id?: string; status?: string } = {},
) {
  need(actor, "campus.view");
  const rows = await actor.db.execute<Record<string, any>>(sql`
    select d.*, c.name college_name, c.tier college_tier,
      (select count(*)::int from campus_students s where s.drive_id = d.id) registered,
      (select count(*)::int from campus_students s where s.drive_id = d.id and s.status in ('shortlisted','offered')) selected
    from campus_drives d join colleges c on c.id = d.college_id
    where d.workspace_id = ${actor.workspaceId}
      ${f.college_id ? sql`and d.college_id = ${f.college_id}` : sql``}
      ${f.status ? sql`and d.status = ${f.status}` : sql``}
    order by d.starts_at desc nulls last, d.created_at desc limit 200`);
  return {
    drives: [...rows].map((r) => ({
      id: r.id,
      name: r.name,
      college: r.college_name,
      college_id: r.college_id,
      status: r.status,
      mode: r.mode,
      starts_at: r.starts_at ? new Date(r.starts_at).toISOString() : null,
      registered: r.registered,
      selected: r.selected,
      slug: r.slug,
    })),
  };
}

/** Sets up the Phase 3 walk-in drive (bulk slots, QR check-in, token queue) for the day. The check-in link is shown once. */
export async function enableWalkIn(
  actor: Actor,
  id: string,
  input: { slot_minutes?: number; capacity_per_slot?: number },
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "campus.manage");
  const d = await loadDrive(actor, id);
  if (d.interviewDriveId) throw E.conflict("Walk-in check-in is already set up for this drive");
  if (!d.startsAt || !d.endsAt) throw E.invalid("Set the drive start and end time first");
  const out: any = await createWalkInDrive(actor, {
    name: d.name,
    job_id: d.jobId ?? undefined,
    location: d.venue ?? undefined,
    timezone: d.timezone,
    starts_at: d.startsAt.toISOString(),
    ends_at: d.endsAt.toISOString(),
    slot_minutes: input.slot_minutes ?? 15,
    capacity_per_slot: input.capacity_per_slot ?? 4,
    dry_run: !!opts.dryRun,
  });
  if (opts.dryRun) return out;
  await actor.db
    .update(campusDrives)
    .set({ interviewDriveId: out.id })
    .where(eq(campusDrives.id, d.id));
  await audit(actor, "campus.walk_in_enabled", "campus_drive", d.id, undefined, {
    interview_drive_id: out.id,
  });
  return {
    dry_run: false,
    interview_drive_id: out.id,
    slots: out.slots,
    checkin_link: out.checkin_link,
    note: out.note,
  };
}
