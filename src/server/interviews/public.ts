/**
 * Candidate self-scheduling (no login). The token is scoped to one interview request: it finds exactly one interview, expires, and never
 * exposes contact details, scores or other candidates. Booking, rescheduling and cancelling share the placement code in service.ts.
 */
import { and, eq, gte } from "drizzle-orm";
import { z } from "zod";
import { AtsError, E, type Actor } from "../ats/ctx";
import type { Db } from "../db/client";
import {
  applications,
  consentTexts,
  consents,
  interviewParticipants,
  interviewSlots,
  interviews,
  jobs,
  users,
  workspaces,
} from "../db/schema";
import { localParts } from "../calendar/tz";
import {
  PUBLIC_SLOT_DAYS,
  RECORDING_CONSENT,
  TYPE_LABELS,
  type InterviewType,
} from "@/lib/interviews";
import { candidateActor, cancelInterview, computeSlots, placeInterview } from "./service";
import { hashToken, TOKEN_SHAPE } from "./token";
import { loadPeople } from "./people";
import { isFree } from "./slots";

type IvRow = typeof interviews.$inferSelect;
const HOUR = 3_600_000;
const MIN = 60_000;
const num = (n: string, d: number) =>
  Number(process.env[n]) >= 0 && process.env[n] ? Number(process.env[n]) : d;
export const changeCutoffHours = () => num("INTERVIEW_RESCHEDULE_CUTOFF_HOURS", 4);
export const cancelCutoffHours = () => num("INTERVIEW_CANCEL_CUTOFF_HOURS", 2);

const BAD = () =>
  new AtsError(404, "not_found", "This link is not valid. Ask the team to send you a new one.");

export async function resolveToken(db: Db, token: string): Promise<IvRow> {
  if (!TOKEN_SHAPE.test(token)) throw BAD();
  const [iv] = await db
    .select()
    .from(interviews)
    .where(eq(interviews.scheduleTokenHash, hashToken(token)));
  if (!iv) throw BAD();
  if (iv.scheduleTokenExpiresAt && iv.scheduleTokenExpiresAt.getTime() < Date.now())
    throw new AtsError(
      410,
      "expired",
      "This link has expired. Ask the team to send you a new one.",
    );
  if (iv.status !== "cancelled" && iv.status !== "completed") {
    const [ap] = await db
      .select({ status: applications.status })
      .from(applications)
      .where(eq(applications.id, iv.applicationId));
    if (!ap || ap.status !== "active")
      throw new AtsError(
        410,
        "closed",
        "This interview is no longer going ahead. The team will be in touch if anything changes.",
      );
  }
  return iv;
}

function limits(iv: IvRow) {
  const now = Date.now();
  const start = iv.startsAt?.getTime() ?? null;
  const left = Math.max(0, iv.maxReschedules - iv.rescheduleCount);
  const bookable =
    iv.status === "requested" || iv.status === "scheduled" || iv.status === "no_show";
  const early = start === null || start - now > changeCutoffHours() * HOUR;
  return {
    can_book:
      bookable && (iv.status === "requested" || (left > 0 && (iv.status === "no_show" || early))),
    can_reschedule: iv.status === "scheduled" && left > 0 && early,
    can_cancel:
      (iv.status === "scheduled" || iv.status === "requested") &&
      (start === null || start - now > cancelCutoffHours() * HOUR),
    reschedules_left: left,
  };
}

export async function publicInfo(db: Db, token: string) {
  const iv = await resolveToken(db, token);
  const [job] = await db.select({ title: jobs.title }).from(jobs).where(eq(jobs.id, iv.jobId));
  const [w] = await db
    .select({ name: workspaces.name })
    .from(workspaces)
    .where(eq(workspaces.id, iv.workspaceId));
  const panel = await db
    .select({ name: users.name, role: interviewParticipants.role })
    .from(interviewParticipants)
    .innerJoin(users, eq(users.id, interviewParticipants.userId))
    .where(eq(interviewParticipants.interviewId, iv.id));
  const l = limits(iv);
  return {
    company: w?.name ?? "the company",
    job_title: job?.title ?? "",
    type: iv.type,
    type_label: TYPE_LABELS[iv.type as InterviewType] ?? iv.type,
    round: iv.round,
    status: iv.status,
    duration_min: iv.durationMin,
    timezone: iv.timezone,
    starts_at: iv.startsAt?.toISOString() ?? null,
    ends_at: iv.endsAt?.toISOString() ?? null,
    meeting_url: iv.status === "scheduled" ? iv.meetingUrl : null,
    location: iv.status === "scheduled" ? iv.location : null,
    due_at: iv.dueAt?.toISOString() ?? null,
    panel: panel.filter((p) => p.role !== "observer").map((p) => ({ name: p.name, role: p.role })),
    recording: {
      version: RECORDING_CONSENT.version,
      label: RECORDING_CONSENT.label,
      body: RECORDING_CONSENT.body,
      agreed: iv.recordingEnabled,
      /** the second question, at the start: null = not asked yet */
      room_answer: iv.roomConsent,
      room_window_open:
        iv.status === "scheduled" &&
        !!iv.startsAt &&
        Date.now() > iv.startsAt.getTime() - 30 * MIN &&
        Date.now() < (iv.endsAt?.getTime() ?? iv.startsAt.getTime()) + 60 * MIN,
    },
    ...l,
    reschedule_cutoff_hours: changeCutoffHours(),
    cancel_cutoff_hours: cancelCutoffHours(),
    mode: iv.scheduleMode,
  };
}

async function panelIds(db: Db, iv: IvRow) {
  const parts = await db
    .select()
    .from(interviewParticipants)
    .where(eq(interviewParticipants.interviewId, iv.id));
  const meta = ((iv.externalMeta as { request?: { pool?: string[]; poolSize?: number } } | null)
    ?.request ?? {}) as {
    pool?: string[];
    poolSize?: number;
  };
  const required = parts.filter((p) => !p.fromPool).map((p) => p.userId);
  return {
    required,
    pool: (meta.pool ?? []).filter((p) => !required.includes(p)),
    poolSize: meta.poolSize ?? 1,
  };
}

export async function publicSlots(db: Db, token: string) {
  const iv = await resolveToken(db, token);
  if (!limits(iv).can_book)
    return { slots: [] as { starts_at: string; ends_at: string }[], warnings: [] };
  const { required, pool, poolSize } = await panelIds(db, iv);
  if (iv.scheduleMode === "slots") {
    const offered = await db
      .select()
      .from(interviewSlots)
      .where(
        and(
          eq(interviewSlots.interviewId, iv.id),
          eq(interviewSlots.status, "open"),
          gte(interviewSlots.startsAt, new Date(Date.now() + 2 * HOUR)),
        ),
      );
    const ids = [...required, ...pool];
    const people = await loadPeople(
      db,
      iv.workspaceId,
      ids,
      {
        from: Date.now(),
        to: Date.now() + 60 * 86_400_000,
      },
      { excludeInterviewId: iv.id },
    );
    // fail closed: an unreadable required calendar means no slots; unreadable pool members do not count as free
    if (required.some((r) => people.find((p) => p.id === r)?.availabilityUnknown))
      return { slots: [] as { starts_at: string; ends_at: string }[], warnings: [] };
    const out = offered.filter((s) => {
      const t0 = s.startsAt.getTime();
      const t1 = s.endsAt.getTime();
      return (
        required.every((r) =>
          isFree(
            people.find((p) => p.id === r)!,
            t0,
            t1,
          ),
        ) &&
        (!pool.length ||
          pool.filter((q) => {
            const pq = people.find((p) => p.id === q)!;
            return !pq.availabilityUnknown && isFree(pq, t0, t1);
          }).length >= poolSize)
      );
    });
    return {
      slots: out.map((s) => ({
        starts_at: s.startsAt.toISOString(),
        ends_at: s.endsAt.toISOString(),
      })),
      warnings: [],
    };
  }
  const r = await computeSlots(
    db,
    iv.workspaceId,
    {
      duration_min: iv.durationMin,
      participants: required,
      pool,
      pool_size: poolSize,
      exclude_interview_id: iv.id,
      to: new Date(Date.now() + PUBLIC_SLOT_DAYS * 86_400_000).toISOString(),
      limit: 300,
    },
    { failClosed: true },
  );
  // the candidate never sees who is free, only when
  return {
    slots: r.slots.map((s) => ({ starts_at: s.starts_at, ends_at: s.ends_at })),
    warnings: [],
  };
}

export const PublicBookInput = z.object({
  starts_at: z.string().datetime({ offset: true }),
  /** the explicit yes or no to recording; required so nobody is recorded by a default */
  recording_consent: z.boolean(),
});

async function recordConsent(db: Db, iv: IvRow, given: boolean): Promise<string | null> {
  await db
    .insert(consentTexts)
    .values({
      workspaceId: iv.workspaceId,
      purpose: RECORDING_CONSENT.purpose,
      version: RECORDING_CONSENT.version,
      body: RECORDING_CONSENT.body,
    })
    .onConflictDoNothing();
  const now = new Date();
  const [row] = await db
    .insert(consents)
    .values({
      workspaceId: iv.workspaceId,
      candidateId: iv.candidateId,
      purpose: RECORDING_CONSENT.purpose,
      channel: "schedule_link",
      given,
      givenAt: given ? now : null,
      withdrawnAt: given ? null : now,
      textVersion: RECORDING_CONSENT.version,
      source: `interview:${iv.id}`,
    })
    .returning({ id: consents.id });
  return given ? row.id : null;
}

export async function publicBook(db: Db, token: string, raw: unknown) {
  const input = PublicBookInput.safeParse(raw);
  if (!input.success)
    throw E.invalid("Choose a time and say yes or no to recording", input.error.flatten());
  const iv = await resolveToken(db, token);
  const l = limits(iv);
  if (!l.can_book) {
    if (iv.status === "cancelled")
      throw E.conflict("This interview was cancelled. Ask the team for a new link.");
    if (iv.status === "completed") throw E.conflict("This interview is already done.");
    throw E.conflict(
      iv.status === "scheduled" && l.reschedules_left === 0
        ? "You have used all your changes. Please write to the team."
        : `It is too close to the interview to change it online (less than ${changeCutoffHours()} hours). Please write to the team.`,
    );
  }
  const start = new Date(input.data.starts_at).getTime();
  if (localParts(start, iv.timezone).minute % 15 !== 0)
    throw E.invalid("Pick one of the times shown");
  if (iv.scheduleMode === "slots") {
    const [s] = await db
      .select()
      .from(interviewSlots)
      .where(
        and(
          eq(interviewSlots.interviewId, iv.id),
          eq(interviewSlots.startsAt, new Date(start)),
          eq(interviewSlots.status, "open"),
        ),
      );
    if (!s) throw E.invalid("Pick one of the times shown");
  }
  // replaying the same booking is safe
  if (
    iv.status === "scheduled" &&
    iv.startsAt?.getTime() === start &&
    iv.recordingEnabled === input.data.recording_consent
  )
    return publicInfo(db, token);
  const consentId = await recordConsent(db, iv, input.data.recording_consent);
  const actor: Actor = candidateActor(db, iv.workspaceId);
  await placeInterview(actor, iv.id, start, { by: "candidate", recording: { consentId } });
  if (iv.scheduleMode === "slots")
    await db
      .update(interviewSlots)
      .set({ status: "taken", booked: 1 })
      .where(
        and(eq(interviewSlots.interviewId, iv.id), eq(interviewSlots.startsAt, new Date(start))),
      );
  return publicInfo(db, token);
}

export async function publicCancel(db: Db, token: string, reason?: string) {
  const iv = await resolveToken(db, token);
  if (iv.status === "cancelled") return publicInfo(db, token);
  if (!limits(iv).can_cancel)
    throw E.conflict(
      `It is too close to the interview to cancel online (less than ${cancelCutoffHours()} hours). Please write to the team.`,
    );
  await cancelInterview(null, db, iv.workspaceId, iv.id, {
    by: "candidate",
    reason: reason?.slice(0, 300),
  });
  return publicInfo(db, token);
}

void MIN;
