/* eslint-disable @typescript-eslint/no-explicit-any */
/** The LiveKit voice pre-screen: behind a switch, consent and recording notice first, the agent's transcript through the Phase 3 pipeline, scored like WhatsApp answers. */
import { beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import {
  commsMessages,
  injectionFlags,
  integrationLogs,
  interviews,
  prescreenAnswers,
  prescreenSessions,
  transcripts,
} from "../../src/server/db/schema";
import { aadMsg, dec } from "../../src/server/comms/common";
import { saveSettings, setEnabled } from "../../src/server/connectors/instance";
import { runConnectorAction } from "../../src/server/connectors/actions";
import * as P from "../../src/server/prescreen/service";
import {
  answersFromSegments,
  ingestAgentTranscript,
  publicVoiceConsent,
  publicVoiceInfo,
} from "../../src/server/prescreen/voice";
import { fixtureProvider, liveProvider } from "../../src/server/prescreen/livekit";
import { useCollectingQueue } from "../helpers/screening-kit";
import { applicant, approvedRubric, fx, makeActors, openJob, stubFetch } from "./_kit";
import type { Actor } from "../../src/server/ats/ctx";

const t = setupTestDb("prescreen_voice");
let A: Record<string, Actor>;
let jobId = "";
let secret = "";
const QUESTIONS = [
  "Are you able to work from Pune for this role? Please say yes or no, and where you are based now.",
  "How many months of work or project experience do you have that relates to the role? A number is fine.",
  "Tell us about one piece of work where you used TypeScript. What did you do and what was the result?",
  "Tell us about one piece of work where you used SQL. What did you do and what was the result?",
  "When could you start, if we offered you the role? Tell us your notice period in days if you are working.",
].map((text) => ({ text, kind: "text" as const }));

beforeAll(async () => {
  A = (await makeActors(t)) as never;
  useCollectingQueue();
  jobId = (await openJob(A.recruiter, { title: "Backend Engineer" })).id;
  await approvedRubric(A.recruiter, jobId);
});

const linkOf = async (candidateId: string) => {
  const [m] = await t.db
    .select()
    .from(commsMessages)
    .where(and(eq(commsMessages.candidateId, candidateId), eq(commsMessages.direction, "out")));
  const body = dec(m.bodyEnc, aadMsg(m.id, "body")) ?? "";
  return /\/prescreen\/([A-Za-z0-9_-]{43})/.exec(body)![1];
};
const start = async () => {
  const a = await applicant(t, A.recruiter, jobId);
  const s: any = await P.startPrescreen(A.recruiter, {
    application_id: a.applicationId,
    channel: "voice",
    questions: QUESTIONS,
  });
  return { a, s, token: await linkOf(a.candidateId) };
};

describe("switches", () => {
  it("is off until a Magnet Admin switches it on, and needs the LiveKit connector", async () => {
    const a = await applicant(t, A.recruiter, jobId);
    await expect(
      P.startPrescreen(A.recruiter, { application_id: a.applicationId, channel: "voice" }),
    ).rejects.toMatchObject({ status: 409 });
    await P.setChannel(A.admin, "voice", true);
    // the page itself refuses while the connector is off
    const { s, token } = await (async () => {
      const s: any = await P.startPrescreen(A.recruiter, {
        application_id: a.applicationId,
        channel: "voice",
        questions: QUESTIONS,
      });
      return { s, token: await linkOf(a.candidateId) };
    })();
    await expect(
      publicVoiceConsent(t.db, token, { agree: true, recording_ok: true }),
    ).rejects.toMatchObject({ status: 409 });
    await saveSettings(t.db, t.workspaceId, "livekit_agents", A.admin, {
      config: { url: "wss://example.livekit.test", agentName: "magnet-prescreen" },
      credentials: { api_key: "APIkeyExample", api_secret: "secretExampleValueForTests1234567890" },
    });
    await setEnabled(t.db, t.workspaceId, "livekit_agents", true, A.admin);
    const r = (await runConnectorAction(
      t.db,
      t.workspaceId,
      "livekit_agents",
      "rotate_agent_secret",
      {},
      { dryRun: false, userId: A.admin.userId },
    )) as any;
    secret = r.agent_secret;
    expect(secret.length).toBeGreaterThan(30);
    expect(s.status).toBe("invited");
  });
});

describe("the candidate's side", () => {
  it("says no, or yes without the recording notice: nothing is recorded and no room is made", async () => {
    const x = await start();
    const info: any = await publicVoiceInfo(t.db, x.token);
    expect(info.recording_notice).toMatch(/recorded/);
    const no: any = await publicVoiceConsent(t.db, x.token, { agree: true, recording_ok: false });
    expect(no.declined).toBe(true);
    const [row] = await t.db
      .select()
      .from(prescreenSessions)
      .where(eq(prescreenSessions.id, x.s.id));
    expect(row.status).toBe("declined");
    expect(row.stopReason).toBe("recording_declined");
    expect(row.interviewId).toBeNull();
    expect(row.voiceRoom).toBeNull();
    await expect(
      publicVoiceConsent(t.db, "A".repeat(43), { agree: true, recording_ok: true }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("yes to both: a room and a join token whose claims name the room and dispatch the agent", async () => {
    const x = await start();
    const r: any = await publicVoiceConsent(t.db, x.token, { agree: true, recording_ok: true });
    expect(r.ok).toBe(true);
    const claims = JSON.parse(Buffer.from(r.token.split(".")[1], "base64url").toString());
    expect(claims.iss).toBe("APIkeyExample");
    expect(claims.video).toMatchObject({ room: r.room, roomJoin: true });
    expect(claims.roomConfig.agents[0].agentName).toBe("magnet-prescreen");
    expect(JSON.stringify(claims)).not.toContain("secretExampleValue");
    const [row] = await t.db
      .select()
      .from(prescreenSessions)
      .where(eq(prescreenSessions.id, x.s.id));
    expect(row.status).toBe("in_progress");
    expect(row.recordingNoticeAt).not.toBeNull();
    const [iv] = await t.db.select().from(interviews).where(eq(interviews.id, row.interviewId!));
    expect(iv.recordingEnabled).toBe(true);
    expect(iv.type).toBe("phone_screen");
    // opening it again gives a new token for the same room
    const again: any = await publicVoiceConsent(t.db, x.token, { agree: true, recording_ok: true });
    expect(again.room).toBe(r.room);
  });
});

describe("the agent's transcript", () => {
  const body = (sessionId: string, extra: Record<string, unknown> = {}) => ({
    ...fx("livekit-agent-transcript.json"),
    session_id: sessionId,
    ...extra,
  });

  it("is refused without the right secret, and for a session that has no consent yet", async () => {
    const x = await start();
    await expect(ingestAgentTranscript(t.db, secret, body(x.s.id))).rejects.toMatchObject({
      status: 409,
    });
    await publicVoiceConsent(t.db, x.token, { agree: true, recording_ok: true });
    await expect(ingestAgentTranscript(t.db, "wrong-secret", body(x.s.id))).rejects.toMatchObject({
      status: 401,
    });
    await expect(ingestAgentTranscript(t.db, null, body(x.s.id))).rejects.toMatchObject({
      status: 401,
    });
    await expect(
      ingestAgentTranscript(t.db, secret, body("11111111-1111-4111-8111-111111111111")),
    ).rejects.toMatchObject({ status: 401 });
  });

  it("goes through the transcript pipeline, becomes answers, is scored, and waits for a person", async () => {
    const x = await start();
    await publicVoiceConsent(t.db, x.token, { agree: true, recording_ok: true });
    const out: any = await ingestAgentTranscript(t.db, secret, body(x.s.id));
    expect(out.completed).toBe(true);
    expect(out.answers).toBe(5);
    const [row] = await t.db
      .select()
      .from(prescreenSessions)
      .where(eq(prescreenSessions.id, x.s.id));
    expect(row.status).toBe("completed");
    expect(row.reviewStatus).toBe("pending");
    expect(row.transcriptId).toBeTruthy();
    const [tr] = await t.db.select().from(transcripts).where(eq(transcripts.id, row.transcriptId!));
    expect(tr.status).toBe("ready");
    expect(tr.sttProvider).toBe("livekit-agent");
    // the spoken instruction is data: the transcript pipeline flagged it
    const flags = await t.db
      .select()
      .from(injectionFlags)
      .where(eq(injectionFlags.interviewId, row.interviewId!));
    expect(flags.length).toBeGreaterThan(0);
    const answers = await t.db
      .select()
      .from(prescreenAnswers)
      .where(eq(prescreenAnswers.sessionId, x.s.id));
    expect(answers.every((a) => a.mode === "voice")).toBe(true);
    const detail: any = await P.getPrescreen(A.recruiter, x.s.id);
    expect(detail.answers[2].answer).toMatch(/TypeScript and Node API/);
    expect(detail.score.model_version).toBeTruthy();
    expect(detail.flags.some((f: any) => f.kind === "injection")).toBe(true);
    // a second post for a finished session changes nothing
    await expect(ingestAgentTranscript(t.db, secret, body(x.s.id))).rejects.toMatchObject({
      status: 409,
    });
  });

  it("works out the answers from the turns when the agent sends none", () => {
    const f = fx("livekit-agent-transcript.json");
    const segs = f.segments.map((s: any) => ({
      speaker: s.speaker,
      startMs: s.start_ms,
      endMs: s.end_ms,
      text: s.text,
    }));
    const a = answersFromSegments(
      QUESTIONS.map((q, i) => ({ id: `q${i + 1}`, text: q.text })),
      segs,
    );
    expect(a).toHaveLength(5);
    expect(a[0]).toMatch(/live in Pune/);
    expect(a[3]).toMatch(/Postgres tables/);
    expect(a[4]).toMatch(/thirty days/);
  });
});

describe("the LiveKit provider", () => {
  const s = {
    url: "wss://example.livekit.test",
    apiKey: "APIkeyExample",
    apiSecret: "secretExampleValueForTests1234567890",
    agentName: "magnet-prescreen",
  };
  const plan = {
    room: "prescreen-room",
    metadata: {
      session_id: "s1",
      first_name: "Asha",
      job_title: "Backend Engineer",
      questions: [{ id: "q1", text: "Q?" }],
    },
  };

  it("fixture mode makes no request", async () => {
    const f = stubFetch(() => ({ body: {} }));
    const r = await fixtureProvider(s).createRoom(plan);
    expect(r.room).toBe("prescreen-room");
    expect(f.calls).toHaveLength(0);
    f.restore();
  });

  it("live mode calls the Twirp room service with a server token and logs without the secret", async () => {
    const f = stubFetch(() => ({ body: fx("livekit-room-created.json") }));
    const { buildContext } = await import("../../src/server/connectors/instance");
    const ctx = await buildContext(t.db, t.workspaceId, "livekit_agents");
    const p = liveProvider(s, ctx.fetch);
    await p.createRoom(plan);
    expect(f.calls[0].url).toBe(
      "https://example.livekit.test/twirp/livekit.RoomService/CreateRoom",
    );
    const auth = (f.calls[0].init.headers as Record<string, string>).authorization;
    const claims = JSON.parse(Buffer.from(auth.split(".")[1], "base64url").toString());
    expect(claims.video.roomCreate).toBe(true);
    f.restore();
    const logs = await t.db
      .select()
      .from(integrationLogs)
      .where(eq(integrationLogs.connectorType, "livekit_agents"));
    expect(JSON.stringify(logs)).not.toContain("secretExampleValue");
  });
});

describe("an opt-out ends an open voice pre-screen", () => {
  const optOut = async (candidateId: string, channel: "all" | "whatsapp" | "email") => {
    const { recordOptOut } = await import("../../src/server/comms/consent");
    await recordOptOut(t.db, {
      workspaceId: t.workspaceId,
      candidateId,
      channel,
      legalBasis: "withdrawal",
      source: "recruiter",
    } as any);
  };
  const transcript = (sessionId: string) => ({
    ...fx("livekit-agent-transcript.json"),
    session_id: sessionId,
  });

  it("STOP before the call: the link stops working", async () => {
    const x = await start();
    await optOut(x.a.candidateId, "all");
    const [row] = await t.db
      .select()
      .from(prescreenSessions)
      .where(eq(prescreenSessions.id, x.s.id));
    expect(row.status).toBe("stopped");
    await expect(
      publicVoiceConsent(t.db, x.token, { agree: true, recording_ok: true }),
    ).rejects.toMatchObject({ status: 409 });
    expect(((await publicVoiceInfo(t.db, x.token)) as any).status).toBe("stopped");
  });

  it("STOP during the call: the agent's transcript is refused and nothing is kept", async () => {
    const x = await start();
    await publicVoiceConsent(t.db, x.token, { agree: true, recording_ok: true });
    await optOut(x.a.candidateId, "whatsapp");
    await expect(ingestAgentTranscript(t.db, secret, transcript(x.s.id))).rejects.toMatchObject({
      status: 409,
    });
    const answers = await t.db
      .select()
      .from(prescreenAnswers)
      .where(eq(prescreenAnswers.sessionId, x.s.id));
    expect(answers).toHaveLength(0);
  });

  it("a full opt-out that closed no session still blocks an open voice link (the session stops when it is used)", async () => {
    const x = await start();
    // an opt-out written straight to the list, as an import would
    const { commsSuppressions } = await import("../../src/server/db/schema");
    await t.db
      .insert(commsSuppressions)
      .values({ workspaceId: t.workspaceId, candidateId: x.a.candidateId, channel: "all" });
    await expect(
      publicVoiceConsent(t.db, x.token, { agree: true, recording_ok: true }),
    ).rejects.toMatchObject({ status: 409 });
    const [row] = await t.db
      .select()
      .from(prescreenSessions)
      .where(eq(prescreenSessions.id, x.s.id));
    expect(row.status).toBe("stopped");
  });
});
