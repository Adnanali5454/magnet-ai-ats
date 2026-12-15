/**
 * Getting a transcript: from the meeting provider (Meet, Teams, LMS) by a sweep every 5 minutes after the interview ends, on demand, or from an
 * uploaded recording (speech to text). The consent gate runs first. A provider that is not ready yet is retried with a growing delay for up to 29 days
 * (Meet keeps entries 30 days); a provider that says "never" (no transcript, tenant refused) stops and tells the recruiter why in plain words.
 */
import { and, eq, isNull, lt, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import { z } from "zod";
import { audit, E, need, type Actor } from "../ats/ctx";
import type { Db } from "../db/client";
import {
  interviewParticipants,
  interviewerLoad,
  interviews,
  transcripts,
  users,
} from "../db/schema";
import { loadInterview } from "../interviews/access";
import { log } from "../log";
import { emit } from "../webhooks/outbound";
import { assertRecordingAllowed, purgeTranscriptData, recordingGate } from "./consent";
import { ingestTranscript, systemActor } from "./ingest";
import { getSource } from "./sources";
import { ACCEPTED, MAX_UPLOAD_BYTES, sttProvider } from "./stt";
import {
  SOURCE_LABELS,
  SOURCE_OF_PROVIDER,
  type InterviewRef,
  type TranscriptSourceId,
} from "./types";

type IvRow = typeof interviews.$inferSelect;
const MIN = 60_000;
const DAY = 86_400_000;
/** minutes to wait after attempt n (1 based): quick at first so notes land within 15 minutes of the end, then slower */
const DELAYS = [3, 5, 5, 5, 10, 15, 30, 30, 30, 60, 60, 120, 240, 480, 1440];
export const delayAfter = (attempts: number) =>
  DELAYS[Math.min(attempts, DELAYS.length) - 1] ?? 1440;
export const GIVE_UP_DAYS = 29;

async function refFor(db: Db, iv: IvRow): Promise<InterviewRef> {
  const [lead] = await db
    .select({ cal: interviewerLoad.calendarEmail, email: users.email })
    .from(interviewParticipants)
    .innerJoin(users, eq(users.id, interviewParticipants.userId))
    .leftJoin(
      interviewerLoad,
      and(eq(interviewerLoad.userId, users.id), eq(interviewerLoad.workspaceId, iv.workspaceId)),
    )
    .where(eq(interviewParticipants.interviewId, iv.id))
    .orderBy(sql`(${interviewParticipants.role} = 'lead') desc`)
    .limit(1);
  return {
    interviewId: iv.id,
    workspaceId: iv.workspaceId,
    // only the link the provider generated; a link a person typed is never used to look up a meeting
    meetingUrl:
      iv.provider !== "manual"
        ? (((iv.externalMeta ?? {}) as { provider_meeting_url?: string }).provider_meeting_url ??
          null)
        : null,
    externalEventId: iv.externalEventId,
    externalMeta: iv.externalMeta,
    startsAt: iv.startsAt,
    endsAt: iv.endsAt,
    organizerEmail: lead?.cal ?? lead?.email ?? null,
  };
}

async function track(
  db: Db,
  iv: IvRow,
  source: TranscriptSourceId,
  patch: { status: "pending" | "failed"; error: string; attempts: number; next: Date | null },
) {
  const [row] = await db
    .select()
    .from(transcripts)
    .where(
      and(
        eq(transcripts.interviewId, iv.id),
        eq(transcripts.source, source),
        isNull(transcripts.externalId),
      ),
    );
  const set = {
    status: patch.status,
    error: patch.error,
    attempts: patch.attempts,
    nextAttemptAt: patch.next,
  };
  if (row) await db.update(transcripts).set(set).where(eq(transcripts.id, row.id));
  else
    await db
      .insert(transcripts)
      .values({ workspaceId: iv.workspaceId, interviewId: iv.id, source, ...set });
  return row;
}

export type FetchOutcome =
  | { status: "ready"; transcript_id: string; segments: number }
  | { status: "pending" | "unavailable" | "no_consent" | "not_supported"; message: string };

export async function fetchForInterview(
  db: Db,
  workspaceId: string,
  interviewId: string,
  opts: { by?: Actor; source?: TranscriptSourceId } = {},
): Promise<FetchOutcome> {
  const [iv] = await db
    .select()
    .from(interviews)
    .where(and(eq(interviews.id, interviewId), eq(interviews.workspaceId, workspaceId)));
  if (!iv) throw E.notFound("No such interview");
  const gate = await recordingGate(db, iv);
  if (!gate.allowed) return { status: "no_consent", message: gate.reason! };
  // the source always follows the interview's own provider: a request cannot point it at another source
  const source = SOURCE_OF_PROVIDER[iv.provider];
  if (opts.source && opts.source !== source)
    return {
      status: "not_supported",
      message: `This interview is on ${source ? SOURCE_LABELS[source] : "your own link"}, so it cannot be fetched from ${SOURCE_LABELS[opts.source]}.`,
    };
  if (!source || source === "upload")
    return {
      status: "not_supported",
      message:
        "This interview uses your own meeting link, so there is nothing to fetch. Upload the recording or audio instead.",
    };
  const [prev] = await db
    .select()
    .from(transcripts)
    .where(
      and(
        eq(transcripts.interviewId, iv.id),
        eq(transcripts.source, source),
        isNull(transcripts.externalId),
      ),
    );
  const attempts = (prev?.attempts ?? 0) + 1;
  const adapter = await getSource(db, workspaceId, source);
  if (!adapter) {
    const message = `${SOURCE_LABELS[source]} transcripts are off. Switch the connector on in Integrations once its keys are set.`;
    await track(db, iv, source, { status: "failed", error: message, attempts, next: null });
    return { status: "unavailable", message };
  }
  let res;
  try {
    res = await adapter.fetch(await refFor(db, iv));
  } catch (e) {
    res = { kind: "pending" as const, message: e instanceof Error ? e.message : String(e) };
  }
  if (res.kind === "ready") {
    const r = await ingestTranscript(db, workspaceId, iv.id, res.transcript, { by: opts.by });
    // the waiting marker has done its job
    await db
      .delete(transcripts)
      .where(
        and(
          eq(transcripts.interviewId, iv.id),
          eq(transcripts.source, source),
          isNull(transcripts.externalId),
        ),
      );
    return { status: "ready", transcript_id: r.transcript_id, segments: r.segments };
  }
  const tooOld = iv.endsAt && Date.now() - iv.endsAt.getTime() > GIVE_UP_DAYS * DAY;
  if (res.kind === "pending" && !tooOld) {
    await track(db, iv, source, {
      status: "pending",
      error: res.message,
      attempts,
      next: new Date(Date.now() + delayAfter(attempts) * MIN),
    });
    return { status: "pending", message: res.message };
  }
  const message =
    res.kind === "pending"
      ? "The provider never produced a transcript within 29 days."
      : res.message;
  await track(db, iv, source, { status: "failed", error: message, attempts, next: null });
  await emit(db, workspaceId, "transcript.failed", {
    interview_id: iv.id,
    application_id: iv.applicationId,
    source,
    reason: message,
  });
  return { status: "unavailable", message };
}

export async function fetchNow(
  actor: Actor,
  interviewId: string,
  source?: TranscriptSourceId,
  dryRun = false,
) {
  need(actor, "transcripts.manage");
  const iv = await loadInterview(actor, interviewId);
  if (dryRun) {
    const gate = await recordingGate(actor.db, iv);
    const src = SOURCE_OF_PROVIDER[iv.provider];
    return {
      dry_run: true,
      would: gate.allowed
        ? `ask ${src ? SOURCE_LABELS[src] : "no provider (own link)"} for the transcript`
        : gate.reason,
      consent: gate.allowed,
    };
  }
  await audit(actor, "transcript.fetch_requested", "interview", iv.id, undefined, {
    source: source ?? null,
  });
  return fetchForInterview(actor.db, actor.workspaceId, iv.id, { by: actor, source });
}

/** Every 5 minutes: ask providers for transcripts of interviews that ended, then delete what is past its retention date. */
export async function transcriptSweep(db: Db, now = new Date(), limit = 25) {
  const due = await db.execute<{ id: string; workspace_id: string }>(sql`
    select iv.id, iv.workspace_id from interviews iv
    where iv.recording_enabled and iv.room_consent is distinct from false
      and iv.status in ('scheduled','completed')
      and iv.provider in ('google_meet','microsoft_teams','lms')
      and iv.ends_at < ${new Date(now.getTime() - 2 * MIN).toISOString()}::timestamptz and iv.ends_at > ${new Date(now.getTime() - GIVE_UP_DAYS * DAY).toISOString()}::timestamptz
      and not exists (select 1 from transcripts t where t.interview_id = iv.id and t.status = 'ready')
      and not exists (select 1 from transcripts t where t.interview_id = iv.id and t.status in ('failed','deleted'))
      and not exists (select 1 from transcripts t where t.interview_id = iv.id and t.status = 'pending' and t.next_attempt_at > ${now.toISOString()}::timestamptz)
    order by iv.ends_at limit ${limit}`);
  let ready = 0;
  let pending = 0;
  for (const r of due) {
    try {
      const o = await fetchForInterview(db, r.workspace_id, r.id);
      if (o.status === "ready") ready++;
      else pending++;
    } catch (e) {
      log.warn("transcripts: fetch failed", { interview: r.id, error: String(e) });
    }
  }
  const purged = await purgeExpired(db, now);
  return { checked: [...due].length, ready, pending, purged };
}

/** Retention: past `retention_until` the transcript, search index, insights and drafts are deleted (the row stays as a tombstone). */
export async function purgeExpired(db: Db, now = new Date()) {
  const old = await db
    .select({
      id: transcripts.id,
      interviewId: transcripts.interviewId,
      workspaceId: transcripts.workspaceId,
    })
    .from(transcripts)
    .where(and(eq(transcripts.status, "ready"), lt(transcripts.retentionUntil, now)))
    .limit(100);
  const seen = new Set<string>();
  for (const t of old) {
    if (seen.has(t.interviewId)) continue;
    seen.add(t.interviewId);
    await purgeTranscriptData(db, t.interviewId);
    await audit(
      systemActor(db, t.workspaceId, "system (retention)"),
      "transcript.retention_purged",
      "interview",
      t.interviewId,
    );
  }
  return seen.size;
}

export const UploadInput = z.object({
  filename: z.string().trim().min(1).max(200),
  content_type: z.string().trim().max(100),
  data_base64: z.string().min(4),
  language: z.string().trim().max(10).optional(),
  dry_run: z.boolean().default(false),
});

/** Audio or video of a phone interview: speech to text, then the same path as every other source. Only the transcript is kept, not the file. */
export async function uploadRecording(
  actor: Actor,
  interviewId: string,
  raw: z.input<typeof UploadInput>,
) {
  need(actor, "transcripts.manage");
  const input = UploadInput.parse(raw);
  const iv = await loadInterview(actor, interviewId);
  await assertRecordingAllowed(actor.db, iv);
  if (!ACCEPTED.test(input.content_type)) throw E.invalid("Upload an audio or video file");
  const data = Buffer.from(input.data_base64, "base64");
  if (!data.length) throw E.invalid("The file is empty");
  if (data.length > MAX_UPLOAD_BYTES)
    throw E.invalid(`Files up to ${MAX_UPLOAD_BYTES / 1048576} MB are accepted`);
  const stt = await sttProvider(actor.db, actor.workspaceId, actor.userId ?? undefined);
  if (input.dry_run)
    return {
      dry_run: true,
      would: `transcribe ${data.length} bytes with ${stt.label} and store the transcript (the file is not kept)`,
      provider: stt.id,
    };
  const out = await stt.transcribe({
    data: new Uint8Array(data),
    filename: input.filename,
    contentType: input.content_type,
    language: input.language,
  });
  const externalId = `upload-${createHash("sha256").update(data).digest("hex").slice(0, 24)}`;
  const r = await ingestTranscript(
    actor.db,
    actor.workspaceId,
    iv.id,
    {
      source: "upload",
      externalId,
      language: out.language,
      durationSec: out.durationSec,
      segments: out.segments,
      recording: { externalId, durationSec: out.durationSec },
    },
    { by: actor, sttProvider: stt.id, mock: stt.mock },
  );
  return { ...r, stt_provider: stt.id, mock: stt.mock };
}
