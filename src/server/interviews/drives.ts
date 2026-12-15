/**
 * Walk-in drives (basics): bulk slots, a token queue and a QR check-in page. Staff register walk-ins (or move a screened candidate into
 * the drive), each gets a queue token, the candidate checks in on /checkin/<token> with their token number and the last 4 digits of
 * their phone, and staff call the next person to a free interviewer.
 */
import { and, asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { applicationScope } from "../ats/access";
import { audit, AtsError, E, need, uuidOr404, type Actor } from "../ats/ctx";
import { aadCandidate, decField } from "../ats/pii";
import type { Db } from "../db/client";
import {
  applications,
  applicationAssignments,
  candidates,
  interviewDrives,
  interviewParticipants,
  interviewSlots,
  interviews,
} from "../db/schema";
import { maskCard, maskIdentityRows } from "../screening/blind";
import { appUrl } from "../env";
import { isValidTimeZone } from "../calendar/tz";
import { hashToken, newToken } from "./token";
import { interviewScope } from "./access";
import { ensureStaff } from "./service";

const MIN = 60_000;
export const DriveInput = z.object({
  name: z.string().trim().min(2).max(120),
  job_id: z.string().uuid().optional(),
  location: z.string().trim().max(300).optional(),
  timezone: z.string().default("Asia/Kolkata"),
  starts_at: z.string().datetime({ offset: true }),
  ends_at: z.string().datetime({ offset: true }),
  slot_minutes: z.number().int().min(5).max(120).default(15),
  capacity_per_slot: z.number().int().min(1).max(50).default(2),
  dry_run: z.boolean().default(false),
});

export const checkinLink = (token: string) => `${appUrl()}/checkin/${token}`;

export async function createDrive(actor: Actor, raw: z.input<typeof DriveInput>) {
  need(actor, "interviews.manage");
  const i = DriveInput.parse(raw);
  if (!isValidTimeZone(i.timezone)) throw E.invalid("Unknown time zone");
  const s = new Date(i.starts_at).getTime();
  const e = new Date(i.ends_at).getTime();
  const slotMs = i.slot_minutes * MIN;
  if (!(e > s) || e - s > 14 * 3_600_000) throw E.invalid("A drive runs for up to 14 hours");
  const n = Math.floor((e - s) / slotMs);
  if (i.dry_run)
    return {
      dry_run: true,
      would: `create ${n} slots of ${i.slot_minutes} minutes for ${n * i.capacity_per_slot} candidates`,
    };
  const token = newToken();
  const [d] = await actor.db
    .insert(interviewDrives)
    .values({
      workspaceId: actor.workspaceId,
      jobId: i.job_id,
      name: i.name,
      location: i.location,
      timezone: i.timezone,
      startsAt: new Date(s),
      endsAt: new Date(e),
      slotMinutes: i.slot_minutes,
      capacityPerSlot: i.capacity_per_slot,
      checkinTokenHash: hashToken(token),
      createdBy: actor.userId,
    })
    .returning();
  await actor.db.insert(interviewSlots).values(
    Array.from({ length: n }, (_, k) => ({
      workspaceId: actor.workspaceId,
      driveId: d.id,
      startsAt: new Date(s + k * slotMs),
      endsAt: new Date(s + (k + 1) * slotMs),
      capacity: i.capacity_per_slot,
    })),
  );
  await audit(actor, "drive.created", "drive", d.id, undefined, { slots: n });
  return {
    id: d.id,
    name: d.name,
    slots: n,
    checkin_link: checkinLink(token),
    note: "Print the QR code from this link now. It is shown once; use Rotate to get a new one.",
  };
}

export async function rotateDriveToken(actor: Actor, driveId: string) {
  need(actor, "interviews.manage");
  const token = newToken();
  const r = await actor.db
    .update(interviewDrives)
    .set({ checkinTokenHash: hashToken(token) })
    .where(
      and(
        eq(interviewDrives.id, uuidOr404(driveId, "drive")),
        eq(interviewDrives.workspaceId, actor.workspaceId),
      ),
    )
    .returning({ id: interviewDrives.id });
  if (!r.length) throw E.notFound("No such drive");
  await audit(actor, "drive.token_rotated", "drive", driveId);
  return { checkin_link: checkinLink(token) };
}

export async function registerWalkIn(
  actor: Actor,
  driveId: string,
  applicationId: string,
  slotId?: string,
) {
  need(actor, "interviews.manage");
  const [d] = await actor.db
    .select()
    .from(interviewDrives)
    .where(
      and(
        eq(interviewDrives.id, uuidOr404(driveId, "drive")),
        eq(interviewDrives.workspaceId, actor.workspaceId),
      ),
    );
  if (!d) throw E.notFound("No such drive");
  if (d.status !== "open") throw E.conflict("This drive is closed");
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
  const [dup] = await actor.db
    .select()
    .from(interviews)
    .where(
      and(
        eq(interviews.driveId, d.id),
        eq(interviews.applicationId, app.id),
        sql`status <> 'cancelled'`,
      ),
    );
  if (dup) return { interview_id: dup.id, queue_token: dup.queueToken, idempotent_replay: true };
  return actor.db.transaction(async (tx) => {
    // a slot with room: take one seat atomically
    const slot = slotId
      ? (
          await tx
            .update(interviewSlots)
            .set({ booked: sql`${interviewSlots.booked} + 1` })
            .where(
              and(
                eq(interviewSlots.id, slotId),
                eq(interviewSlots.driveId, d.id),
                sql`${interviewSlots.booked} < ${interviewSlots.capacity}`,
              ),
            )
            .returning()
        )[0]
      : (
          await tx.execute<typeof interviewSlots.$inferSelect>(
            sql`update interview_slots set booked = booked + 1 where id = (select id from interview_slots where drive_id = ${d.id} and booked < capacity order by starts_at limit 1 for update skip locked) returning id, starts_at as "startsAt", ends_at as "endsAt"`,
          )
        )[0];
    if (!slot) throw E.conflict("That slot is full");
    const [{ nextToken }] = await tx
      .update(interviewDrives)
      .set({ nextToken: sql`${interviewDrives.nextToken} + 1` })
      .where(eq(interviewDrives.id, d.id))
      .returning({ nextToken: interviewDrives.nextToken });
    const token = nextToken - 1;
    const start = (slot as { startsAt: Date }).startsAt;
    const [iv] = await tx
      .insert(interviews)
      .values({
        workspaceId: actor.workspaceId,
        applicationId: app.id,
        candidateId: app.candidateId,
        jobId: app.jobId,
        stageId: app.stageId,
        type: "walk_in",
        status: "scheduled",
        startsAt: new Date(start),
        endsAt: new Date(new Date(start).getTime() + d.slotMinutes * MIN),
        durationMin: d.slotMinutes,
        timezone: d.timezone,
        location: d.location,
        provider: "manual",
        driveId: d.id,
        queueToken: token,
        createdBy: actor.userId,
      })
      .returning();
    await audit(
      { ...actor, db: tx as unknown as Db },
      "drive.walk_in_registered",
      "interview",
      iv.id,
      undefined,
      { drive: d.id, token },
    );
    return { interview_id: iv.id, queue_token: token };
  });
}

export async function driveBoard(actor: Actor, driveId: string) {
  need(actor, "interviews.view");
  const [d] = await actor.db
    .select()
    .from(interviewDrives)
    .where(
      and(
        eq(interviewDrives.id, uuidOr404(driveId, "drive")),
        eq(interviewDrives.workspaceId, actor.workspaceId),
      ),
    );
  if (!d) throw E.notFound("No such drive");
  const rows = await maskIdentityRows(
    actor.db,
    actor,
    await actor.db
      .select({ iv: interviews, name: candidates.fullName })
      .from(interviews)
      .innerJoin(candidates, eq(candidates.id, interviews.candidateId))
      .where(
        and(
          eq(interviews.driveId, d.id),
          sql`${interviews.status} <> 'cancelled'`,
          interviewScope(actor, "interviews"),
        ),
      )
      .orderBy(asc(interviews.queueToken)),
    (r) => ({ candidateId: r.iv.candidateId, applicationId: r.iv.applicationId }),
    (r, alias) => ({ ...r, name: maskCard({ full_name: r.name }, alias).full_name }),
  );
  const waiting = rows.filter(
    (r) => r.iv.checkedInAt && r.iv.status === "scheduled" && !r.iv.notes?.startsWith("called"),
  );
  return {
    drive: {
      id: d.id,
      name: d.name,
      location: d.location,
      status: d.status,
      starts_at: d.startsAt.toISOString(),
      ends_at: d.endsAt.toISOString(),
    },
    counts: {
      registered: rows.length,
      checked_in: rows.filter((r) => r.iv.checkedInAt).length,
      waiting: waiting.length,
      done: rows.filter((r) => r.iv.status === "completed").length,
    },
    queue: rows.map((r) => ({
      interview_id: r.iv.id,
      token: r.iv.queueToken,
      name: r.name,
      status: r.iv.status,
      checked_in_at: r.iv.checkedInAt?.toISOString() ?? null,
      slot: r.iv.startsAt?.toISOString() ?? null,
      called: !!r.iv.notes?.startsWith("called"),
    })),
  };
}

/** Calls the next checked-in person in token order to the given interviewers (they become the panel). */
export async function callNext(actor: Actor, driveId: string, userIds: string[]) {
  need(actor, "interviews.manage");
  if (!userIds.length) throw E.invalid("Choose who interviews");
  await ensureStaff(actor, userIds);
  const board = await driveBoard(actor, driveId);
  const next = board.queue.find((q) => q.checked_in_at && q.status === "scheduled" && !q.called);
  if (!next) return { called: null, message: "Nobody is waiting" };
  await actor.db
    .update(interviews)
    .set({ notes: `called ${new Date().toISOString()}` })
    .where(eq(interviews.id, next.interview_id));
  const [iv] = await actor.db.select().from(interviews).where(eq(interviews.id, next.interview_id));
  for (const u of userIds) {
    await actor.db
      .insert(interviewParticipants)
      .values({ workspaceId: actor.workspaceId, interviewId: iv.id, userId: u, role: "panelist" })
      .onConflictDoNothing();
    await actor.db
      .insert(applicationAssignments)
      .values({
        workspaceId: actor.workspaceId,
        applicationId: iv.applicationId,
        userId: u,
        role: "interviewer",
      })
      .onConflictDoNothing();
  }
  await audit(actor, "drive.called_next", "interview", iv.id, undefined, { token: iv.queueToken });
  return { called: { interview_id: iv.id, token: iv.queueToken, name: next.name } };
}

/* ------------------------------------------------------------ public side */

async function driveByToken(db: Db, token: string) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token))
    throw new AtsError(404, "not_found", "This check-in link is not valid.");
  const [d] = await db
    .select()
    .from(interviewDrives)
    .where(eq(interviewDrives.checkinTokenHash, hashToken(token)));
  if (!d) throw new AtsError(404, "not_found", "This check-in link is not valid.");
  return d;
}
export async function publicDrive(db: Db, token: string) {
  const d = await driveByToken(db, token);
  return {
    name: d.name,
    location: d.location,
    status: d.status,
    starts_at: d.startsAt.toISOString(),
    ends_at: d.endsAt.toISOString(),
    timezone: d.timezone,
  };
}
export async function publicCheckin(
  db: Db,
  token: string,
  body: { token_number: number; phone_last4: string },
) {
  const d = await driveByToken(db, token);
  if (d.status !== "open") throw E.conflict("This drive is closed");
  const [row] = await db
    .select({ iv: interviews, c: candidates })
    .from(interviews)
    .innerJoin(candidates, eq(candidates.id, interviews.candidateId))
    .where(and(eq(interviews.driveId, d.id), eq(interviews.queueToken, body.token_number)));
  const phone = row ? decField(row.c.phoneEnc, aadCandidate(row.c.id, "phone")) : null;
  // the same message for a wrong number and a wrong digit pattern: no guessing which tokens exist
  if (!row || !phone || phone.replace(/\D/g, "").slice(-4) !== body.phone_last4)
    throw E.invalid(
      "We could not match that. Check your token number and the last 4 digits of your phone.",
    );
  if (row.iv.status === "cancelled")
    throw E.conflict("This registration was cancelled. Please ask at the desk.");
  await db
    .update(interviews)
    .set({ checkedInAt: row.iv.checkedInAt ?? new Date() })
    .where(eq(interviews.id, row.iv.id));
  const [{ ahead }] = await db.execute<{ ahead: number }>(
    sql`select count(*)::int ahead from interviews where drive_id = ${d.id} and status = 'scheduled' and checked_in_at is not null and queue_token < ${body.token_number} and (notes is null or notes not like 'called%')`,
  );
  return {
    name: row.c.fullName.split(" ")[0],
    token: row.iv.queueToken,
    ahead,
    message:
      ahead === 0
        ? "You are next."
        : `${ahead} ${ahead === 1 ? "person is" : "people are"} ahead of you.`,
  };
}

/** Drives of the workspace, newest first, with simple counts. */
export async function listDrives(actor: Actor, opts: { status?: string } = {}) {
  need(actor, "interviews.view");
  const scope = interviewScope(actor, "iv");
  const rows = await actor.db.execute<{
    id: string;
    name: string;
    location: string | null;
    status: string;
    starts_at: Date;
    ends_at: Date;
    registered: number;
    checked_in: number;
  }>(sql`
    select d.id, d.name, d.location, d.status, d.starts_at, d.ends_at,
      (select count(*)::int from interviews iv where iv.drive_id = d.id and iv.status <> 'cancelled' ${scope ? sql`and ${scope}` : sql``}) registered,
      (select count(*)::int from interviews iv where iv.drive_id = d.id and iv.checked_in_at is not null ${scope ? sql`and ${scope}` : sql``}) checked_in
    from interview_drives d
    where d.workspace_id = ${actor.workspaceId} ${opts.status ? sql`and d.status = ${opts.status}` : sql``}
      ${scope ? sql`and exists (select 1 from interviews iv where iv.drive_id = d.id and ${scope})` : sql``}
    order by d.starts_at desc limit 100`);
  return [...rows].map((r) => ({
    id: r.id,
    name: r.name,
    location: r.location,
    status: r.status,
    starts_at: new Date(r.starts_at).toISOString(),
    ends_at: new Date(r.ends_at).toISOString(),
    registered: r.registered,
    checked_in: r.checked_in,
  }));
}

export async function setDriveStatus(
  actor: Actor,
  driveId: string,
  status: "open" | "closed",
  dryRun = false,
) {
  need(actor, "interviews.manage");
  if (dryRun)
    return { dry_run: true, would: `${status === "closed" ? "close" : "reopen"} the drive` };
  const r = await actor.db
    .update(interviewDrives)
    .set({ status })
    .where(
      and(
        eq(interviewDrives.id, uuidOr404(driveId, "drive")),
        eq(interviewDrives.workspaceId, actor.workspaceId),
      ),
    )
    .returning({ id: interviewDrives.id });
  if (!r.length) throw E.notFound("No such drive");
  await audit(actor, status === "closed" ? "drive.closed" : "drive.reopened", "drive", driveId);
  return { ok: true, dry_run: false, status };
}
