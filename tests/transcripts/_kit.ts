/* eslint-disable @typescript-eslint/no-explicit-any */
import { eq } from "drizzle-orm";
import type { Actor } from "../../src/server/ats/ctx";
import type { TestDb } from "../helpers/setup-test-db";
import { addApplicant, STRONG } from "../helpers/screening-kit";
import { interviews } from "../../src/server/db/schema";
import { publicBook, publicSlots } from "../../src/server/interviews/public";
import { createInterview } from "../../src/server/interviews/service";
import { tokenOf } from "../interviews/_kit";
import { MeetSource } from "../../src/server/transcripts/sources/meet";
import { setSourceFactory } from "../../src/server/transcripts/sources";
import { START, meetFixture } from "./fixtures";
import type { InterviewRef, TranscriptSource } from "../../src/server/transcripts/types";

/** Every test interview gets its own meeting code; the fixtures are shifted in time to that interview's window (the adapter only accepts a conference inside it). */
const shifts = new Map<string, number>();
let codeSeq = 0;
const nextCode = () => {
  const n = ++codeSeq;
  const l = (k: number) => String.fromCharCode(97 + ((((n >> k) % 26) + 26) % 26));
  return `${l(0)}${l(1)}${l(2)}-${l(3)}${l(4)}${l(5)}${l(6)}-${l(7)}${l(8)}${l(9)}`;
};
const shiftBy = (b: unknown, ms: number) =>
  JSON.parse(
    JSON.stringify(b).replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, (d) =>
      new Date(Date.parse(d) + ms).toISOString(),
    ),
  );
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
export function meetHttp() {
  let ms = 0;
  return async (url: string) => {
    const code = /meeting_code%20%3D%20%22([a-z-]+)%22/i.exec(url)?.[1];
    if (code) ms = shifts.get(code) ?? 0;
    if (url.includes("/conferenceRecords?")) return json(shiftBy(meetFixture.records, ms));
    if (url.endsWith("/transcripts")) return json(shiftBy(meetFixture.transcripts, ms));
    if (url.includes("/participants")) return json(shiftBy(meetFixture.participants, ms));
    if (url.includes("pageToken=page2")) return json(shiftBy(meetFixture.entriesPage2, ms));
    if (url.includes("/entries")) return json(shiftBy(meetFixture.entriesPage1, ms));
    return json({}, 404);
  };
}
export const fakeMeet = () =>
  new MeetSource(
    meetHttp() as any,
    async () => "tok",
    () => Date.parse(START) + 40 * 60_000,
  );
export const useMeetFixtures = (src: () => TranscriptSource = fakeMeet) =>
  setSourceFactory(async (_d, _w, id) => (id === "meet" ? src() : null));

/** An interview for a new applicant: booked through the public page (with or without consent), then moved to Google Meet and to a time that has just ended. */
export async function endedMeetInterview(
  t: TestDb,
  P: Record<string, Actor>,
  jobId: string,
  o: { name?: string; consent?: boolean; endedMinutesAgo?: number; text?: string } = {},
) {
  const a = await addApplicant(P.recruiter, jobId, {
    name: o.name ?? "Priya Nair",
    text: o.text ?? STRONG,
  });
  const iv: any = await createInterview(P.recruiter, {
    application_id: a.applicationId,
    type: "video",
    participants: [{ user_id: P.interviewer.userId!, role: "lead" }],
    mode: "self_schedule",
  });
  const token = tokenOf(iv.schedule_link);
  const { slots } = await publicSlots(t.db, token);
  await publicBook(t.db, token, {
    starts_at: slots[1].starts_at,
    recording_consent: o.consent ?? true,
  });
  const end = new Date(Date.now() - (o.endedMinutesAgo ?? 3) * 60_000);
  const code = nextCode();
  shifts.set(code, end.getTime() - 30 * 60_000 - Date.parse(START));
  await t.db
    .update(interviews)
    .set({
      provider: "google_meet",
      meetingUrl: `https://meet.google.com/${code}`,
      externalEventId: `gcal-event-${code}`,
      externalMeta: { provider_meeting_url: `https://meet.google.com/${code}` },
      startsAt: new Date(end.getTime() - 30 * 60_000),
      endsAt: end,
    })
    .where(eq(interviews.id, iv.id));
  return {
    interviewId: iv.id as string,
    applicationId: a.applicationId,
    candidateId: a.candidateId,
    token,
  };
}
export type { InterviewRef };

/** A source that answers with fixed turns (for search, injection and timing tests). */
export const fixedSource = (
  segments: { speaker: string; startMs: number; endMs: number; text: string }[],
  externalId = "fixed-1",
): TranscriptSource => ({
  id: "meet",
  async fetch() {
    return {
      kind: "ready",
      transcript: {
        source: "meet",
        externalId,
        language: "en",
        durationSec: Math.round(segments[segments.length - 1].endMs / 1000),
        segments,
      },
    };
  },
});
export const turns = (rows: [string, string][], at = 0) => {
  let s = at;
  return rows.map(([speaker, text]) => {
    const seg = { speaker, startMs: s, endMs: s + 20_000, text };
    s += 22_000;
    return seg;
  });
};
