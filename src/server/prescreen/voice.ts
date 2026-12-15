/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * The voice pre-screen with a LiveKit agent. Flow: the candidate opens /prescreen/<token>, reads the consent and the recording notice, says yes to
 * both (or no), gets a room and a join token. A LiveKit Agents worker (ml/livekit-agent) asks the questions and, when the call ends, posts the
 * transcript to POST /api/prescreen/agent/transcript with the connector's agent secret. The transcript goes through the SAME pipeline as phone
 * interviews (src/server/transcripts/ingest.ts: injection scan, retention, deletion on withdrawal), and the answers are scored like WhatsApp ones.
 */
import { createHash, timingSafeEqual, randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { AtsError } from "../ats/ctx";
import type { Db } from "../db/client";
import { applications, candidates, interviews, jobs, prescreenSessions } from "../db/schema";
import { buildContext } from "../connectors/instance";
import "../connectors/definitions";
import { ingestTranscript } from "../transcripts/ingest";
import { consentRow } from "../transcripts/consent";
import type { RawSegment } from "../transcripts/types";
import { isFullyOptedOut } from "../comms/consent";
import { AGENT_SECRET_KEY } from "./agent-secret";
import { RECORDING_NOTICE, PRESCREEN_CONSENT_VERSION } from "./consent";
import {
  fixtureProvider,
  liveProvider,
  type LiveKitSettings,
  type RoomPlan,
  type VoiceProvider,
} from "./livekit";
import {
  channelEnabled,
  completeSession,
  recordAnswer,
  recordConsent,
  stopSession,
  type AnswerMeta,
} from "./service";
import type { StoredQuestion } from "./questions";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const safeEq = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};
const gone = () => new AtsError(404, "not_found", "This link is not valid or has expired.");

async function byToken(db: Db, token: string) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw gone();
  const [s] = await db
    .select()
    .from(prescreenSessions)
    .where(eq(prescreenSessions.tokenHash, sha(token)));
  if (!s || s.channel !== "voice") throw gone();
  if (s.expiresAt && s.expiresAt < new Date()) throw gone();
  return s;
}

/** The LiveKit connector of the workspace: switched on, with its address and keys. Fixture mode (the default) makes no network call. */
export async function voiceProviderFor(
  db: Db,
  workspaceId: string,
): Promise<{ provider: VoiceProvider; agentSecretHash: string | undefined }> {
  const ctx = await buildContext(db, workspaceId, "livekit_agents");
  if (!ctx.enabled)
    throw new AtsError(409, "not_set_up", "LiveKit Agents is switched off in Integrations.");
  const url = String(ctx.config.url ?? "");
  if (!url || !ctx.credentials.api_key || !ctx.credentials.api_secret)
    throw new AtsError(
      409,
      "not_set_up",
      "LiveKit Agents needs its address, API key and API secret.",
    );
  const s: LiveKitSettings = {
    url,
    apiKey: ctx.credentials.api_key,
    apiSecret: ctx.credentials.api_secret,
    agentName: String(ctx.config.agentName ?? "magnet-prescreen"),
  };
  const live = ctx.config.liveCalls === true;
  return {
    provider: live ? liveProvider(s, ctx.fetch) : fixtureProvider(s),
    agentSecretHash: ctx.credentials[AGENT_SECRET_KEY],
  };
}

export async function publicVoiceInfo(db: Db, token: string) {
  const s = await byToken(db, token);
  const [c] = await db
    .select({ name: candidates.fullName })
    .from(candidates)
    .where(eq(candidates.id, s.candidateId));
  const [a] = await db.select().from(applications).where(eq(applications.id, s.applicationId));
  const [job] = await db.select({ title: jobs.title }).from(jobs).where(eq(jobs.id, a.jobId));
  return {
    status: s.status,
    first_name: (c?.name ?? "").split(/\s+/)[0],
    job_title: job?.title ?? "",
    questions: (s.questions as unknown[]).length,
    recording_notice: RECORDING_NOTICE,
    consent_version: PRESCREEN_CONSENT_VERSION,
  };
}

const ConsentBody = z.object({ agree: z.boolean(), recording_ok: z.boolean() });
export async function publicVoiceConsent(db: Db, token: string, body: unknown) {
  const parsed = ConsentBody.safeParse(body);
  if (!parsed.success)
    throw new AtsError(400, "invalid_request", "Say yes or no to both questions.");
  const s = await byToken(db, token);
  if (!(await channelEnabled(db, s.workspaceId, "voice")))
    throw new AtsError(409, "off", "The voice pre-screen is switched off.");
  if (!["invited", "in_progress"].includes(s.status))
    throw new AtsError(409, "closed", "This pre-screen is closed.");
  // after any opt-out the open link stops working at once
  if (await isFullyOptedOut(db, s.workspaceId, s.candidateId)) {
    await stopSession(db, s, "stop");
    throw new AtsError(409, "closed", "This pre-screen is closed.");
  }
  if (!parsed.data.agree || !parsed.data.recording_ok) {
    await stopSession(db, s, parsed.data.agree ? "recording_declined" : "declined", "declined");
    return {
      ok: true,
      declined: true,
      message: "No problem. Nothing was recorded. The team may ask you the questions another way.",
    };
  }
  const { provider } = await voiceProviderFor(db, s.workspaceId);
  const [c] = await db.select().from(candidates).where(eq(candidates.id, s.candidateId));
  const qs = s.questions as unknown as StoredQuestion[];
  const plan: RoomPlan = {
    room: s.voiceRoom ?? `prescreen-${s.id.slice(0, 8)}-${randomBytes(3).toString("hex")}`,
    metadata: {
      session_id: s.id,
      first_name: (c?.fullName ?? "").split(/\s+/)[0],
      job_title: "",
      questions: qs.map((q) => ({ id: q.id, text: q.text })),
    },
  };
  const [job] = await db.select({ title: jobs.title }).from(jobs).where(eq(jobs.id, s.jobId));
  plan.metadata.job_title = job?.title ?? "";
  if (s.status === "invited") {
    const u = await recordConsent(db, s, "voice");
    if (!u) throw new AtsError(409, "closed", "This pre-screen is closed.");
    // the recording consent the transcript pipeline needs: an interview record carries it
    const [iv] = await db
      .insert(interviews)
      .values({
        workspaceId: s.workspaceId,
        applicationId: s.applicationId,
        candidateId: s.candidateId,
        jobId: s.jobId,
        type: "phone_screen",
        title: "AI voice pre-screen",
        status: "scheduled",
        startsAt: new Date(),
        endsAt: new Date(Date.now() + 20 * 60_000),
        durationMin: 20,
        provider: "manual",
        scheduleMode: "slots",
      })
      .returning();
    const consentId = await consentRow(db, iv, "prescreen_voice", true, `prescreen:${s.id}`);
    await db
      .update(interviews)
      .set({
        recordingEnabled: true,
        recordingConsentId: consentId,
        roomConsent: true,
        roomConsentAt: new Date(),
      })
      .where(eq(interviews.id, iv.id));
    await db
      .update(prescreenSessions)
      .set({ interviewId: iv.id, recordingNoticeAt: new Date(), voiceRoom: plan.room })
      .where(eq(prescreenSessions.id, s.id));
    await provider.createRoom(plan);
  }
  const join = provider.candidateToken(plan, `candidate-${s.id.slice(0, 8)}`);
  return { ok: true, room: plan.room, livekit_url: join.url, token: join.token };
}

/* ------------------------------------------------------------ the agent's transcript */

const norm = (t: string) =>
  t
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
const isAgent = (label: string | null) => /agent|assistant|interviewer|bot/i.test(label ?? "");

/** Fallback when the agent did not send the answers itself: a candidate's turns belong to the question the agent last asked. */
export function answersFromSegments(questions: { id: string; text: string }[], segs: RawSegment[]) {
  const stems = questions.map((q) => norm(q.text).slice(0, 28));
  const out: string[][] = questions.map(() => []);
  let cur = -1;
  for (const s of segs) {
    if (isAgent(s.speaker)) {
      const t = norm(s.text);
      const hit = stems.findIndex((st, i) => i > cur && st && t.includes(st));
      if (hit >= 0) cur = hit;
    } else if (cur >= 0) out[cur].push(s.text.trim());
  }
  return out.map((a) => a.join(" ").trim());
}

export const AgentTranscript = z.object({
  session_id: z.string().uuid(),
  language: z.string().max(10).optional(),
  duration_sec: z.number().int().min(1).max(7200).optional(),
  segments: z
    .array(
      z.object({
        speaker: z.string().max(40).nullable(),
        start_ms: z.number().int().min(0),
        end_ms: z.number().int().min(0),
        text: z.string().max(4000),
      }),
    )
    .min(2)
    .max(1500),
  answers: z
    .array(z.object({ question_id: z.string().max(20), text: z.string().max(4000) }))
    .max(8)
    .optional(),
});

export async function ingestAgentTranscript(db: Db, bearer: string | null, body: unknown) {
  const parsed = AgentTranscript.safeParse(body);
  if (!parsed.success)
    throw new AtsError(400, "invalid_request", "That transcript could not be read.");
  const t = parsed.data;
  const [s] = await db
    .select()
    .from(prescreenSessions)
    .where(eq(prescreenSessions.id, t.session_id));
  // the same answer for an unknown session and a wrong secret
  const deny = () => new AtsError(401, "unauthorized", "Not allowed.");
  if (!s || s.channel !== "voice" || !bearer) throw deny();
  const { agentSecretHash } = await voiceProviderFor(db, s.workspaceId).catch(() => ({
    agentSecretHash: undefined,
  }));
  if (!agentSecretHash || !safeEq(sha(bearer), agentSecretHash)) throw deny();
  if (s.status !== "in_progress" || !s.interviewId || !s.consentAt)
    throw new AtsError(409, "closed", "This pre-screen is not in progress.");
  // a person who opted out while the call ran: nothing from it is kept
  if (await isFullyOptedOut(db, s.workspaceId, s.candidateId)) {
    await stopSession(db, s, "stop");
    throw new AtsError(409, "closed", "This pre-screen is not in progress.");
  }
  const segments: RawSegment[] = t.segments.map((x) => ({
    speaker: x.speaker,
    startMs: x.start_ms,
    endMs: Math.max(x.end_ms, x.start_ms + 1),
    text: x.text,
  }));
  const ing = await ingestTranscript(
    db,
    s.workspaceId,
    s.interviewId,
    {
      source: "upload",
      externalId: `livekit-agent:${s.id}`,
      language: t.language ?? null,
      durationSec: t.duration_sec ?? null,
      segments,
    },
    { sttProvider: "livekit-agent" },
  );
  await db
    .update(prescreenSessions)
    .set({ transcriptId: (ing as any).transcript_id })
    .where(eq(prescreenSessions.id, s.id));
  const qs = s.questions as unknown as StoredQuestion[];
  const texts = qs.map((q) => t.answers?.find((a) => a.question_id === q.id)?.text?.trim() ?? "");
  if (!texts.some(Boolean)) answersFromSegments(qs, segments).forEach((a, i) => (texts[i] = a));
  const meta: AnswerMeta = {
    mode: "voice",
    sttProvider: "livekit-agent",
    durationSec: t.duration_sec ?? null,
  };
  let answered = 0;
  for (const [i, text] of texts.entries()) {
    if (!text) continue;
    if ((await recordAnswer(db, s, i, text, meta)) !== "duplicate") answered++;
  }
  const done = answered > 0 ? await completeSession(db, s.id) : null;
  if (!done) await stopSession(db, s, "no_answers", "stopped");
  return { ok: true, transcript: ing, answers: answered, completed: !!done };
}
