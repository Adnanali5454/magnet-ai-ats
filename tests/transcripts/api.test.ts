/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import { makeActors, openJob } from "../ats/_kit";
import { useCollectingQueue } from "../helpers/screening-kit";
import { makeKeys, mcp, v1 } from "../interviews/_kit";
import { endedMeetInterview, fixedSource, turns, useMeetFixtures } from "./_kit";
import { fetchForInterview } from "../../src/server/transcripts/fetch";
import { runInsightsJob } from "../../src/server/transcripts/insights";
import { setSourceFactory } from "../../src/server/transcripts/sources";
import { scheduleRoomConsent, scheduleInfo } from "../../src/server/api/interviews-public-http";
import { interviews, scorecardDrafts, scorecards } from "../../src/server/db/schema";
import { resetGuards } from "../../src/server/careers/guards";
import { buildOpenApi } from "../../src/server/rest/openapi";
import { PHONE_SCRIPT } from "./fixtures";
import type { Actor } from "../../src/server/ats/ctx";

const t = setupTestDb("transcripts");
let P: Record<string, Actor>;
let K: Record<string, string> = {};
let iv = "";
let app = "";
let token = "";

beforeAll(async () => {
  P = (await makeActors(t)) as never;
  useCollectingQueue();
  K = await makeKeys(t, P, [
    "admin",
    "recruiter",
    "interviewer",
    "agency",
    "viewer",
    "coordinator",
  ]);
  const job = (await openJob(P.recruiter, { title: "API Designer" })).id;
  const e = await endedMeetInterview(t, P, job);
  iv = e.interviewId;
  app = e.applicationId;
  token = e.token;
  useMeetFixtures();
  await fetchForInterview(t.db, t.workspaceId, iv);
  await runInsightsJob(t.db, iv);
});

describe("transcripts REST", () => {
  it("transcript, insights and the draft are served with labels; reads are audited", async () => {
    const tr = await v1(K.recruiter, "GET", `/interviews/${iv}/transcript`);
    expect(tr.status).toBe(200);
    expect(tr.body.data.status).toBe("ready");
    expect(tr.body.data.segments.length).toBe(8);
    expect(tr.body.data.consent.allowed).toBe(true);
    expect(tr.body.data.highlights.length).toBeGreaterThan(0);
    const ins = await v1(K.interviewer, "GET", `/interviews/${iv}/insights`);
    expect(ins.status).toBe(200);
    expect(ins.body.data.draft.label).toMatch(/AI DRAFT/);
    expect(ins.body.data.note).toMatch(/not a score/);
    const an = await v1(K.recruiter, "GET", "/interviews/analytics");
    const ivan = an.body.data.interviewers.find((x: any) => x.name === "Ivan Interviewer");
    expect(ivan.question_coverage_pct).toBeGreaterThanOrEqual(0);
    expect(ivan.interviewer_talk_share_pct).toBeLessThan(50);
    const { auditLog } = await import("../../src/server/db/schema");
    const rows = await t.db.select().from(auditLog);
    expect(rows.some((r) => r.action === "transcript.read")).toBe(true);
    expect(rows.some((r) => r.action === "insights.read")).toBe(true);
  });

  it("roles: admin, recruiter and the interviewer on the panel read; coordinator, viewer and agency do not", async () => {
    for (const k of ["coordinator", "viewer", "agency"])
      expect((await v1(K[k], "GET", `/interviews/${iv}/transcript`)).status, k).toBe(403);
    expect((await v1(K.admin, "GET", `/interviews/${iv}/transcript`)).status).toBe(200);
    expect((await v1(K.interviewer, "GET", `/interviews/${iv}/transcript`)).status).toBe(200);
    expect(
      (await v1(K.interviewer, "POST", `/interviews/${iv}/insights/generate`, {})).status,
    ).toBe(403);
    expect((await v1(K.viewer, "GET", "/transcripts/search?q=figma")).status).toBe(403);
  });

  it("speaker fixes recompute talk time; dismissing the draft does not touch scorecards", async () => {
    const tr = (await v1(K.recruiter, "GET", `/interviews/${iv}/transcript`)).body.data;
    const dry = await v1(K.recruiter, "PUT", `/transcripts/${tr.transcript.id}/speakers`, {
      map: { "Priya Nair": "other" },
      dry_run: true,
    });
    expect(dry.body.data.dry_run).toBe(true);
    const before = (await v1(K.recruiter, "GET", `/interviews/${iv}/insights`)).body.data.insights
      .talk_time;
    const fix = await v1(K.recruiter, "PUT", `/transcripts/${tr.transcript.id}/speakers`, {
      map: { "Priya Nair": "other" },
    });
    expect(fix.body.data.talk_time.candidate_ms).toBe(0);
    expect(before.candidate_ms).toBeGreaterThan(0);
    await v1(K.recruiter, "PUT", `/transcripts/${tr.transcript.id}/speakers`, {
      map: { "Priya Nair": "candidate" },
    });
    const d = (await v1(K.interviewer, "GET", `/interviews/${iv}/insights`)).body.data.draft;
    const s = await v1(K.interviewer, "POST", `/scorecard-drafts/${d.id}/status`, {
      status: "used",
    });
    expect(s.body.data.status).toBe("used");
    expect(
      (await t.db.select().from(scorecardDrafts).where(eq(scorecardDrafts.id, d.id)))[0].status,
    ).toBe("used");
    expect(await t.db.select().from(scorecards).where(eq(scorecards.interviewId, iv))).toHaveLength(
      0,
    );
  });

  it("upload, fetch and generate honour dry run; sources are listed; the OpenAPI file has the new paths", async () => {
    const f = await v1(K.recruiter, "POST", `/interviews/${iv}/transcript/fetch`, {
      dry_run: true,
    });
    expect(f.body.data.dry_run).toBe(true);
    const g = await v1(K.recruiter, "POST", `/interviews/${iv}/insights/generate`, {
      dry_run: true,
    });
    expect(g.body.data.dry_run).toBe(true);
    const up = await v1(K.recruiter, "POST", `/interviews/${iv}/transcript/upload`, {
      filename: "c.txt",
      content_type: "text/plain",
      data_base64: Buffer.from(PHONE_SCRIPT).toString("base64"),
      dry_run: true,
    });
    expect(up.body.data.provider).toBe("mock");
    const src = await v1(K.recruiter, "GET", "/transcripts/sources");
    expect(src.body.data.upload.mock).toBe(true);
    expect(src.body.data.sources).toHaveLength(3);
    const paths = Object.keys((buildOpenApi() as any).paths);
    for (const p of [
      "/interviews/{id}/transcript",
      "/interviews/{id}/insights",
      "/transcripts/search",
      "/interviews",
      "/interviews/{id}/scorecard",
    ])
      expect(paths.some((x) => x.endsWith(p))).toBe(true);
  });

  it("search over REST", async () => {
    const r = await v1(K.recruiter, "GET", "/transcripts/search?q=Figma%20prototypes&mode=keyword");
    expect(r.status).toBe(200);
    expect(r.body.data.results[0].interview_id).toBe(iv);
  });

  it("delete is a dry run first, then removes the transcript and the AI notes but not human scorecards", async () => {
    setSourceFactory(async () =>
      fixedSource(
        turns([
          ["Ivan Interviewer", "Hello there candidate?"],
          ["Priya Nair", "I designed things."],
        ]),
        "x2",
      ),
    );
    const job = (await openJob(P.recruiter, { title: "Second Role" })).id;
    const e2 = await endedMeetInterview(t, P, job);
    await fetchForInterview(t.db, t.workspaceId, e2.interviewId);
    const tid = (await v1(K.recruiter, "GET", `/interviews/${e2.interviewId}/transcript`)).body.data
      .transcript.id;
    expect(
      (await v1(K.recruiter, "POST", `/transcripts/${tid}/delete`, { dry_run: true })).body.data
        .dry_run,
    ).toBe(true);
    expect(
      (await v1(K.recruiter, "GET", `/interviews/${e2.interviewId}/transcript`)).body.data.status,
    ).toBe("ready");
    expect((await v1(K.interviewer, "POST", `/transcripts/${tid}/delete`, {})).status).toBe(403);
    expect((await v1(K.recruiter, "POST", `/transcripts/${tid}/delete`, {})).status).toBe(200);
    expect(
      (await v1(K.recruiter, "GET", `/interviews/${e2.interviewId}/transcript`)).body.data.status,
    ).toBe("none");
  });
});

describe("transcripts MCP", () => {
  it("reads work, writes default to dry run, agency is refused", async () => {
    const g = await mcp(K.recruiter, "transcripts_get", { interview_id: iv });
    expect(g.isError).toBe(false);
    expect(g.data.segments.length).toBe(8);
    expect(g.data.status).toBe("ready");
    const i = await mcp(K.recruiter, "transcripts_insights", { interview_id: iv });
    expect(i.data.draft.label).toMatch(/AI DRAFT/);
    const d = await mcp(K.recruiter, "transcripts_generate_insights", { interview_id: iv });
    expect(d.data.dry_run).toBe(true);
    const real = await mcp(K.recruiter, "transcripts_generate_insights", {
      interview_id: iv,
      dry_run: false,
    });
    expect(real.data.ok).toBe(true);
    const s = await mcp(K.recruiter, "transcripts_search", {
      q: "Figma prototypes",
      mode: "keyword",
    });
    expect(s.data.results.length).toBeGreaterThan(0);
    expect((await mcp(K.agency, "transcripts_get", { interview_id: iv })).isError).toBe(true);
    const c = await mcp(K.recruiter, "transcripts_record_consent", {
      interview_id: iv,
      agreed: false,
      evidence: "Candidate said no by email on Monday",
    });
    expect(c.data.dry_run).toBe(true);
    expect(
      (await t.db.select().from(interviews).where(eq(interviews.id, iv)))[0].recordingEnabled,
    ).toBe(true);
  });
});

describe("room consent over the public door", () => {
  it("shows the second question near the start, rate limits, and a no deletes the recording data", async () => {
    resetGuards();
    await t.db
      .update(interviews)
      .set({
        startsAt: new Date(Date.now() - 5 * 60_000),
        endsAt: new Date(Date.now() + 25 * 60_000),
      })
      .where(eq(interviews.id, iv));
    const info: any = await (await scheduleInfo(new Request("http://x/"), token)).json();
    expect(info.recording.agreed).toBe(true);
    expect(info.recording.room_window_open).toBe(true);
    expect(info.recording.room_answer).toBeNull();
    const bad = await scheduleRoomConsent(
      new Request("http://x/", { method: "POST", body: JSON.stringify({ agree: "yes" }) }),
      token,
    );
    expect(bad.status).toBe(400);
    const ok = await scheduleRoomConsent(
      new Request("http://x/", { method: "POST", body: JSON.stringify({ agree: false }) }),
      token,
    );
    expect(ok.status).toBe(200);
    expect((await v1(K.recruiter, "GET", `/interviews/${iv}/transcript`)).body.data.status).toBe(
      "none",
    );
    resetGuards();
    let last = 200;
    for (let n = 0; n < 40; n++)
      last = (
        await scheduleRoomConsent(
          new Request("http://x/", {
            method: "POST",
            headers: { "x-forwarded-for": "9.9.9.9" },
            body: JSON.stringify({ agree: false }),
          }),
          token,
        )
      ).status;
    expect(last).toBe(429);
    void app;
  });
});
