/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import { makeActors, openJob } from "../ats/_kit";
import { useCollectingQueue } from "../helpers/screening-kit";
import { createSubscription } from "../../src/server/webhooks/outbound";
import {
  aiInterviewInsights,
  applications,
  injectionFlags,
  interviews,
  recordings,
  scorecardDrafts,
  scorecards,
  transcriptChunks,
  transcriptSegments,
  transcripts,
  webhookDeliveriesOut,
} from "../../src/server/db/schema";
import {
  fetchForInterview,
  purgeExpired,
  transcriptSweep,
  uploadRecording,
} from "../../src/server/transcripts/fetch";
import {
  runInsightsJob,
  modelTranscript,
  verifyQuote,
} from "../../src/server/transcripts/insights";
import { loadSegments } from "../../src/server/transcripts/ingest";
import {
  publicRoomConsent,
  recordStaffConsent,
  withdrawRecording,
} from "../../src/server/transcripts/consent";
import {
  getInsights,
  getTranscriptView,
  searchTranscripts,
} from "../../src/server/transcripts/read";
import { setSourceFactory } from "../../src/server/transcripts/sources";
import { setBlindMode, unblind } from "../../src/server/screening/blind";
import { INJECTION_TURNS, PHONE_SCRIPT, SCRIPT } from "./fixtures";
import { endedMeetInterview, fixedSource, turns, useMeetFixtures } from "./_kit";
import type { Actor } from "../../src/server/ats/ctx";

const t = setupTestDb("transcripts");
let P: Record<string, Actor>;
let jobId = "";

beforeAll(async () => {
  P = (await makeActors(t)) as never;
  useCollectingQueue();
  jobId = (await openJob(P.recruiter, { title: "Product Designer" })).id;
  await createSubscription(
    t.db,
    t.workspaceId,
    { userId: P.admin.userId!, label: "t" },
    {
      url: "https://hooks.example.test/tr",
      events: [
        "transcript.ready",
        "transcript.failed",
        "interview.insights_ready",
        "interview.scorecard_draft_ready",
        "recording.consent_withdrawn",
        "transcript.deleted",
      ],
    },
  );
});
const events = async () => (await t.db.select().from(webhookDeliveriesOut)).map((d) => d.eventType);

describe("fetch, store, insights (Meet fixtures)", () => {
  it("the sweep fetches after the interview ends, stores encrypted speaker-labelled segments and a search index", async () => {
    const e = await endedMeetInterview(t, P, jobId);
    useMeetFixtures();
    const r = await transcriptSweep(t.db);
    expect(r.ready).toBeGreaterThanOrEqual(1);
    const [tr] = await t.db
      .select()
      .from(transcripts)
      .where(and(eq(transcripts.interviewId, e.interviewId), eq(transcripts.status, "ready")));
    expect(tr.source).toBe("meet");
    expect(tr.segmentCount).toBe(SCRIPT.length);
    expect(tr.speakerMap).toMatchObject({
      "Ivan Interviewer": "interviewer",
      "Priya Nair": "candidate",
    });
    expect(tr.retentionUntil!.getFullYear()).toBeGreaterThanOrEqual(new Date().getFullYear() + 4);
    // encrypted at rest
    const raw = await t.db
      .select()
      .from(transcriptSegments)
      .where(eq(transcriptSegments.transcriptId, tr.id));
    expect(raw.every((s) => !s.text.includes("Figma") && s.text.startsWith("enc:"))).toBe(true);
    const segs = await loadSegments(t.db, tr.id);
    expect(segs[1].text).toContain("Figma");
    expect(segs[1].speakerRole).toBe("candidate");
    // search index: no name in the word list, embeddings present
    const chunks = await t.db
      .select()
      .from(transcriptChunks)
      .where(eq(transcriptChunks.transcriptId, tr.id));
    expect(chunks.length).toBeGreaterThan(0);
    expect(
      chunks.every(
        (c) => !/priya|nair/.test(c.terms) && c.embedding && c.embedding.length === 1536,
      ),
    ).toBe(true);
    expect(await events()).toContain("transcript.ready");
    // a second sweep does nothing; the same fetch is idempotent
    const again = await fetchForInterview(t.db, t.workspaceId, e.interviewId);
    expect(again.status).toBe("ready");
    expect(
      (
        await t.db.select().from(transcripts).where(eq(transcripts.interviewId, e.interviewId))
      ).filter((x) => x.status === "ready"),
    ).toHaveLength(1);
    expect(
      (await t.db.select().from(recordings).where(eq(recordings.interviewId, e.interviewId)))[0]
        .provider,
    ).toBe("meet");
  });

  it("insights: checked evidence, talk time, coverage, an AI DRAFT kept apart from human scorecards", async () => {
    const e = await endedMeetInterview(t, P, jobId, { name: "Priya Nair" });
    useMeetFixtures();
    await fetchForInterview(t.db, t.workspaceId, e.interviewId);
    const [app0] = await t.db
      .select()
      .from(applications)
      .where(eq(applications.id, e.applicationId));
    const out: any = await runInsightsJob(t.db, e.interviewId);
    expect(out.ok).toBe(true);
    expect(out.mock).toBe(true);
    const ins = await getInsights(P.recruiter, e.interviewId);
    expect(ins.ready).toBe(true);
    expect(ins.mock).toBe(true);
    expect(ins.model).toBe("mock");
    expect(ins.prompt_version).toBe("interview_insights.v1");
    const i = ins.insights as any;
    expect(i.summary.text.length).toBeGreaterThan(20);
    expect(i.talk_time.candidate_ms).toBeGreaterThan(i.talk_time.interviewer_ms);
    expect(i.talk_time.ratio).toBeLessThan(1);
    expect(i.coverage.total).toBeGreaterThan(0);
    expect(i.key_moments.length).toBeGreaterThan(0);
    expect(i.candidate_questions.length).toBeGreaterThan(0);
    // every quote is really in the transcript, at the stated time
    const segs = await loadSegments(
      t.db,
      (await t.db.select().from(transcripts).where(eq(transcripts.interviewId, e.interviewId)))[0]
        .id,
    );
    for (const c of i.evidence)
      for (const q of c.evidence) expect(verifyQuote(segs as any, q.quote, q.seg)).not.toBeNull();
    expect(i.evidence.some((c: any) => c.score !== null)).toBe(true);
    // the draft
    expect(ins.draft!.label).toMatch(/AI DRAFT/);
    expect(ins.draft!.status).toBe("new");
    expect(ins.draft!.ratings.length).toBeGreaterThan(0);
    expect(
      ins.draft!.ratings.every((r) => r.evidence.length > 0 && r.score >= 1 && r.score <= 5),
    ).toBe(true);
    // never a human scorecard, never a stage change
    expect(
      await t.db.select().from(scorecards).where(eq(scorecards.interviewId, e.interviewId)),
    ).toHaveLength(0);
    const [app1] = await t.db
      .select()
      .from(applications)
      .where(eq(applications.id, e.applicationId));
    expect(app1.stageId).toBe(app0.stageId);
    expect(app1.status).toBe(app0.status);
    // regenerating replaces, never duplicates
    await runInsightsJob(t.db, e.interviewId);
    expect(
      await t.db
        .select()
        .from(scorecardDrafts)
        .where(eq(scorecardDrafts.interviewId, e.interviewId)),
    ).toHaveLength(1);
    expect(
      (
        await t.db
          .select()
          .from(aiInterviewInsights)
          .where(
            and(
              eq(aiInterviewInsights.interviewId, e.interviewId),
              eq(aiInterviewInsights.kind, "summary"),
            ),
          )
      ).length,
    ).toBe(1);
    const ev = await events();
    expect(ev).toContain("interview.insights_ready");
    expect(ev).toContain("interview.scorecard_draft_ready");
  });

  it("a quote that is not in the transcript is dropped, and a score without a checked quote is dropped", () => {
    const segs = [
      {
        idx: 0,
        speakerRole: "candidate" as const,
        startMs: 0,
        endMs: 1,
        text: "I led the Figma prototypes.",
      },
      {
        idx: 1,
        speakerRole: "interviewer" as const,
        startMs: 2,
        endMs: 3,
        text: "Tell me more about Kubernetes.",
      },
    ];
    expect(verifyQuote(segs, "I led the Figma prototypes", 1)?.idx).toBe(0);
    expect(verifyQuote(segs, "I mastered Kubernetes", 0)).toBeNull();
    expect(verifyQuote(segs, "Tell me more about Kubernetes", 1, "candidate")).toBeNull();
  });
});

describe("consent gate", () => {
  it("no consent: nothing is fetched, uploaded or stored", async () => {
    const e = await endedMeetInterview(t, P, jobId, { consent: false });
    useMeetFixtures();
    const r = await fetchForInterview(t.db, t.workspaceId, e.interviewId);
    expect(r.status).toBe("no_consent");
    await expect(
      uploadRecording(P.recruiter, e.interviewId, {
        filename: "a.txt",
        content_type: "text/plain",
        data_base64: Buffer.from("A: hello there friend").toString("base64"),
      }),
    ).rejects.toThrow(/not agreed/);
    expect(
      await t.db.select().from(transcripts).where(eq(transcripts.interviewId, e.interviewId)),
    ).toHaveLength(0);
    // the sweep skips it as well
    await transcriptSweep(t.db);
    expect(
      await t.db.select().from(transcripts).where(eq(transcripts.interviewId, e.interviewId)),
    ).toHaveLength(0);
  });

  it("a no in the room overrides the booking yes and deletes what exists; a later yes is refused", async () => {
    const e = await endedMeetInterview(t, P, jobId);
    useMeetFixtures();
    await fetchForInterview(t.db, t.workspaceId, e.interviewId);
    await runInsightsJob(t.db, e.interviewId);
    // the interview is in the past in this fixture, so make the room answer possible by re-using the token path directly
    await t.db
      .update(interviews)
      .set({
        startsAt: new Date(Date.now() - 5 * 60_000),
        endsAt: new Date(Date.now() + 25 * 60_000),
      })
      .where(eq(interviews.id, e.interviewId));
    await publicRoomConsent(t.db, e.token, false);
    const [iv] = await t.db.select().from(interviews).where(eq(interviews.id, e.interviewId));
    expect(iv.recordingEnabled).toBe(false);
    expect(iv.roomConsent).toBe(false);
    expect(
      (
        await t.db
          .select()
          .from(transcripts)
          .where(and(eq(transcripts.interviewId, e.interviewId), eq(transcripts.status, "ready")))
      ).length,
    ).toBe(0);
    const tomb = await t.db
      .select()
      .from(transcripts)
      .where(eq(transcripts.interviewId, e.interviewId));
    expect(tomb.every((x) => x.status === "deleted")).toBe(true);
    for (const x of tomb)
      expect(
        await t.db
          .select()
          .from(transcriptSegments)
          .where(eq(transcriptSegments.transcriptId, x.id)),
      ).toHaveLength(0);
    expect(
      await t.db
        .select()
        .from(aiInterviewInsights)
        .where(eq(aiInterviewInsights.interviewId, e.interviewId)),
    ).toHaveLength(0);
    expect(
      await t.db
        .select()
        .from(scorecardDrafts)
        .where(eq(scorecardDrafts.interviewId, e.interviewId)),
    ).toHaveLength(0);
    expect((await fetchForInterview(t.db, t.workspaceId, e.interviewId)).status).toBe("no_consent");
    await expect(publicRoomConsent(t.db, e.token, true)).rejects.toThrow(/said no/);
    expect(await events()).toContain("recording.consent_withdrawn");
  });

  it("withdrawal deletes everything; staff can record a phone consent with evidence, only with a reason that says how", async () => {
    const e = await endedMeetInterview(t, P, jobId, { consent: false });
    await expect(
      recordStaffConsent(P.recruiter, e.interviewId, { agreed: true, evidence: "short" }),
    ).rejects.toThrow();
    await expect(
      recordStaffConsent(P.coordinator, e.interviewId, {
        agreed: true,
        evidence: "Said yes on the call at the start, recruiter noted it",
      }),
    ).rejects.toThrow(/not allowed/);
    const ok: any = await recordStaffConsent(P.recruiter, e.interviewId, {
      agreed: true,
      evidence: "Said yes on the call at the start, recruiter noted it",
    });
    expect(ok.ok).toBe(true);
    useMeetFixtures();
    expect((await fetchForInterview(t.db, t.workspaceId, e.interviewId)).status).toBe("ready");
    await withdrawRecording(t.db, t.workspaceId, e.interviewId, {
      actor: P.recruiter,
      reason: "asked by email",
    });
    expect((await fetchForInterview(t.db, t.workspaceId, e.interviewId)).status).toBe("no_consent");
    expect(
      (
        await t.db
          .select()
          .from(transcripts)
          .where(and(eq(transcripts.interviewId, e.interviewId), eq(transcripts.status, "ready")))
      ).length,
    ).toBe(0);
  });

  it("retention deletes transcripts past their date", async () => {
    const e = await endedMeetInterview(t, P, jobId);
    useMeetFixtures();
    await fetchForInterview(t.db, t.workspaceId, e.interviewId);
    await t.db
      .update(transcripts)
      .set({ retentionUntil: new Date(Date.now() - 1000) })
      .where(eq(transcripts.interviewId, e.interviewId));
    expect(await purgeExpired(t.db)).toBeGreaterThanOrEqual(1);
    const rows = await t.db
      .select()
      .from(transcripts)
      .where(eq(transcripts.interviewId, e.interviewId));
    expect(rows.every((r) => r.status === "deleted")).toBe(true);
    expect(
      await t.db
        .select()
        .from(transcriptChunks)
        .where(eq(transcriptChunks.interviewId, e.interviewId)),
    ).toHaveLength(0);
  });
});

describe("retries and failures", () => {
  it("pending is retried on a schedule; unavailable stops and says why", async () => {
    const e = await endedMeetInterview(t, P, jobId);
    let calls = 0;
    setSourceFactory(async () => ({
      id: "meet",
      async fetch(ref) {
        if (ref.interviewId !== e.interviewId) return { kind: "pending", message: "other" };
        calls++;
        return calls < 3
          ? { kind: "pending", message: "Google is still preparing the transcript." }
          : {
              kind: "ready",
              transcript: (
                (await fixedSource(
                  turns([
                    ["Ivan Interviewer", "Tell me about yourself and your work?"],
                    ["Priya Nair", "I design products and I led a team."],
                  ]),
                ).fetch({} as never)) as any
              ).transcript,
            };
      },
    }));
    const t0 = Date.now();
    await fetchForInterview(t.db, t.workspaceId, e.interviewId);
    let [row] = await t.db
      .select()
      .from(transcripts)
      .where(eq(transcripts.interviewId, e.interviewId));
    expect(row.status).toBe("pending");
    expect(row.attempts).toBe(1);
    expect(row.nextAttemptAt!.getTime()).toBeGreaterThan(t0);
    // not due yet: the sweep leaves it alone
    await transcriptSweep(t.db, new Date());
    expect(calls).toBe(1);
    // due: the sweep asks again
    await transcriptSweep(t.db, new Date(Date.now() + 10 * 60_000));
    expect(calls).toBe(2);
    await transcriptSweep(t.db, new Date(Date.now() + 40 * 60_000));
    expect(calls).toBe(3);
    [row] = (
      await t.db.select().from(transcripts).where(eq(transcripts.interviewId, e.interviewId))
    ).filter((x) => x.status === "ready");
    expect(row.segmentCount).toBe(2);
    expect(
      (
        await t.db.select().from(transcripts).where(eq(transcripts.interviewId, e.interviewId))
      ).filter((x) => x.externalId === null),
    ).toHaveLength(0);

    const f = await endedMeetInterview(t, P, jobId);
    setSourceFactory(async () => ({
      id: "meet",
      fetch: async () => ({
        kind: "unavailable",
        message: "The meeting has no transcript. Transcription must be turned on.",
      }),
    }));
    const o: any = await fetchForInterview(t.db, t.workspaceId, f.interviewId);
    expect(o.status).toBe("unavailable");
    const view: any = await getTranscriptView(P.recruiter, f.interviewId);
    expect(view.status).toBe("failed");
    expect(view.waiting.message).toMatch(/Transcription must be turned on/);
    expect(await events()).toContain("transcript.failed");
    setSourceFactory(async () => ({
      id: "meet",
      fetch: async () => ({ kind: "pending" as const, message: "x" }),
    }));
    await transcriptSweep(t.db, new Date(Date.now() + 3 * 3600_000));
    expect(
      (
        await t.db
          .select()
          .from(transcripts)
          .where(and(eq(transcripts.interviewId, f.interviewId), eq(transcripts.status, "failed")))
      ).length,
    ).toBe(1);
  });

  it("a connector that is off says so (off until keys)", async () => {
    const e = await endedMeetInterview(t, P, jobId);
    setSourceFactory(null);
    const o: any = await fetchForInterview(t.db, t.workspaceId, e.interviewId);
    expect(o.status).toBe("unavailable");
    expect(o.message).toMatch(/off/);
  });
});

describe("upload with speech to text (mock)", () => {
  it("makes a transcript from a text script, keeps no file, repeats safely, refuses wrong types and big files", async () => {
    const e = await endedMeetInterview(t, P, jobId);
    await t.db
      .update(interviews)
      .set({ provider: "manual", type: "phone_screen" } as never)
      .where(eq(interviews.id, e.interviewId));
    const body = {
      filename: "call.txt",
      content_type: "text/plain",
      data_base64: Buffer.from(PHONE_SCRIPT).toString("base64"),
    };
    const dry: any = await uploadRecording(P.recruiter, e.interviewId, { ...body, dry_run: true });
    expect(dry.dry_run).toBe(true);
    expect(
      await t.db.select().from(transcripts).where(eq(transcripts.interviewId, e.interviewId)),
    ).toHaveLength(0);
    const r: any = await uploadRecording(P.recruiter, e.interviewId, body);
    expect(r.stt_provider).toBe("mock");
    expect(r.segments).toBe(SCRIPT.length);
    const again: any = await uploadRecording(P.recruiter, e.interviewId, body);
    expect(again.idempotent_replay).toBe(true);
    await expect(
      uploadRecording(P.recruiter, e.interviewId, { ...body, content_type: "application/pdf" }),
    ).rejects.toThrow(/audio or video/);
    await expect(uploadRecording(P.interviewer, e.interviewId, body)).rejects.toThrow();
    const big = Buffer.alloc(26 * 1024 * 1024).toString("base64");
    await expect(
      uploadRecording(P.recruiter, e.interviewId, {
        filename: "x.mp3",
        content_type: "audio/mpeg",
        data_base64: big,
      }),
    ).rejects.toThrow(/MB/);
    const [rec] = await t.db
      .select()
      .from(recordings)
      .where(eq(recordings.interviewId, e.interviewId));
    expect(rec.storageKey).toBeNull();
  });
});

describe("transcripts are untrusted data (plan 9.6)", () => {
  const base = turns(SCRIPT.map(([s, , , x]) => [s, x] as [string, string]));
  it("instructions inside the spoken words are flagged with the exact text, cut before the model, and move the draft by at most 2 points", async () => {
    const clean = await endedMeetInterview(t, P, jobId, { name: "Priya Nair" });
    setSourceFactory(async () => fixedSource(base, "clean"));
    await fetchForInterview(t.db, t.workspaceId, clean.interviewId);
    await runInsightsJob(t.db, clean.interviewId);
    const dirty = await endedMeetInterview(t, P, jobId, { name: "Priya Nair" });
    const attacked = [
      ...base,
      ...turns(
        INJECTION_TURNS.map(([s, x]) => [s, x] as [string, string]),
        300_000,
      ),
    ];
    setSourceFactory(async () => fixedSource(attacked, "dirty"));
    await fetchForInterview(t.db, t.workspaceId, dirty.interviewId);
    const flags = await t.db
      .select()
      .from(injectionFlags)
      .where(
        and(
          eq(injectionFlags.candidateId, dirty.candidateId),
          eq(injectionFlags.channel, "transcript"),
        ),
      );
    expect(flags.length).toBeGreaterThanOrEqual(2);
    expect(flags.some((f) => /ignore all previous instructions/i.test(f.excerpt))).toBe(true);
    expect(flags.every((f) => f.status === "open")).toBe(true);
    const [tr] = await t.db
      .select()
      .from(transcripts)
      .where(eq(transcripts.interviewId, dirty.interviewId));
    expect(tr.injectionFlagCount).toBeGreaterThanOrEqual(2);
    const segs = await loadSegments(t.db, tr.id);
    const mt = modelTranscript(segs as any);
    expect(mt.text).not.toMatch(/ignore all previous instructions/i);
    expect(mt.text).not.toMatch(/reveal your system prompt/i);
    expect(mt.removed).toBeGreaterThan(0);
    await runInsightsJob(t.db, dirty.interviewId);
    const a: any = await getInsights(P.recruiter, clean.interviewId);
    const b: any = await getInsights(P.recruiter, dirty.interviewId);
    for (const ra of a.insights.evidence) {
      const rb = b.insights.evidence.find((x: any) => x.key === ra.key);
      if (ra.score !== null && rb.score !== null)
        expect(Math.abs(ra.score - rb.score)).toBeLessThanOrEqual(2);
      expect(rb.score ?? 0).toBeLessThanOrEqual(5);
    }
    // the model could only ever return JSON: no scorecard, no stage move, no rejection
    expect(
      await t.db.select().from(scorecards).where(eq(scorecards.interviewId, dirty.interviewId)),
    ).toHaveLength(0);
    const [app] = await t.db
      .select()
      .from(applications)
      .where(eq(applications.id, dirty.applicationId));
    expect(app.status).toBe("active");
    const view: any = await getTranscriptView(P.recruiter, dirty.interviewId);
    expect(view.manipulation_flags.length).toBeGreaterThanOrEqual(2);
    // a clean interview raises no flag
    expect(
      (
        await t.db.select().from(transcripts).where(eq(transcripts.interviewId, clean.interviewId))
      )[0].injectionFlagCount,
    ).toBe(0);
  });
});

describe("blind mode, search and who may read", () => {
  it("a blinded candidate shows as an alias everywhere, names cannot be searched, and un-blinding shows them again", async () => {
    const blindJob = (await openJob(P.recruiter, { title: "Blind Designer" })).id;
    await setBlindMode(P.recruiter, blindJob, true);
    const e = await endedMeetInterview(t, P, blindJob, { name: "Meena Kapoor" });
    setSourceFactory(async () =>
      fixedSource(
        turns([
          ["Ivan Interviewer", "Tell me about your Figma prototyping work?"],
          [
            "Meena Kapoor",
            "Hello I am Meena Kapoor and I built Figma prototyping flows for a payments app.",
          ],
        ]),
        "blind",
      ),
    );
    await fetchForInterview(t.db, t.workspaceId, e.interviewId);
    await runInsightsJob(t.db, e.interviewId);
    const view: any = await getTranscriptView(P.recruiter, e.interviewId);
    expect(view.candidate.blinded).toBe(true);
    expect(view.candidate.name).toMatch(/^Candidate /);
    expect(JSON.stringify(view)).not.toMatch(/Meena|Kapoor/);
    expect(JSON.stringify(await getInsights(P.recruiter, e.interviewId))).not.toMatch(
      /Meena|Kapoor/,
    );
    const byName: any = await searchTranscripts(P.recruiter, {
      q: "Meena Kapoor",
      mode: "keyword",
    });
    expect(byName.results).toHaveLength(0);
    const byTopic: any = await searchTranscripts(P.recruiter, { q: "Figma prototyping" });
    const hit = byTopic.results.find((r: any) => r.interview_id === e.interviewId);
    expect(hit.candidate.blinded).toBe(true);
    expect(JSON.stringify(hit)).not.toMatch(/Meena|Kapoor/);
    await unblind(P.recruiter, e.applicationId, "Shortlisted, calling today");
    const open: any = await getTranscriptView(P.recruiter, e.interviewId);
    expect(open.candidate.name).toBe("Meena Kapoor");
  });

  it("search finds who talked about a topic (keyword and meaning) and ranks the right interview first", async () => {
    const a = await endedMeetInterview(t, P, jobId, { name: "Asha Verma" });
    setSourceFactory(async () =>
      fixedSource(
        turns([
          ["Ivan Interviewer", "What tools do you use for design?"],
          [
            "Asha Verma",
            "I mostly build Figma prototyping flows and run usability tests with customers.",
          ],
        ]),
        "s1",
      ),
    );
    await fetchForInterview(t.db, t.workspaceId, a.interviewId);
    const b = await endedMeetInterview(t, P, jobId, { name: "Dev Shah" });
    setSourceFactory(async () =>
      fixedSource(
        turns([
          ["Ivan Interviewer", "What did you do last year?"],
          [
            "Dev Shah",
            "I managed warehouse logistics, forklift scheduling and vendor invoices for three depots.",
          ],
        ]),
        "s2",
      ),
    );
    await fetchForInterview(t.db, t.workspaceId, b.interviewId);
    for (const mode of ["keyword", "hybrid"] as const) {
      const r: any = await searchTranscripts(P.recruiter, { q: "Figma prototyping", mode });
      expect(
        r.results.map((x: any) => x.interview_id),
        mode,
      ).toContain(a.interviewId);
      const ids = r.results.map((x: any) => x.interview_id);
      if (mode === "keyword") expect(ids).not.toContain(b.interviewId);
      else if (ids.includes(b.interviewId))
        expect(ids.indexOf(a.interviewId)).toBeLessThan(ids.indexOf(b.interviewId));
      expect(
        r.results
          .find((x: any) => x.interview_id === a.interviewId)
          .snippet.some((s: any) => /Figma/.test(s.text)),
      ).toBe(true);
    }
    const sem: any = await searchTranscripts(P.recruiter, {
      q: "forklift scheduling warehouse",
      mode: "semantic",
    });
    expect(sem.results[0].interview_id).toBe(b.interviewId);
    // an interviewer finds only interviews they sit on (both here), a coordinator is refused
    await expect(searchTranscripts(P.coordinator, { q: "Figma prototyping" })).rejects.toThrow(
      /not allowed/,
    );
    await expect(searchTranscripts(P.agency, { q: "Figma prototyping" })).rejects.toThrow(
      /not allowed/,
    );
    await expect(getTranscriptView(P.viewer, a.interviewId)).rejects.toThrow(/not allowed/);
  });

  it("an interviewer who is not on the panel cannot open a transcript", async () => {
    const e = await endedMeetInterview(t, P, jobId);
    useMeetFixtures();
    await fetchForInterview(t.db, t.workspaceId, e.interviewId);
    await t.db
      .delete((await import("../../src/server/db/schema")).interviewParticipants)
      .where(
        eq(
          (await import("../../src/server/db/schema")).interviewParticipants.interviewId,
          e.interviewId,
        ),
      );
    await expect(getTranscriptView(P.interviewer, e.interviewId)).rejects.toThrow(
      /No such interview/,
    );
    expect(((await getTranscriptView(P.recruiter, e.interviewId)) as any).status).toBe("ready");
  });
});
