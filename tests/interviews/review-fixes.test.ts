/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import { makeActors, openJob, reasonId } from "../ats/_kit";
import { addApplicant, queue, STRONG, useCollectingQueue } from "../helpers/screening-kit";
import { makeKeys, v1, tokenOf } from "./_kit";
import { applicationEvents, interviewerLoad, interviews } from "../../src/server/db/schema";
import {
  cancelOpenInterviewsFor,
  createInterview,
  placeInterview,
  computeSlots,
} from "../../src/server/interviews/service";
import { publicBook, publicInfo, publicSlots } from "../../src/server/interviews/public";
import { getMyScorecard, saveScorecard } from "../../src/server/interviews/scorecards";
import { getPanelKit } from "../../src/server/interviews/kit";
import { loadPeople } from "../../src/server/interviews/people";
import { DEFAULT_WORKING_HOURS } from "../../src/server/interviews/slots";
import { interviewSweep } from "../../src/server/interviews/sweep";
import {
  callNext,
  createDrive,
  driveBoard,
  listDrives,
  registerWalkIn,
} from "../../src/server/interviews/drives";
import { rejectApplication } from "../../src/server/ats/applications";
import { setCalendarFactory } from "../../src/server/calendar";
import { GoogleCalendar } from "../../src/server/calendar/google";
import { MicrosoftCalendar } from "../../src/server/calendar/microsoft";
import { resetGuards } from "../../src/server/careers/guards";
import { checkinSubmit, resetCheckinGuards } from "../../src/server/api/interviews-public-http";
import { upsertUser } from "../../src/server/services/bootstrap";
import type { Actor } from "../../src/server/ats/ctx";

const t = setupTestDb("interviews_fix");
let P: Record<string, Actor>;
let K: Record<string, string> = {};
let jobId = "";

beforeAll(async () => {
  P = (await makeActors(t)) as never;
  useCollectingQueue();
  K = await makeKeys(t, P, ["admin", "recruiter", "interviewer", "manager"]);
  jobId = (await openJob(P.recruiter, { title: "Review Fix Role" })).id;
});

let seq = 0;
async function applicant() {
  return addApplicant(P.recruiter, jobId, { name: `Fix Person ${++seq}`, text: STRONG });
}
/** a booked interview: created as self-schedule, then booked through the public page */
async function booked(
  appId: string,
  participants: { user_id: string; role?: string }[],
  over: any = {},
) {
  const iv: any = await createInterview(P.recruiter, {
    application_id: appId,
    type: "video",
    participants: participants as any,
    mode: "self_schedule",
    ...over,
  });
  const token = tokenOf(iv.schedule_link);
  const { slots } = await publicSlots(t.db, token);
  await publicBook(t.db, token, { starts_at: slots[0].starts_at, recording_consent: false });
  return { id: iv.id as string, token, slots };
}
const ids = (rows: any[]) => rows.map((r) => r.type);

describe("blind until submit on the timeline (finding 1)", () => {
  it("the event never carries ratings or comments; a panelist who has not submitted does not see it", async () => {
    const a = await applicant();
    const iv = await booked(a.applicationId, [
      { user_id: P.interviewer.userId!, role: "lead" },
      { user_id: P.recruiter.userId! },
    ]);
    const card: any = await getMyScorecard(P.recruiter, iv.id);
    await saveScorecard(P.recruiter, iv.id, {
      ratings: card.criteria.map((c: any) => ({
        key: c.key,
        score: 5,
        evidence: "SECRET-EVIDENCE",
      })),
      recommendation: "strong_yes",
      summary: "SECRET-SUMMARY",
      submit: true,
    });
    // the interviewer sits on the panel and has not submitted: the event is hidden entirely
    const hidden = await v1(K.interviewer, "GET", `/candidates/${a.candidateId}/timeline`);
    expect(JSON.stringify(hidden.body)).not.toMatch(/SECRET/);
    expect(
      (hidden.body.data ?? []).filter((e: any) => e.type === "scorecard_submitted"),
    ).toHaveLength(0);
    // the admin sees that a scorecard was submitted, and for which stage, but not what it said
    const seen = await v1(K.admin, "GET", `/candidates/${a.candidateId}/timeline`);
    expect(seen.status).toBe(200);
    const ev = (seen.body.data as any[]).find((e) => e.type === "scorecard_submitted");
    expect(ev).toBeTruthy();
    expect(JSON.stringify(seen.body)).not.toMatch(/SECRET/);
    expect(ev.data.ratings).toBeUndefined();
    expect(ev.data.recommendation).toBeUndefined();
    expect(ev.data.recommender).toBeTruthy();
    // the raw row is minimal too
    const [row] = await t.db
      .select()
      .from(applicationEvents)
      .where(
        and(
          eq(applicationEvents.applicationId, a.applicationId),
          eq(applicationEvents.type, "scorecard_submitted"),
        ),
      );
    expect(JSON.stringify(row.data)).not.toMatch(/SECRET|ratings/);
  });

  it("events written before the rule are stripped when read", async () => {
    const a = await applicant();
    const iv = await booked(a.applicationId, [{ user_id: P.interviewer.userId!, role: "lead" }]);
    await t.db.insert(applicationEvents).values({
      workspaceId: t.workspaceId,
      candidateId: a.candidateId,
      applicationId: a.applicationId,
      jobId,
      type: "scorecard_submitted",
      data: {
        interview_id: iv.id,
        stage: "Screen",
        ratings: [{ key: "x", score: 1, comment: "LEGACY-LEAK" }],
        recommendation: "no",
        comment: "LEGACY-LEAK",
      },
    });
    // the interviewer has not submitted, so even the stripped event is hidden; the admin gets the stripped one
    const seen = await v1(K.admin, "GET", `/candidates/${a.candidateId}/timeline`);
    expect(JSON.stringify(seen.body)).not.toMatch(/LEGACY-LEAK/);
    const mine = await v1(K.interviewer, "GET", `/candidates/${a.candidateId}/timeline`);
    expect(JSON.stringify(mine.body)).not.toMatch(/LEGACY-LEAK/);
  });
});

describe("busy time and limits count finished interviews (finding 2)", () => {
  it("a completed interview still counts for the day", async () => {
    const a = await applicant();
    const iv = await booked(a.applicationId, [{ user_id: P.interviewer.userId!, role: "lead" }]);
    await t.db.update(interviews).set({ status: "completed" }).where(eq(interviews.id, iv.id));
    const [row] = await t.db.select().from(interviews).where(eq(interviews.id, iv.id));
    const people = await loadPeople(
      t.db,
      t.workspaceId,
      [P.interviewer.userId!],
      { from: row.startsAt!.getTime() - 3600_000, to: row.endsAt!.getTime() + 3600_000 },
      { calendars: false },
    );
    expect(people[0].interviews.some((b) => b.start === row.startsAt!.getTime())).toBe(true);
  });
});

describe("the fixed-time override is for admins and recruiters (finding 3)", () => {
  it("a coordinator cannot override working hours when creating a fixed interview", async () => {
    const a = await applicant();
    const night = new Date(Date.now() + 5 * 86_400_000);
    night.setUTCHours(21, 0, 0, 0);
    const body = {
      application_id: a.applicationId,
      type: "video" as const,
      participants: [{ user_id: P.interviewer.userId!, role: "lead" as const }],
      mode: "fixed" as const,
      meeting_url: "https://meet.example.test/fix",
      start: night.toISOString(),
      override: true,
    };
    await expect(createInterview(P.coordinator, body)).rejects.toThrow();
    const ok: any = await createInterview(P.recruiter, body);
    expect(ok.status).toBe("scheduled");
  });
});

describe("free/busy fails closed for candidates (finding 5)", () => {
  const stubBlocked = () =>
    setCalendarFactory(
      async () =>
        ({
          id: "google_meet",
          label: "x",
          supportsFreeBusy: true,
          freeBusy: async () => ({}), // the mailbox is missing from the answer: unknown
          createEvent: async (i: any) => ({
            externalId: `e-${i.idempotencyKey}`,
            meetingUrl: "https://meet.google.com/aaa-bbbb-ccc",
          }),
          updateEvent: async () => ({ externalId: "e" }),
          cancelEvent: async () => {},
          getEvent: async () => ({ externalId: "e", status: "confirmed" }),
        }) as any,
    );

  it("one unreadable mailbox does not hide the others in the provider answers", async () => {
    const g = new GoogleCalendar(
      (async () =>
        new Response(
          JSON.stringify({
            calendars: {
              "a@example.test": {
                busy: [{ start: "2026-11-02T10:00:00Z", end: "2026-11-02T11:00:00Z" }],
              },
              "b@example.test": { errors: [{ reason: "notFound" }] },
            },
          }),
        )) as any,
      async () => "tok",
    );
    const res = await g.freeBusy(["a@example.test", "b@example.test"], new Date(), new Date());
    expect(res["a@example.test"]).toHaveLength(1);
    expect("b@example.test" in res).toBe(false);
    const m = new MicrosoftCalendar(
      (async () =>
        new Response(
          JSON.stringify({
            value: [
              { scheduleId: "a@example.test", scheduleItems: [] },
              { scheduleId: "b@example.test", error: { message: "x" } },
            ],
          }),
        )) as any,
      async () => "tok",
    );
    const r2 = await m.freeBusy(["a@example.test", "b@example.test"], new Date(), new Date());
    expect("a@example.test" in r2).toBe(true);
    expect("b@example.test" in r2).toBe(false);
  });

  it("the public page offers no slots while a required interviewer's calendar is unknown; staff get a warning", async () => {
    const a = await applicant();
    const iv: any = await createInterview(P.recruiter, {
      application_id: a.applicationId,
      type: "video",
      participants: [{ user_id: P.interviewer.userId!, role: "lead" }],
      mode: "self_schedule",
    });
    const token = tokenOf(iv.schedule_link);
    expect((await publicSlots(t.db, token)).slots.length).toBeGreaterThan(0);
    await t.db
      .insert(interviewerLoad)
      .values({
        workspaceId: t.workspaceId,
        userId: P.interviewer.userId!,
        workingHours: DEFAULT_WORKING_HOURS as any,
        calendarProvider: "google",
        calendarEmail: "ivan.cal@example.test",
      })
      .onConflictDoUpdate({
        target: [interviewerLoad.workspaceId, interviewerLoad.userId],
        set: { calendarProvider: "google", calendarEmail: "ivan.cal@example.test" },
      });
    stubBlocked();
    try {
      expect((await publicSlots(t.db, token)).slots).toHaveLength(0);
      await expect(
        publicBook(t.db, token, {
          starts_at: new Date(Date.now() + 3 * 86_400_000).toISOString(),
          recording_consent: false,
        }),
      ).rejects.toThrow();
      const staff = await computeSlots(t.db, t.workspaceId, {
        duration_min: 30,
        participants: [P.interviewer.userId!],
      } as any);
      expect(staff.warnings.join(" ")).toMatch(/availability is unknown/);
      expect(staff.slots.length).toBeGreaterThan(0);
    } finally {
      setCalendarFactory(null);
      await t.db
        .update(interviewerLoad)
        .set({ calendarProvider: "none", calendarEmail: null })
        .where(eq(interviewerLoad.userId, P.interviewer.userId!));
    }
  });
});

describe("drives (finding 7)", () => {
  it("an interviewer sees only their own queue, callNext refuses people outside the workspace, walk-ins check the workspace", async () => {
    const a = await applicant();
    const start = new Date(Date.now() - 30 * 60_000).toISOString();
    const end = new Date(Date.now() + 2 * 3600_000).toISOString();
    const d: any = await createDrive(P.recruiter, {
      name: "Fix drive",
      starts_at: start,
      ends_at: end,
      slot_minutes: 15,
      capacity_per_slot: 2,
      timezone: "Asia/Kolkata",
      dry_run: false,
    });
    const w: any = await registerWalkIn(P.recruiter, d.id, a.applicationId);
    expect(w.queue_token).toBe(1);
    const mine = await driveBoard(P.interviewer, d.id);
    expect(mine.queue).toHaveLength(0);
    expect((await driveBoard(P.recruiter, d.id)).queue).toHaveLength(1);
    expect((await listDrives(P.interviewer)).find((x) => x.id === d.id)).toBeUndefined();
    expect((await listDrives(P.recruiter)).find((x) => x.id === d.id)?.registered).toBe(1);
    const outsider = await upsertUser(t.db, { email: "nobody@example.test", name: "No Body" });
    await expect(callNext(P.recruiter, d.id, [outsider.id])).rejects.toThrow(
      /not part of this workspace/,
    );
  });
});

describe("closing an application closes its interviews (finding 8)", () => {
  it("rejecting cancels open interviews without a new message; the public link stops working; reminders skip", async () => {
    const a = await applicant();
    const iv = await booked(a.applicationId, [{ user_id: P.interviewer.userId!, role: "lead" }]);
    queue.length = 0;
    const reason = await reasonId(P.recruiter, "reject");
    await rejectApplication(P.recruiter, a.applicationId, { reasonId: reason });
    const [row] = await t.db.select().from(interviews).where(eq(interviews.id, iv.id));
    expect(row.status).toBe("cancelled");
    expect(row.cancelReason).toMatch(/rejected/);
    expect(
      queue.filter((q) => q.name === "interviews.message" && q.payload.interviewId === iv.id),
    ).toHaveLength(0);
    const info: any = await publicInfo(t.db, iv.token);
    expect(info.status).toBe("cancelled");
    expect(info.can_book).toBe(false);
  });

  it("an interview that is still open on a closed application refuses the candidate and sends no reminders", async () => {
    const a = await applicant();
    const iv = await booked(a.applicationId, [{ user_id: P.interviewer.userId!, role: "lead" }]);
    // simulate the old state: application closed, interview left open
    await t.db.execute(
      (await import("drizzle-orm"))
        .sql`update applications set status = 'withdrawn' where id = ${a.applicationId}`,
    );
    await expect(publicSlots(t.db, iv.token)).rejects.toThrow(/no longer going ahead/);
    await expect(
      publicBook(t.db, iv.token, { starts_at: iv.slots[3].starts_at, recording_consent: false }),
    ).rejects.toThrow(/no longer going ahead/);
    await t.db
      .update(interviews)
      .set({
        startsAt: new Date(Date.now() + 30 * 60_000),
        endsAt: new Date(Date.now() + 60 * 60_000),
      })
      .where(eq(interviews.id, iv.id));
    queue.length = 0;
    await interviewSweep(t.db);
    expect(queue.filter((q) => q.payload?.interviewId === iv.id)).toHaveLength(0);
    // and a staff clean-up cancels it
    expect(await cancelOpenInterviewsFor(P.recruiter, a.applicationId, "withdrawn")).toBe(1);
  });

  it("two reschedules at once are both counted", async () => {
    const a = await applicant();
    const iv = await booked(a.applicationId, [{ user_id: P.interviewer.userId!, role: "lead" }]);
    const [row] = await t.db.select().from(interviews).where(eq(interviews.id, iv.id));
    const base = row.startsAt!.getTime();
    const r = await Promise.allSettled([
      placeInterview(P.recruiter, iv.id, base + 2 * 86_400_000, { by: "staff", override: true }),
      placeInterview(P.recruiter, iv.id, base + 3 * 86_400_000, { by: "staff", override: true }),
    ]);
    const ok = r.filter((x) => x.status === "fulfilled").length;
    const [after] = await t.db.select().from(interviews).where(eq(interviews.id, iv.id));
    expect(after.rescheduleCount).toBe(ok);
  });
});

describe("check-in brute force (finding 9)", () => {
  it("wrong digits for one queue number lock that number for every address", async () => {
    resetGuards();
    resetCheckinGuards();
    const a = await applicant();
    const d: any = await createDrive(P.recruiter, {
      name: "Lock drive",
      starts_at: new Date(Date.now() - 30 * 60_000).toISOString(),
      ends_at: new Date(Date.now() + 2 * 3600_000).toISOString(),
      slot_minutes: 15,
      capacity_per_slot: 2,
      timezone: "Asia/Kolkata",
      dry_run: false,
    });
    await registerWalkIn(P.recruiter, d.id, a.applicationId);
    const token = d.checkin_link.split("/checkin/")[1];
    const go = (n: number, ip: string, digits: string) =>
      checkinSubmit(
        new Request("http://localhost:4100/x", {
          method: "POST",
          headers: { "x-forwarded-for": ip },
          body: JSON.stringify({ token_number: n, phone_last4: digits }),
        }),
        token,
      );
    const statuses: number[] = [];
    for (let i = 0; i < 7; i++)
      statuses.push((await go(1, `10.0.0.${i + 1}`, String(1000 + i))).status);
    expect(statuses.slice(0, 5).every((s) => s === 400)).toBe(true);
    expect(statuses[5]).toBe(429);
    expect(statuses[6]).toBe(429);
    // another number is not locked
    expect((await go(2, "10.0.1.1", "1234")).status).toBe(400);
  });
});

describe("previous round cards are gated per round (finding 10)", () => {
  it("a broad-role panelist of round 1 who has not submitted does not see round 1 cards from round 2", async () => {
    const a = await applicant();
    const r1 = await booked(a.applicationId, [
      { user_id: P.interviewer.userId!, role: "lead" },
      { user_id: P.recruiter.userId! },
    ]);
    const card: any = await getMyScorecard(P.interviewer, r1.id);
    await saveScorecard(P.interviewer, r1.id, {
      ratings: card.criteria.map((c: any) => ({ key: c.key, score: 4 })),
      recommendation: "yes",
      summary: "ROUND-ONE-VIEW",
      submit: true,
    });
    const r2 = await booked(a.applicationId, [{ user_id: P.interviewer.userId!, role: "lead" }], {
      round: 2,
    });
    const kit: any = await getPanelKit(P.recruiter, r2.id);
    const prev = kit.previous_rounds.find((p: any) => p.interview_id === r1.id);
    expect(prev.hidden).toBe(true);
    expect(JSON.stringify(kit)).not.toMatch(/ROUND-ONE-VIEW/);
    void ids;
  });
});
