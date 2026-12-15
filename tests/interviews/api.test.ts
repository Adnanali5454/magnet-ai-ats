/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import { makeActors, openJob } from "../ats/_kit";
import { addApplicant, STRONG, useCollectingQueue } from "../helpers/screening-kit";
import { makeKeys, mcp, tokenOf, v1 } from "./_kit";
import { consents, interviews, webhookDeliveriesOut } from "../../src/server/db/schema";
import { createSubscription } from "../../src/server/webhooks/outbound";
import { publicBook, publicInfo, publicSlots } from "../../src/server/interviews/public";
import type { Actor } from "../../src/server/ats/ctx";

const t = setupTestDb("interviews");
let P: Record<string, Actor>;
let K: Record<string, string> = {};
let jobId = "";
const apps: string[] = [];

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
  jobId = (await openJob(P.recruiter, { title: "Interview API Role" })).id;
  for (let i = 0; i < 4; i++)
    apps.push(
      (await addApplicant(P.recruiter, jobId, { name: `Iv Person ${i}`, text: STRONG }))
        .applicationId,
    );
  await createSubscription(
    t.db,
    t.workspaceId,
    { userId: P.admin.userId!, label: "t" },
    {
      url: "https://hooks.example.test/iv",
      events: ["interview.scheduled", "interview.cancelled"],
    },
  );
});

async function newInterview(app: string, over: Record<string, unknown> = {}) {
  const r = await v1(K.recruiter, "POST", "/interviews", {
    application_id: app,
    type: "video",
    participants: [{ user_id: P.interviewer.userId, role: "lead" }],
    mode: "self_schedule",
    ...over,
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.data;
}

describe("interviews REST and candidate booking", () => {
  it("creates a self-schedule request, the candidate books with recording consent, and webhook + audit exist", async () => {
    const iv = await newInterview(apps[0]);
    expect(iv.status).toBe("requested");
    expect(iv.schedule_link).toContain("/schedule/");
    const token = tokenOf(iv.schedule_link);
    const info = await publicInfo(t.db, token);
    expect(info.can_book).toBe(true);
    expect(JSON.stringify(info)).not.toMatch(/example\.test|@|phone/i);
    const { slots } = await publicSlots(t.db, token);
    expect(slots.length).toBeGreaterThan(3);
    const booked = await publicBook(t.db, token, {
      starts_at: slots[1].starts_at,
      recording_consent: true,
    });
    expect(booked.status).toBe("scheduled");
    expect(booked.recording.agreed).toBe(true);
    const [row] = await t.db.select().from(interviews).where(eq(interviews.id, iv.id));
    expect(row.recordingEnabled).toBe(true);
    expect(row.recordingConsentId).toBeTruthy();
    const cs = await t.db.select().from(consents).where(eq(consents.purpose, "recording"));
    expect(cs.length).toBeGreaterThan(0);
    const hooks = await t.db.select().from(webhookDeliveriesOut);
    expect(hooks.some((h) => h.eventType === "interview.scheduled")).toBe(true);
  });

  it("no consent means no recording; replaying the same booking is safe", async () => {
    const iv = await newInterview(apps[1]);
    const token = tokenOf(iv.schedule_link);
    const { slots } = await publicSlots(t.db, token);
    const a = await publicBook(t.db, token, {
      starts_at: slots[2].starts_at,
      recording_consent: false,
    });
    const b = await publicBook(t.db, token, {
      starts_at: slots[2].starts_at,
      recording_consent: false,
    });
    expect(a.recording.agreed).toBe(false);
    expect(b.starts_at).toBe(a.starts_at);
    const [row] = await t.db.select().from(interviews).where(eq(interviews.id, iv.id));
    expect(row.recordingEnabled).toBe(false);
    expect(row.recordingConsentId).toBeNull();
  });

  it("refuses booking without an explicit recording answer, a bad token and a time that was not offered", async () => {
    const iv = await newInterview(apps[2]);
    const token = tokenOf(iv.schedule_link);
    const { slots } = await publicSlots(t.db, token);
    await expect(publicBook(t.db, token, { starts_at: slots[0].starts_at })).rejects.toThrow();
    await expect(publicInfo(t.db, "x".repeat(43))).rejects.toThrow(/not valid/);
    await expect(publicInfo(t.db, "short")).rejects.toThrow(/not valid/);
    const odd = new Date(new Date(slots[0].starts_at).getTime() + 7 * 60_000).toISOString();
    await expect(
      publicBook(t.db, token, { starts_at: odd, recording_consent: false }),
    ).rejects.toThrow(/one of the times/);
  });

  it("reschedule uses a change, stops at the limit; cancel works and frees the time", async () => {
    const iv = await newInterview(apps[3], { max_reschedules: 1 });
    const token = tokenOf(iv.schedule_link);
    const { slots } = await publicSlots(t.db, token);
    await publicBook(t.db, token, { starts_at: slots[3].starts_at, recording_consent: false });
    const moved = await publicBook(t.db, token, {
      starts_at: slots[5].starts_at,
      recording_consent: false,
    });
    expect(moved.starts_at).toBe(new Date(slots[5].starts_at).toISOString());
    expect(moved.can_reschedule).toBe(false);
    await expect(
      publicBook(t.db, token, { starts_at: slots[6].starts_at, recording_consent: false }),
    ).rejects.toThrow(/used all your changes/);
    const { publicCancel } = await import("../../src/server/interviews/public");
    const c = await publicCancel(t.db, token, "got another offer");
    expect(c.status).toBe("cancelled");
    const hooks = await t.db.select().from(webhookDeliveriesOut);
    expect(hooks.some((h) => h.eventType === "interview.cancelled")).toBe(true);
  });

  it("staff list, get, kit and slot suggestions; dry run changes nothing", async () => {
    const list = await v1(K.recruiter, "GET", "/interviews?limit=50");
    expect(list.body.data.items.length).toBeGreaterThanOrEqual(3);
    const before = list.body.data.items.length;
    const dry = await v1(K.recruiter, "POST", "/interviews", {
      application_id: apps[0],
      type: "video",
      participants: [{ user_id: P.interviewer.userId }],
      mode: "self_schedule",
      dry_run: true,
    });
    expect(dry.status).toBe(201);
    const after = await v1(K.recruiter, "GET", "/interviews?limit=50");
    expect(after.body.data.items.length).toBe(before);
    const sug = await v1(K.recruiter, "POST", "/interviews/slots", {
      duration_min: 45,
      participants: [P.interviewer.userId],
    });
    expect(sug.body.data.slots.length).toBeGreaterThan(3);
    const kit = await v1(K.recruiter, "GET", `/interviews/${list.body.data.items[0].id}/kit`);
    expect(kit.status).toBe(200);
  });

  it("roles: agency is refused everywhere, interviewer sees only their own, viewer cannot write", async () => {
    expect((await v1(K.agency, "GET", "/interviews")).status).toBe(403);
    const mine = await v1(K.interviewer, "GET", "/interviews");
    expect(mine.status).toBe(200);
    expect(
      mine.body.data.items.every((i: any) =>
        i.participants.some((p: any) => p.user_id === P.interviewer.userId),
      ),
    ).toBe(true);
    const w = await v1(K.viewer, "POST", "/interviews", {
      application_id: apps[0],
      participants: [],
    });
    expect(w.status).toBe(403);
  });
});

describe("interviews MCP", () => {
  it("writes default to dry run and change nothing; dry_run=false does it", async () => {
    const args = {
      application_id: apps[0],
      participants: [{ user_id: P.interviewer.userId }],
      mode: "self_schedule",
    };
    const before = (await t.db.select().from(interviews)).length;
    const d = await mcp(K.recruiter, "interviews_schedule", args);
    expect(d.isError).toBe(false);
    expect((await t.db.select().from(interviews)).length).toBe(before);
    const real = await mcp(K.recruiter, "interviews_schedule", { ...args, dry_run: false });
    expect(real.isError, JSON.stringify(real.data)).toBe(false);
    expect((await t.db.select().from(interviews)).length).toBe(before + 1);
    const got = await mcp(K.recruiter, "interviews_list", {});
    expect(got.data.items.length).toBeGreaterThan(0);
    expect((await mcp(K.agency, "interviews_list", {})).isError).toBe(true);
  });
});

describe("pass mark: a candidate books in under 60 seconds (public API flow, measured)", () => {
  it("link open, slots, booking and the confirmation read take well under a minute", async () => {
    const { scheduleBook, scheduleInfo, scheduleSlots } =
      await import("../../src/server/api/interviews-public-http");
    const { resetGuards } = await import("../../src/server/careers/guards");
    resetGuards();
    const iv = await newInterview(apps[0], { max_reschedules: 3 });
    const token = tokenOf(iv.schedule_link);
    const req = (body?: unknown) =>
      new Request("http://localhost:4100/x", {
        method: body ? "POST" : "GET",
        body: body ? JSON.stringify(body) : undefined,
      });
    const t0 = performance.now();
    const info: any = await (await scheduleInfo(req(), token)).json();
    const slots: any = await (await scheduleSlots(req(), token)).json();
    const t1 = performance.now();
    const res = await scheduleBook(
      req({ starts_at: slots.slots[2].starts_at, recording_consent: true }),
      token,
    );
    const done: any = await res.json();
    const t2 = performance.now();
    expect(info.can_book).toBe(true);
    expect(res.status).toBe(200);
    expect(done.status).toBe("scheduled");
    const open = Math.round(t1 - t0);
    const total = Math.round(t2 - t0);
    console.log(
      `BOOKING_API_TIMING link open + slots ${open} ms, booking confirmed ${total} ms in total (limit 60000 ms)`,
    );
    expect(total).toBeLessThan(60_000);
    // a human needs time to read and click: even with 30 seconds of that, the server side is a rounding error
    expect(total + 30_000).toBeLessThan(60_000);
  });
});
