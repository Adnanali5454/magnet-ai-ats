/* eslint-disable @typescript-eslint/no-explicit-any */
import { generateKeyPairSync, createVerify } from "node:crypto";
import { describe, expect, it } from "vitest";
import { LmsSource } from "../../src/server/transcripts/sources/lms";
import { MeetSource, meetingCodeOf } from "../../src/server/transcripts/sources/meet";
import { TeamsSource } from "../../src/server/transcripts/sources/teams";
import { googleDelegatedToken } from "../../src/server/transcripts/sources/google-auth";
import type { InterviewRef } from "../../src/server/transcripts/types";
import { START, lmsText, meetFixture, teamsVtt } from "./fixtures";

const ref = (over: Partial<InterviewRef> = {}): InterviewRef => ({
  interviewId: "i1",
  workspaceId: "w1",
  meetingUrl: "https://meet.google.com/abc-defg-hij",
  externalEventId: "gcal-evt-1",
  externalMeta: null,
  startsAt: new Date(START),
  endsAt: new Date(Date.parse(START) + 1_800_000),
  organizerEmail: "organizer@example.test",
  ...over,
});
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
const NOW = Date.parse(START) + 40 * 60_000;

function meetHttp(over: Partial<Record<string, () => Response>> = {}) {
  const calls: string[] = [];
  const http = async (url: string) => {
    calls.push(url);
    const o = Object.entries(over).find(([k]) => url.includes(k));
    if (o) return o[1]!();
    if (url.includes("/conferenceRecords?")) return json(meetFixture.records);
    if (url.endsWith("/transcripts")) return json(meetFixture.transcripts);
    if (url.includes("/participants")) return json(meetFixture.participants);
    if (url.includes("/entries") && url.includes("pageToken=page2"))
      return json(meetFixture.entriesPage2);
    if (url.includes("/entries")) return json(meetFixture.entriesPage1);
    return json({}, 404);
  };
  return { http, calls };
}

describe("Google Meet adapter (recorded fixtures)", () => {
  it("finds the meeting code, follows pages and names speakers", async () => {
    expect(meetingCodeOf("https://meet.google.com/abc-defg-hij?authuser=1")).toBe("abc-defg-hij");
    expect(meetingCodeOf("https://example.test/x")).toBeNull();
    const { http, calls } = meetHttp();
    const r = await new MeetSource(
      http as any,
      async () => "tok",
      () => NOW,
    ).fetch(ref());
    expect(r.kind).toBe("ready");
    if (r.kind !== "ready") return;
    expect(r.transcript.segments).toHaveLength(8);
    expect(r.transcript.segments[0]).toMatchObject({ speaker: "Ivan Interviewer", startMs: 5000 });
    expect(r.transcript.segments[1].speaker).toBe("Priya Nair");
    expect(r.transcript.language).toBe("en-US");
    expect(r.transcript.externalId).toBe("conferenceRecords/c1/transcripts/t1");
    expect(
      calls.some((c) => c.includes(encodeURIComponent('space.meeting_code = "abc-defg-hij"'))),
    ).toBe(true);
    expect(calls.every((c) => c.startsWith("https://meet.googleapis.com/v2/"))).toBe(true);
  });
  it("says pending while the meeting runs or the transcript is being made, and why when there is none", async () => {
    const running = meetHttp({
      "/conferenceRecords?": () =>
        json({ conferenceRecords: [{ name: "conferenceRecords/c1", startTime: START }] }),
    });
    expect(
      (
        await new MeetSource(
          running.http as any,
          async () => "t",
          () => NOW,
        ).fetch(ref())
      ).kind,
    ).toBe("pending");
    const none = meetHttp({ "/transcripts": () => json({}) });
    const r = await new MeetSource(
      none.http as any,
      async () => "t",
      () => NOW + 20 * 60_000,
    ).fetch(ref());
    expect(r).toMatchObject({ kind: "unavailable" });
    expect((r as any).message).toMatch(/transcription must be turned on/);
    const fresh = await new MeetSource(
      none.http as any,
      async () => "t",
      () => Date.parse(START) + 1_800_000 + 5 * 60_000,
    ).fetch(ref());
    expect(fresh.kind).toBe("pending");
    const making = meetHttp({
      "/transcripts": () => json({ transcripts: [{ name: "x/transcripts/t", state: "STARTED" }] }),
    });
    expect(
      (
        await new MeetSource(
          making.http as any,
          async () => "t",
          () => NOW,
        ).fetch(ref())
      ).kind,
    ).toBe("pending");
  });
  it("explains a refusal, respects the 30 day window and a missing link", async () => {
    const denied = meetHttp({ "/conferenceRecords?": () => json({}, 403) });
    expect(
      (
        (await new MeetSource(
          denied.http as any,
          async () => "t",
          () => NOW,
        ).fetch(ref())) as any
      ).message,
    ).toMatch(/refused access/);
    const old = await new MeetSource(
      meetHttp().http as any,
      async () => "t",
      () => Date.parse(START) + 31 * 86_400_000,
    ).fetch(ref());
    expect((old as any).message).toMatch(/30 days/);
    expect(
      (
        await new MeetSource(meetHttp().http as any, async () => "t").fetch(
          ref({ meetingUrl: null }),
        )
      ).kind,
    ).toBe("unavailable");
    const busy = meetHttp({ "/conferenceRecords?": () => json({}, 503) });
    expect(
      (
        await new MeetSource(
          busy.http as any,
          async () => "t",
          () => NOW,
        ).fetch(ref())
      ).kind,
    ).toBe("pending");
  });
});

describe("Microsoft Teams adapter (recorded fixtures)", () => {
  const http =
    (over: Record<string, () => Response> = {}) =>
    async (url: string) => {
      const o = Object.entries(over).find(([k]) => url.includes(k));
      if (o) return o[1]();
      if (url.includes("/onlineMeetings?")) return json({ value: [{ id: "m1" }] });
      if (url.endsWith("/transcripts"))
        return json({ value: [{ id: "tr1", createdDateTime: START }] });
      if (url.includes("/content"))
        return new Response(teamsVtt, { headers: { "content-type": "text/vtt" } });
      return json({}, 404);
    };
  const r = ref({ meetingUrl: "https://teams.microsoft.com/l/meetup-join/19%3ameeting_x" });
  it("reads WebVTT with speakers", async () => {
    const out = await new TeamsSource(http() as any, async () => "t").fetch(r);
    expect(out.kind).toBe("ready");
    if (out.kind === "ready") {
      expect(out.transcript.segments).toHaveLength(8);
      expect(out.transcript.segments[1].speaker).toBe("Priya Nair");
      expect(out.transcript.externalId).toBe("tr1");
    }
  });
  it("turns a tenant 403 into plain words and needs the organiser", async () => {
    const out = await new TeamsSource(
      http({ "/onlineMeetings?": () => json({}, 403) }) as any,
      async () => "t",
    ).fetch(r);
    expect((out as any).message).toMatch(/OnlineMeetingTranscript\.Read\.All/);
    expect(
      (await new TeamsSource(http() as any, async () => "t").fetch({ ...r, organizerEmail: null }))
        .kind,
    ).toBe("unavailable");
    const none = await new TeamsSource(
      http({ "/transcripts": () => json({ value: [] }) }) as any,
      async () => "t",
    ).fetch({ ...r, endsAt: new Date() });
    expect(none.kind).toBe("pending");
  });
});

describe("LMS adapter (recorded fixtures)", () => {
  const cfg = {
    baseUrl: "https://lms.example.test",
    transcriptsPath: "/api/transcripts",
    apiKey: "k",
  };
  const rr = ref({ externalEventId: "room-9", meetingUrl: "https://lms.example.test/room/9" });
  it("refuses until the path is set, then reads lines", async () => {
    expect(
      (
        (await new LmsSource((async () => json({})) as any, {
          ...cfg,
          transcriptsPath: undefined,
        }).fetch(rr)) as any
      ).message,
    ).toMatch(/not set up/);
    let url = "";
    const http = async (u: string) => (
      (url = u),
      json({ rows: [{ sessionId: "room-9", text: lmsText }], total: 1 })
    );
    const out = await new LmsSource(http as any, cfg).fetch(rr);
    expect(url).toBe("https://lms.example.test/api/transcripts?sessionId=room-9&includeText=true");
    expect(out.kind).toBe("ready");
    if (out.kind === "ready") expect(out.transcript.segments[0].speaker).toBe("Ivan Interviewer");
    expect((await new LmsSource((async () => json({}, 404)) as any, cfg).fetch(rr)).kind).toBe(
      "pending",
    );
    expect((await new LmsSource((async () => json({ rows: [] })) as any, cfg).fetch(rr)).kind).toBe(
      "pending",
    );
    expect((await new LmsSource((async () => json({}, 401)) as any, cfg).fetch(rr)).kind).toBe(
      "unavailable",
    );
  });
});

describe("Google domain wide delegation", () => {
  it("signs a JWT for the interview account and exchanges it (stubbed token endpoint)", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    let assertion = "";
    const ctx: any = {
      credentials: {
        service_account_json: JSON.stringify({
          client_email: "svc@example.test",
          private_key: pem,
        }),
      },
      config: { interviewAccount: "interviews@example.test" },
      fetch: async (_u: string, init: RequestInit) => {
        assertion = new URLSearchParams(String(init.body)).get("assertion")!;
        return json({ access_token: "delegated-token" });
      },
    };
    expect(await googleDelegatedToken(ctx, "scope-x")).toBe("delegated-token");
    const [h, c, s] = assertion.split(".");
    const claims = JSON.parse(Buffer.from(c, "base64url").toString());
    expect(claims).toMatchObject({
      iss: "svc@example.test",
      sub: "interviews@example.test",
      scope: "scope-x",
    });
    expect(
      createVerify("RSA-SHA256").update(`${h}.${c}`).verify(publicKey, Buffer.from(s, "base64url")),
    ).toBe(true);
    await expect(googleDelegatedToken({ ...ctx, credentials: {} }, "s")).rejects.toThrow(
      /service account key/,
    );
  });
});
