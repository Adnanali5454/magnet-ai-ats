/** Builds the `Person` objects the slot engine needs: Magnet interviews from the database plus busy blocks from connected calendars. */
import { and, eq, gte, inArray, lte, ne } from "drizzle-orm";
import type { Db } from "../db/client";
import { interviewParticipants, interviewerLoad, interviews, users } from "../db/schema";
import { calendarProvider, type ProviderId } from "../calendar";
import { DEFAULT_TZ } from "../calendar/tz";
import { log } from "../log";
import { DEFAULT_WORKING_HOURS, parseWorkingHours, type Interval, type Person } from "./slots";

export interface PersonRow extends Person {
  name: string;
  email: string;
  calendarProvider: string;
  calendarEmail: string | null;
  /** a calendar is connected but could not be read: availability is not known */
  availabilityUnknown: boolean;
}

const DAY = 86_400_000;

export async function loadPeople(
  db: Db,
  workspaceId: string,
  userIds: string[],
  window: { from: number; to: number },
  opts: { excludeInterviewId?: string; calendars?: boolean; warnings?: string[] } = {},
): Promise<PersonRow[]> {
  if (!userIds.length) return [];
  const us = await db.select().from(users).where(inArray(users.id, userIds));
  const loads = await db
    .select()
    .from(interviewerLoad)
    .where(
      and(eq(interviewerLoad.workspaceId, workspaceId), inArray(interviewerLoad.userId, userIds)),
    );
  // a week either side so the weekly limit sees the whole week
  const lo = new Date(window.from - 7 * DAY);
  const hi = new Date(window.to + 7 * DAY);
  const booked = await db
    .select({
      userId: interviewParticipants.userId,
      start: interviews.startsAt,
      end: interviews.endsAt,
    })
    .from(interviewParticipants)
    .innerJoin(interviews, eq(interviews.id, interviewParticipants.interviewId))
    .where(
      and(
        inArray(interviewParticipants.userId, userIds),
        inArray(interviews.status, ["scheduled", "completed"]),
        gte(interviews.startsAt, lo),
        lte(interviews.startsAt, hi),
        opts.excludeInterviewId ? ne(interviews.id, opts.excludeInterviewId) : undefined,
      ),
    );

  const busyByEmail = new Map<string, Interval[]>();
  const unknownEmails = new Set<string>();
  if (opts.calendars !== false) {
    const groups = new Map<"microsoft_teams" | "google_meet", string[]>();
    for (const l of loads) {
      const email = l.calendarEmail ?? us.find((u) => u.id === l.userId)?.email;
      if (!email) continue;
      if (l.calendarProvider === "microsoft") add(groups, "microsoft_teams", email);
      if (l.calendarProvider === "google") add(groups, "google_meet", email);
    }
    for (const [pid, emails] of groups) {
      try {
        const p = await calendarProvider(db, workspaceId, pid as ProviderId);
        const res = await p.freeBusy(emails, new Date(window.from), new Date(window.to), emails[0]);
        for (const [e, blocks] of Object.entries(res))
          busyByEmail.set(
            e.toLowerCase(),
            blocks.map((b) => ({ start: b.start.getTime(), end: b.end.getTime() })),
          );
        for (const e of emails)
          if (!busyByEmail.has(e.toLowerCase())) unknownEmails.add(e.toLowerCase());
      } catch (e) {
        // the whole provider failed: every mailbox in the group is unknown; the caller is told
        for (const e2 of emails) unknownEmails.add(e2.toLowerCase());
        log.warn("interviews: free/busy failed", { provider: pid, error: String(e) });
        opts.warnings?.push(
          `Could not read ${pid === "google_meet" ? "Google" : "Microsoft"} calendars right now. Only Magnet interviews were checked.`,
        );
      }
    }
  }

  return userIds.map((id) => {
    const u = us.find((x) => x.id === id);
    const l = loads.find((x) => x.userId === id);
    const email = (l?.calendarEmail ?? u?.email ?? "").toLowerCase();
    const unknown = unknownEmails.has(email);
    if (unknown)
      opts.warnings?.push(
        `Could not read the calendar of ${u?.name || "an interviewer"}. Their availability is unknown.`,
      );
    return {
      availabilityUnknown: unknown,
      id,
      name: u?.name ?? "",
      email: u?.email ?? "",
      tz: l?.timezone ?? DEFAULT_TZ,
      workingHours: l ? parseWorkingHours(l.workingHours) : DEFAULT_WORKING_HOURS,
      bufferBeforeMin: l?.bufferBeforeMin ?? 0,
      bufferAfterMin: l?.bufferAfterMin ?? 15,
      maxPerDay: l?.maxPerDay ?? 4,
      maxPerWeek: l?.maxPerWeek ?? 15,
      busy: busyByEmail.get(email) ?? [],
      interviews: booked
        .filter((b) => b.userId === id && b.start && b.end)
        .map((b) => ({ start: b.start!.getTime(), end: b.end!.getTime() })),
      lastAssignedAt: l?.lastAssignedAt?.getTime() ?? null,
      calendarProvider: l?.calendarProvider ?? "none",
      calendarEmail: l?.calendarEmail ?? null,
    };
  });
}
function add<K, V>(m: Map<K, V[]>, k: K, v: V) {
  m.set(k, [...(m.get(k) ?? []), v]);
}
