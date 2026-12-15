/** Background work for interviews: reminders at T-24h and T-1h, outcome nudges after the interview ends, and retrying provider cancels. */
import { and, eq, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { interviews, tasks, candidates } from "../db/schema";
import { calendarProvider, type ProviderId } from "../calendar";
import { log } from "../log";
import { storedAlias } from "../screening/blind";
import { enqueueMessage } from "./service";

const MIN = 60_000;
const HOUR = 3_600_000;

export async function interviewSweep(db: Db, now = new Date()) {
  const stats = { reminders24: 0, reminders1: 0, nudges: 0, cancelRetries: 0 };
  // T-24h: from 24h before until 12h before (a booking made later than that already got its confirmation)
  // T-1h: from 1h before until 10 minutes before
  for (const [flag, kind, from, to] of [
    ["t24", "reminder_24h", 24 * HOUR, 12 * HOUR],
    ["t1", "reminder_1h", HOUR, 10 * MIN],
  ] as const) {
    const due = await db.execute<{ id: string }>(sql`
      update interviews set reminders_sent = reminders_sent || jsonb_build_object(${flag}::text, ${now.toISOString()}::text)
      where status = 'scheduled' and type <> 'walk_in' and starts_at is not null
        and exists (select 1 from applications ap where ap.id = interviews.application_id and ap.status = 'active')
        and starts_at - ${from / 1000}::double precision * interval '1 second' <= ${now.toISOString()}::timestamptz
        and starts_at - ${to / 1000}::double precision * interval '1 second' > ${now.toISOString()}::timestamptz
        and (reminders_sent ->> ${flag}::text) is null
      returning id`);
    for (const r of due) {
      await enqueueMessage(kind, r.id, `${r.id}:${kind}`);
      if (flag === "t24") stats.reminders24++;
      else stats.reminders1++;
    }
  }
  // interviews that ended 45+ minutes ago and still say "scheduled": ask the owner to record what happened
  const ended = await db
    .select({ iv: interviews, name: candidates.fullName })
    .from(interviews)
    .innerJoin(candidates, eq(candidates.id, interviews.candidateId))
    .where(
      and(
        eq(interviews.status, "scheduled"),
        sql`${interviews.type} <> 'walk_in'`,
        sql`exists (select 1 from applications ap where ap.id = ${interviews.applicationId} and ap.status = 'active')`,
        sql`${interviews.endsAt} < ${new Date(now.getTime() - 45 * MIN).toISOString()}::timestamptz`,
      ),
    );
  for (const { iv, name: realName } of ended) {
    const name = (await storedAlias(db, iv.candidateId)) ?? realName;
    const r = await db
      .insert(tasks)
      .values({
        workspaceId: iv.workspaceId,
        title: `Did ${name} attend? Mark the interview done or a no show`,
        kind: "follow_up",
        candidateId: iv.candidateId,
        applicationId: iv.applicationId,
        jobId: iv.jobId,
        assigneeId: iv.createdBy,
        dueAt: now,
        dedupeKey: `interview-outcome:${iv.id}`,
      })
      .onConflictDoNothing()
      .returning({ id: tasks.id });
    if (r.length) stats.nudges++;
  }
  // provider cancels that failed earlier
  const pending = await db
    .select()
    .from(interviews)
    .where(
      and(
        eq(interviews.status, "cancelled"),
        sql`${interviews.externalMeta} ->> 'cancel_pending' = 'true'`,
      ),
    );
  for (const iv of pending) {
    try {
      const p = await calendarProvider(db, iv.workspaceId, iv.provider as ProviderId);
      await p.cancelEvent({
        externalId: iv.externalEventId!,
        organizer: ((iv.externalMeta ?? {}) as { organizer?: string }).organizer ?? "",
      });
      await db
        .update(interviews)
        .set({ externalMeta: { ...((iv.externalMeta ?? {}) as object), cancel_pending: false } })
        .where(eq(interviews.id, iv.id));
      stats.cancelRetries++;
    } catch (e) {
      log.warn("interviews: cancel retry failed", { interview: iv.id, error: String(e) });
    }
  }
  return stats;
}
