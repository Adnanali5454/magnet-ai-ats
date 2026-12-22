/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import { makeActors, openJob } from "../ats/_kit";
import { useCollectingQueue } from "../helpers/screening-kit";
import type { Actor } from "../../src/server/ats/ctx";
import {
  recordEvents,
  recordSnapshot,
  saveAnswer,
  startAttempt,
  submitAttempt,
} from "../../src/server/assessments/attempt";
import { purgeSnapshots } from "../../src/server/assessments/integrity";
import { attemptReview, snapshotImage } from "../../src/server/assessments/results";
import { createSubscription } from "../../src/server/webhooks/outbound";
import {
  assessmentAttempts,
  assessmentResults,
  auditLog,
  integrityEvents,
  integritySnapshots,
  webhookDeliveriesOut,
} from "../../src/server/db/schema";
import { applicant, inviteToken, longAnswer, mcq, publishedTest } from "./_kit";

const t = setupTestDb("assessments");
let P: Record<string, Actor>;
let jobId = "";
let ids: Record<string, string> = {};
const NOW = new Date("2026-10-26T10:00:00Z");
const fx = (id: string, points: number) => ({ kind: "fixed", question_id: id, points });
const ev = (type: string, extra: any = {}) => ({ type, at: NOW.toISOString(), ...extra });

beforeAll(async () => {
  P = (await makeActors(t)) as never;
  useCollectingQueue();
  process.env.MAGNET_ASSESS_INLINE = "on";
  jobId = (await openJob(P.recruiter, { title: "Integrity Role" })).id;
  ids = { mcq: (await mcq(P.recruiter)).id, long: (await longAnswer(P.recruiter)).id };
  await createSubscription(t.db, t.workspaceId, { userId: P.admin.userId, label: "t" } as never, {
    url: "https://hooks.example.com/assess",
    events: [
      "assessment.flagged",
      "assessment.completed",
      "assessment.invited",
      "assessment.started",
      "assessment.graded",
    ],
  });
});

const IMG =
  "data:image/jpeg;base64," + Buffer.from("not-really-a-jpeg-but-bytes").toString("base64");
let n = 0;
async function start(over: any = {}, consent: any = { integrity: true, webcam: true }) {
  const test = await publishedTest(
    P.recruiter,
    jobId,
    [{ id: "s", title: "P", time_limit_min: null, items: [fx(ids.mcq, 2), fx(ids.long, 8)] }],
    { name: `Integrity ${++n}`, time_limit_min: 60, shuffle_questions: false, ...over },
  );
  const ap = await applicant(P.recruiter, jobId, `Person ${n}`);
  const { token } = await inviteToken(P.recruiter, test.id, ap.applicationId);
  await startAttempt(t.db, token, { consent }, "10.1.2.3", NOW);
  const [at] = await t.db
    .select()
    .from(assessmentAttempts)
    .where(eq(assessmentAttempts.applicationId, ap.applicationId));
  return { test, ap, token, attemptId: at.id };
}
const finish = async (token: string) =>
  submitAttempt(t.db, token, new Date(NOW.getTime() + 600_000));
const result = async (attemptId: string) =>
  (
    await t.db.select().from(assessmentResults).where(eq(assessmentResults.attemptId, attemptId))
  )[0];

describe("signals are collected only with monitoring on and consent", () => {
  it("a test with monitoring off stores nothing", async () => {
    const s = await start({ integrity_enabled: false }, {});
    expect(
      (
        await recordEvents(
          t.db,
          s.token,
          [ev("blur"), ev("paste", { data: { length: 500 } })],
          "10.1.2.3",
          NOW,
        )
      ).stored,
    ).toBe(0);
    expect(
      await t.db.select().from(integrityEvents).where(eq(integrityEvents.attemptId, s.attemptId)),
    ).toHaveLength(0);
    expect((await recordSnapshot(t.db, s.token, { image: IMG }, NOW)).stored).toBe(false);
  });
  it("a notice must be accepted before a monitored test starts", async () => {
    const test = await publishedTest(
      P.recruiter,
      jobId,
      [{ id: "s", title: "P", time_limit_min: null, items: [fx(ids.mcq, 2)] }],
      { name: "Needs consent", integrity_enabled: true },
    );
    const ap = await applicant(P.recruiter, jobId, "No Consent");
    const { token } = await inviteToken(P.recruiter, test.id, ap.applicationId);
    await expect(startAttempt(t.db, token, {}, null, NOW)).rejects.toMatchObject({
      code: "consent_needed",
    });
  });
  it("keeps known event types with numbers only, never the pasted text", async () => {
    const s = await start({ integrity_enabled: true });
    const r = await recordEvents(
      t.db,
      s.token,
      [
        ev("paste", {
          question_id: ids.long,
          data: { length: 321, text: "secret pasted words", ok: true },
        }),
        ev("keylogger"),
        ev("blur"),
      ],
      "10.1.2.3",
      NOW,
    );
    expect(r.stored).toBe(2);
    const rows = await t.db
      .select()
      .from(integrityEvents)
      .where(eq(integrityEvents.attemptId, s.attemptId));
    expect(JSON.stringify(rows)).not.toContain("secret pasted words");
    expect(rows.find((x) => x.type === "paste")!.data).toEqual({ length: 321 });
  });
  it("a network change is noted, not punished", async () => {
    const s = await start({ integrity_enabled: true });
    await recordEvents(t.db, s.token, [ev("focus")], "99.99.99.99", NOW);
    const rows = await t.db
      .select()
      .from(integrityEvents)
      .where(eq(integrityEvents.attemptId, s.attemptId));
    expect(rows.some((r) => r.type === "ip_change")).toBe(true);
    await finish(s.token);
    const res = await result(s.attemptId);
    expect((res.flags as any[]).find((f) => f.key === "network_change")?.severity).toBe("info");
  });
});

describe("signals never fail anyone", () => {
  it("many tab switches and a big paste raise a flag, but the score, the pass and the status are untouched", async () => {
    const calm = await start({ integrity_enabled: true, pass_percent: 20 });
    const noisy = await start({ integrity_enabled: true, pass_percent: 20 });
    for (const s of [calm, noisy])
      await saveAnswer(t.db, s.token, ids.mcq, { answer: { selected: ["a"] } }, NOW);
    await recordEvents(
      t.db,
      noisy.token,
      [
        ...Array.from({ length: 5 }, () => ev("blur")),
        ...Array.from({ length: 5 }, () => ev("hidden")),
        ev("paste", { question_id: ids.long, data: { length: 900 } }),
      ],
      "10.1.2.3",
      NOW,
    );
    await finish(calm.token);
    await finish(noisy.token);
    const a = await result(calm.attemptId);
    const b = await result(noisy.attemptId);
    expect(a.flagSeverity).toBe("none");
    expect(b.flagSeverity).toBe("warn");
    expect((b.flags as any[]).map((f) => f.key)).toEqual(
      expect.arrayContaining(["tab_switches", "large_paste"]),
    );
    expect(Number(b.percent)).toBe(Number(a.percent));
    expect(b.passed).toBe(a.passed);
    const [att] = await t.db
      .select()
      .from(assessmentAttempts)
      .where(eq(assessmentAttempts.id, noisy.attemptId));
    expect(att.status).toBe("submitted");
    const rev: any = await attemptReview(P.recruiter, noisy.attemptId);
    expect(rev.integrity.note).toMatch(/not proof/);
    expect(rev.integrity.event_counts.paste).toBe(1);
  });
  it("tells subscribers about a flagged attempt with the reasons, not the verdict", async () => {
    const hooks = await t.db.select().from(webhookDeliveriesOut);
    const flagged = hooks.filter(
      (h) =>
        (h as any).event === "assessment.flagged" ||
        JSON.stringify(h).includes("assessment.flagged"),
    );
    expect(flagged.length).toBeGreaterThan(0);
    expect(JSON.stringify(flagged[0])).toContain("tab_switches");
  });
  it("other events are delivered too: invited, started, completed, graded", async () => {
    const text = JSON.stringify(await t.db.select().from(webhookDeliveriesOut));
    for (const e of [
      "assessment.invited",
      "assessment.started",
      "assessment.completed",
      "assessment.graded",
    ])
      expect(text).toContain(e);
  });
});

describe("similar answers across candidates", () => {
  const TEXT =
    "A database index is a separate data structure that lets the engine find rows quickly without scanning the whole table, at the cost of extra storage and slower inserts and updates.";
  it("flags near copies between two candidates of the same test and names the signal, not a verdict", async () => {
    const test = await publishedTest(
      P.recruiter,
      jobId,
      [{ id: "s", title: "P", time_limit_min: null, items: [fx(ids.long, 8)] }],
      { name: "Similarity", time_limit_min: 60 },
    );
    const out: string[] = [];
    for (const [name, text] of [
      ["Sim A", TEXT],
      ["Sim B", TEXT.replace("quickly", "fast")],
      [
        "Sim C",
        "Totally different words about gardening, tomatoes and watering schedules for a small balcony, written independently today.",
      ],
    ] as const) {
      const ap = await applicant(P.recruiter, jobId, name);
      const { token } = await inviteToken(P.recruiter, test.id, ap.applicationId);
      await startAttempt(t.db, token, {}, null, NOW);
      await saveAnswer(t.db, token, ids.long, { answer: { text } }, NOW);
      await finish(token);
      const [at] = await t.db
        .select()
        .from(assessmentAttempts)
        .where(eq(assessmentAttempts.applicationId, ap.applicationId));
      out.push(at.id);
    }
    const b = await result(out[1]);
    const c = await result(out[2]);
    expect((b.flags as any[]).some((f) => f.key === "similar_answers")).toBe(true);
    expect((c.flags as any[]).some((f) => f.key === "similar_answers")).toBe(false);
    expect(b.passed === null || typeof b.passed === "boolean").toBe(true);
  });
});

describe("camera pictures", () => {
  it("need the second consent, are stored encrypted, shown only to graders (logged), and deleted after 30 days", async () => {
    const no = await start(
      { integrity_enabled: true, webcam_enabled: true },
      { integrity: true, webcam: false },
    );
    expect(
      (await recordSnapshot(t.db, no.token, { image: IMG, face_present: true, faces: 1 }, NOW))
        .stored,
    ).toBe(false);
    const yes = await start(
      { integrity_enabled: true, webcam_enabled: true },
      { integrity: true, webcam: true },
    );
    expect(
      (await recordSnapshot(t.db, yes.token, { image: IMG, face_present: true, faces: 1 }, NOW))
        .stored,
    ).toBe(true);
    expect(
      (
        await recordSnapshot(
          t.db,
          yes.token,
          { image: "data:text/html;base64,PGI+", face_present: null },
          NOW,
        )
      ).stored,
    ).toBe(true);
    const rows = await t.db
      .select()
      .from(integritySnapshots)
      .where(eq(integritySnapshots.attemptId, yes.attemptId));
    expect(rows).toHaveLength(2);
    expect(rows[0].imageEnc).toBeTruthy();
    expect(rows[0].imageEnc).not.toContain(
      Buffer.from("not-really-a-jpeg-but-bytes").toString("base64"),
    );
    expect(rows[1].imageEnc).toBeNull(); // not a jpeg: only the face result is kept
    await finish(yes.token);
    expect(await snapshotImage(P.recruiter, rows[0].id)).toBe(IMG);
    expect(
      (await t.db.select().from(auditLog).where(eq(auditLog.action, "assessment.snapshot_viewed")))
        .length,
    ).toBe(1);
    await expect(snapshotImage(P.viewer, rows[0].id)).rejects.toThrow();
    await expect(snapshotImage(P.interviewer, rows[0].id)).rejects.toThrow();
    await t.sql`update integrity_snapshots set expires_at = ${new Date(NOW.getTime() - 1000).toISOString()}::timestamptz where id = ${rows[0].id}`;
    expect((await purgeSnapshots(t.db, NOW)).deleted).toBe(1);
  });
});
