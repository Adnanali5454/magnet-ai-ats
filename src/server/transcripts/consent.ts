/**
 * Recording consent gate (plan 7.9): the candidate agrees to recording on the booking page and again at the start of the interview. No consent, no
 * recording and no transcript. The gate is checked before anything is fetched or stored; a "no" in the room or a later withdrawal deletes what exists.
 * Phone interviews have no booking page: staff record what the candidate said (who, when, how) and that becomes the consent row.
 */
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { audit, AtsError, E, need, type Actor } from "../ats/ctx";
import type { Db } from "../db/client";
import {
  injectionFlags,
  aiInterviewInsights,
  consentTexts,
  consents,
  interviews,
  recordings,
  scorecardDrafts,
  transcripts,
} from "../db/schema";
import { RECORDING_CONSENT } from "@/lib/interviews";
import { loadInterview } from "../interviews/access";
import { candidateActor } from "../interviews/service";
import { resolveToken } from "../interviews/public";
import { emit } from "../webhooks/outbound";

type IvRow = typeof interviews.$inferSelect;

export interface Gate {
  allowed: boolean;
  reason: string | null;
}
export async function recordingGate(db: Db, iv: IvRow): Promise<Gate> {
  if (!iv.recordingEnabled || !iv.recordingConsentId)
    return {
      allowed: false,
      reason:
        "The candidate has not agreed to recording. Nothing is recorded or transcribed without it.",
    };
  if (iv.roomConsent === false)
    return {
      allowed: false,
      reason: "The candidate said no to recording when the interview started.",
    };
  const [c] = await db.select().from(consents).where(eq(consents.id, iv.recordingConsentId));
  if (!c || !c.given || c.withdrawnAt)
    return { allowed: false, reason: "The candidate withdrew the recording consent." };
  return { allowed: true, reason: null };
}
export async function assertRecordingAllowed(db: Db, iv: IvRow) {
  const g = await recordingGate(db, iv);
  if (!g.allowed) throw new AtsError(409, "no_consent", g.reason!);
}

export async function consentRow(
  db: Db,
  iv: IvRow,
  channel: string,
  given: boolean,
  source: string,
) {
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
      channel,
      given,
      givenAt: given ? now : null,
      withdrawnAt: given ? null : now,
      textVersion: RECORDING_CONSENT.version,
      source,
    })
    .returning({ id: consents.id });
  return row.id;
}

/** Deletes every derived artefact of an interview's recording: transcripts (segments and search chunks go with them), insights, AI drafts, recording rows. */
export async function purgeTranscriptData(
  db: Db,
  interviewId: string,
  opts: { keepRows?: boolean } = {},
) {
  const ts = await db
    .select({ id: transcripts.id })
    .from(transcripts)
    .where(eq(transcripts.interviewId, interviewId));
  if (ts.length) {
    // segments and chunks cascade; the row stays as a tombstone so the viewer can say what happened
    await db
      .update(transcripts)
      .set({ status: "deleted", segmentCount: 0, injectionFlagCount: 0, error: null })
      .where(
        inArray(
          transcripts.id,
          ts.map((t) => t.id),
        ),
      );
    const { transcriptSegments, transcriptChunks } = await import("../db/schema");
    await db.delete(transcriptSegments).where(
      inArray(
        transcriptSegments.transcriptId,
        ts.map((t) => t.id),
      ),
    );
    await db.delete(transcriptChunks).where(
      inArray(
        transcriptChunks.transcriptId,
        ts.map((t) => t.id),
      ),
    );
  }
  // the exact spoken text of manipulation attempts is part of the recording data
  await db
    .delete(injectionFlags)
    .where(
      and(eq(injectionFlags.interviewId, interviewId), eq(injectionFlags.channel, "transcript")),
    );
  await db.delete(aiInterviewInsights).where(eq(aiInterviewInsights.interviewId, interviewId));
  await db.delete(scorecardDrafts).where(eq(scorecardDrafts.interviewId, interviewId));
  await db
    .update(recordings)
    .set({ status: "deleted", storageKey: null })
    .where(eq(recordings.interviewId, interviewId));
  void opts;
  return { transcripts: ts.length };
}

/** The candidate (or staff for them) withdraws consent: recording is switched off and everything derived from it is deleted. */
export async function withdrawRecording(
  db: Db,
  workspaceId: string,
  interviewId: string,
  by: { actor: Actor; reason?: string },
) {
  const [iv] = await db
    .select()
    .from(interviews)
    .where(and(eq(interviews.id, interviewId), eq(interviews.workspaceId, workspaceId)));
  if (!iv) throw E.notFound("No such interview");
  if (iv.recordingConsentId)
    await db
      .update(consents)
      .set({ withdrawnAt: new Date(), given: false })
      .where(eq(consents.id, iv.recordingConsentId));
  await db.update(interviews).set({ recordingEnabled: false }).where(eq(interviews.id, iv.id));
  const gone = await purgeTranscriptData(db, iv.id);
  await audit(by.actor, "recording.consent_withdrawn", "interview", iv.id, undefined, {
    reason: by.reason ?? null,
    deleted: gone.transcripts,
  });
  await emit(db, workspaceId, "recording.consent_withdrawn", {
    interview_id: iv.id,
    application_id: iv.applicationId,
    candidate_id: iv.candidateId,
    job_id: iv.jobId,
  });
  return { ok: true, deleted: gone };
}

/** The second yes or no, at the start (the schedule page shows it shortly before the interview). A no wins over the booking yes. */
export async function publicRoomConsent(db: Db, token: string, agree: unknown) {
  if (typeof agree !== "boolean") throw E.invalid("Say yes or no");
  const iv = await resolveToken(db, token);
  if (iv.status !== "scheduled") throw E.conflict("This interview is not booked.");
  if (!iv.recordingEnabled && agree)
    throw E.conflict(
      "You said no to recording when you booked. Nothing is recorded. To change your mind, ask the team.",
    );
  const id = await consentRow(db, iv, "room", agree, `interview:${iv.id}`);
  await db
    .update(interviews)
    .set({ roomConsent: agree, roomConsentAt: new Date() })
    .where(eq(interviews.id, iv.id));
  if (!agree) {
    await withdrawRecording(db, iv.workspaceId, iv.id, {
      actor: candidateActor(db, iv.workspaceId),
      reason: "said no in the room",
    });
  } else
    await audit(
      candidateActor(db, iv.workspaceId),
      "recording.room_consent",
      "interview",
      iv.id,
      undefined,
      { consent_id: id },
    );
  return { ok: true, recording: agree };
}

export const StaffConsentInput = z.object({
  agreed: z.boolean(),
  /** how the candidate said it, for the record: "said yes on the phone call at the start, recruiter Asha" */
  evidence: z.string().trim().min(10).max(500),
  dry_run: z.boolean().default(false),
});
/** Phone interviews: a person records what the candidate said. Same effect as the booking page checkbox, with the evidence kept in the audit log. */
export async function recordStaffConsent(
  actor: Actor,
  interviewId: string,
  raw: z.input<typeof StaffConsentInput>,
) {
  need(actor, "transcripts.manage");
  const input = StaffConsentInput.parse(raw);
  const iv = await loadInterview(actor, interviewId);
  if (!input.agreed) {
    if (input.dry_run)
      return {
        dry_run: true,
        would: "record that the candidate said no and delete any recording data",
      };
    return withdrawRecording(actor.db, actor.workspaceId, iv.id, { actor, reason: input.evidence });
  }
  if (input.dry_run)
    return {
      dry_run: true,
      would: "record the candidate's yes to recording, with your note as evidence",
    };
  const id = await consentRow(actor.db, iv, "staff_recorded", true, `interview:${iv.id}`);
  await actor.db
    .update(interviews)
    .set({
      recordingEnabled: true,
      recordingConsentId: id,
      roomConsent: iv.roomConsent === false ? null : iv.roomConsent,
    })
    .where(eq(interviews.id, iv.id));
  await audit(actor, "recording.consent_recorded_by_staff", "interview", iv.id, undefined, {
    consent_id: id,
    evidence: input.evidence,
  });
  return { ok: true, dry_run: false, consent_id: id };
}
