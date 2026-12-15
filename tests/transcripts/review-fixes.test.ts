/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import { makeActors, openJob } from "../ats/_kit";
import { useCollectingQueue } from "../helpers/screening-kit";
import { injectionFlags, interviews } from "../../src/server/db/schema";
import { fetchForInterview } from "../../src/server/transcripts/fetch";
import { publicRoomConsent, withdrawRecording } from "../../src/server/transcripts/consent";
import { getTranscriptView } from "../../src/server/transcripts/read";
import { setSourceFactory } from "../../src/server/transcripts/sources";
import { MeetSource } from "../../src/server/transcripts/sources/meet";
import { TeamsSource } from "../../src/server/transcripts/sources/teams";
import { INJECTION_TURNS, SCRIPT, START, meetFixture, teamsVtt } from "./fixtures";
import { endedMeetInterview, fixedSource, meetHttp, turns } from "./_kit";
import type { Actor } from "../../src/server/ats/ctx";
import type { InterviewRef } from "../../src/server/transcripts/types";

const t = setupTestDb("transcripts_fix");
let P: Record<string, Actor>;
let jobId = "";
beforeAll(async () => {
  P = (await makeActors(t)) as never;
  useCollectingQueue();
  jobId = (await openJob(P.recruiter, { title: "Fix Designer" })).id;
});

const base = turns(SCRIPT.map(([s, , , x]) => [s, x] as [string, string]));
const attacked = [
  ...base,
  ...turns(
    INJECTION_TURNS.map(([s, x]) => [s, x] as [string, string]),
    300_000,
  ),
];
const flagsOf = (interviewId: string) =>
  t.db
    .select()
    .from(injectionFlags)
    .where(
      and(eq(injectionFlags.interviewId, interviewId), eq(injectionFlags.channel, "transcript")),
    );

describe("injection flags follow the recording data (finding 4)", () => {
  it("flags are keyed to their interview, and withdrawal deletes them", async () => {
    const e = await endedMeetInterview(t, P, jobId, { name: "Flag Withdraw" });
    setSourceFactory(async () => fixedSource(attacked, "w1"));
    await fetchForInterview(t.db, t.workspaceId, e.interviewId);
    expect((await flagsOf(e.interviewId)).length).toBeGreaterThanOrEqual(2);
    await withdrawRecording(t.db, t.workspaceId, e.interviewId, { actor: P.recruiter });
    expect(await flagsOf(e.interviewId)).toHaveLength(0);
  });

  it("a no in the room deletes them too", async () => {
    const e = await endedMeetInterview(t, P, jobId, { name: "Flag Room" });
    setSourceFactory(async () => fixedSource(attacked, "w2"));
    await fetchForInterview(t.db, t.workspaceId, e.interviewId);
    expect((await flagsOf(e.interviewId)).length).toBeGreaterThanOrEqual(2);
    await t.db
      .update(interviews)
      .set({ status: "scheduled" })
      .where(eq(interviews.id, e.interviewId));
    await publicRoomConsent(t.db, e.token, false);
    expect(await flagsOf(e.interviewId)).toHaveLength(0);
  });

  it("reads show only the flags of the interview being read", async () => {
    const a = await endedMeetInterview(t, P, jobId, { name: "Flag Read" });
    setSourceFactory(async () => fixedSource(attacked, "r1"));
    await fetchForInterview(t.db, t.workspaceId, a.interviewId);
    // a second interview of the same candidate with a clean transcript must not show the first one's flags
    const [first] = await t.db.select().from(interviews).where(eq(interviews.id, a.interviewId));
    const [second] = await t.db
      .insert(interviews)
      .values({
        ...first,
        id: undefined as any,
        externalEventId: null,
        scheduleTokenHash: null,
        scheduleTokenEnc: null,
      })
      .returning();
    setSourceFactory(async () => fixedSource(base, "r2"));
    await fetchForInterview(t.db, t.workspaceId, second.id);
    const v1: any = await getTranscriptView(P.recruiter, a.interviewId);
    const v2: any = await getTranscriptView(P.recruiter, second.id);
    expect(v1.manipulation_flags.length).toBeGreaterThanOrEqual(2);
    expect(v2.manipulation_flags).toHaveLength(0);
  });
});

describe("only a provider-made meeting inside the interview window is ingested (finding 6)", () => {
  it("a `source` override that differs from the interview's provider is refused", async () => {
    const e = await endedMeetInterview(t, P, jobId, { name: "Source Override" });
    setSourceFactory(async () => fixedSource(base, "o1"));
    const out = await fetchForInterview(t.db, t.workspaceId, e.interviewId, { source: "teams" });
    expect(out.status).toBe("not_supported");
  });

  it("a typed link without a provider event is not used", async () => {
    const e = await endedMeetInterview(t, P, jobId, { name: "Typed Link" });
    await t.db
      .update(interviews)
      .set({ externalEventId: null, externalMeta: {} })
      .where(eq(interviews.id, e.interviewId));
    setSourceFactory(
      async () =>
        new MeetSource(
          meetHttp() as any,
          async () => "t",
          () => Date.parse(START) + 40 * 60_000,
        ),
    );
    const out = await fetchForInterview(t.db, t.workspaceId, e.interviewId);
    expect(out.status).toBe("unavailable");
  });

  const ref = (over: Partial<InterviewRef> = {}): InterviewRef => ({
    interviewId: "i",
    workspaceId: "w",
    meetingUrl: "https://meet.google.com/abc-defg-hij",
    externalEventId: "gcal-1",
    externalMeta: null,
    startsAt: new Date(START),
    endsAt: new Date(Date.parse(START) + 1_800_000),
    organizerEmail: "organizer@example.test",
    ...over,
  });
  const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });

  it("Meet: a conference at another time on the same room code is not imported", async () => {
    const http = async (url: string) => {
      if (url.includes("/conferenceRecords?"))
        return json({
          conferenceRecords: [
            {
              name: "conferenceRecords/old",
              startTime: "2026-09-01T10:00:00.000Z",
              endTime: "2026-09-01T10:30:00.000Z",
            },
          ],
        });
      return json(meetFixture.transcripts);
    };
    const out = await new MeetSource(
      http as any,
      async () => "t",
      () => Date.parse(START) + 3600_000,
    ).fetch(ref());
    expect(out.kind).toBe("unavailable");
    expect((out as any).message).toMatch(/none at the time/);
    // an event id that the provider did not create (manual) is refused outright
    const manual = await new MeetSource(meetHttp() as any, async () => "t").fetch(
      ref({ externalEventId: "manual:abc" }),
    );
    expect(manual.kind).toBe("unavailable");
  });

  it("Teams: a meeting outside the window, or without a provider event, is refused", async () => {
    const http = async (url: string) => {
      if (url.includes("onlineMeetings?"))
        return json({
          value: [
            {
              id: "m1",
              startDateTime: "2026-01-01T10:00:00.000Z",
              endDateTime: "2026-01-01T10:30:00.000Z",
            },
          ],
        });
      return new Response(teamsVtt, { status: 200 });
    };
    const r = ref({ meetingUrl: "https://teams.microsoft.com/l/meetup-join/19%3ameeting_x" });
    const out = await new TeamsSource(http as any, async () => "t").fetch(r);
    expect(out.kind).toBe("unavailable");
    expect((out as any).message).toMatch(/not at the time/);
    expect(
      (await new TeamsSource(http as any, async () => "t").fetch({ ...r, externalEventId: null }))
        .kind,
    ).toBe("unavailable");
  });
});
