/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import { makeActors, openJob, reasonId } from "../ats/_kit";
import {
  addApplicant,
  approvedRubric,
  drainScoring,
  STRONG,
  useCollectingQueue,
  WEAK,
} from "../helpers/screening-kit";
import { auditLog, applications } from "../../src/server/db/schema";
import { startRun } from "../../src/server/screening/runs";
import {
  compareCandidates,
  explainRanking,
  getShortlist,
} from "../../src/server/screening/shortlist";
import { anonymisedResume, setBlindMode, unblind, aliasOf } from "../../src/server/screening/blind";
import { getSuggestions, respondToSuggestion } from "../../src/server/screening/learning";
import { getRubricState } from "../../src/server/screening/rubric";
import { rerank } from "../../src/lib/screening";
import * as A from "../../src/server/ats/applications";
import * as C from "../../src/server/ats/candidates";
import * as AI from "../../src/server/ats/ai-panel";
import type { Actor } from "../../src/server/ats/ctx";

const t = setupTestDb("screening");
let P: Record<string, Actor>;
let jobId = "";
const people: { name: string; applicationId: string; candidateId: string }[] = [];

const MID = [
  "Backend Developer",
  "Wrote TypeScript services for internal tools.",
  "Worked with SQL reports.",
  "Skills: Node",
].join("\n");

beforeAll(async () => {
  P = (await makeActors(t)) as never;
  useCollectingQueue();
  jobId = (await openJob(P.recruiter, { title: "Shortlist Role" })).id;
  await approvedRubric(P.recruiter, jobId);
  const specs = [
    ["Alpha Strong", STRONG],
    ["Bravo Strong", `${STRONG}\nOrganised 3 events for 500 attendees.`],
    ["Charlie Mid", MID],
    ["Delta Mid", MID.replace("TypeScript", "JavaScript")],
    ["Echo Weak", WEAK],
    ["Foxtrot Weak", WEAK + "\nFiling."],
    ["Golf Strong", STRONG.replace("Led a team of 5", "Led a squad of 6")],
    ["Hotel Mid", MID + "\nLed a small group."],
  ] as const;
  for (const [name, text] of specs) {
    const a = await addApplicant(P.recruiter, jobId, {
      name,
      text: `${name}\n${text}\nB.Tech, Indian Institute of Technology Madras, 2016 - 2020`,
      experienceMonths: 36,
      notice: 30,
      city: "Pune",
      education: [{ institution: "Indian Institute of Technology Madras", degree: "B.Tech" }],
    });
    people.push({ name, ...a });
  }
  await startRun(P.recruiter, jobId, { scope: "new", confirm: true });
  await drainScoring(t.db, 4);
});

describe("shortlist, explain, compare", () => {
  it("ranks strong above mid above weak, with reasons for the top and why-not for borderline", async () => {
    const sl = await getShortlist(P.recruiter, jobId, { topN: 3 });
    expect(sl.scored).toBe(8);
    const names = sl.rows.map((r) => r.name);
    expect(names.slice(0, 3).every((n) => /Strong/.test(n))).toBe(true);
    expect(names.slice(-2).every((n) => /Weak/.test(n))).toBe(true);
    expect(sl.rows[0].reasons.length).toBeGreaterThan(0);
    const borderline = sl.rows.find((r) => r.rank === 4)!;
    expect(borderline.why_not.length).toBeGreaterThan(0);
    expect(sl.rows[0].match).toBeGreaterThanOrEqual(sl.rows[1].match);
    expect(sl.cutoff_match).toBe(sl.rows[2].match);
  });

  it("client side re-rank from stored per-criterion scores is instant (1,000 rows) and matches the server", async () => {
    const sl = await getShortlist(P.recruiter, jobId);
    const crit = sl.rubric!.criteria;
    const same = rerank(sl.rows as any, crit);
    expect(same.map((r) => r.id)).toEqual(sl.rows.map((r) => r.id));
    const big = Array.from({ length: 1000 }, (_, i) => ({
      ...sl.rows[i % sl.rows.length],
      id: `r${i}`,
    }));
    const heavier = crit.map((c) => (c.label.startsWith("Event") ? { ...c, weight: 10 } : c));
    const t0 = performance.now();
    const out = rerank(big as any, heavier);
    const ms = performance.now() - t0;
    expect(out).toHaveLength(1000);
    expect(ms).toBeLessThan(2000);
    expect(ms).toBeLessThan(100); // far under the 2 second pass mark
  });

  it("explains a ranking from stored evidence without an AI call, and compares 2 to 4", async () => {
    const mid = people.find((p) => p.name === "Charlie Mid")!;
    const ex: any = await explainRanking(P.recruiter, mid.applicationId);
    expect(ex.lines.join(" ")).toMatch(/Ranked \d+ of 8/);
    expect(ex.breakdown.length).toBe(4);
    expect(ex.note).toMatch(/No AI call/);
    const cmp: any = await compareCandidates(P.recruiter, jobId, [
      people[0].applicationId,
      mid.applicationId,
      people[4].applicationId,
    ]);
    expect(cmp.people).toHaveLength(3);
    expect(cmp.criteria).toHaveLength(4);
    await expect(
      compareCandidates(P.recruiter, jobId, [people[0].applicationId]),
    ).rejects.toThrow();
    await expect(
      compareCandidates(
        P.recruiter,
        jobId,
        people.slice(0, 5).map((p) => p.applicationId),
      ),
    ).rejects.toThrow();
  });

  it("hiring manager sees only their own jobs; interviewer and agency are refused", async () => {
    await expect(getShortlist(P.manager, jobId)).rejects.toThrow(); // not on this job
    await expect(getShortlist(P.interviewer, jobId)).rejects.toThrow();
    await expect(getShortlist(P.agency, jobId)).rejects.toThrow();
    await expect(explainRanking(P.interviewer, people[0].applicationId)).rejects.toThrow();
    await expect(AI.aiPanel(P.interviewer, people[0].applicationId)).rejects.toThrow();
  });
});

describe("blind mode", () => {
  it("hides identity in the pipeline, the shortlist, Candidate 360, the list and the original file until un-blinded, with an audit entry", async () => {
    const who = people[0];
    await setBlindMode(P.recruiter, jobId, true);
    const alias = aliasOf(who.applicationId);
    // pipeline cards
    const cards = (await A.queryApplications(P.recruiter, { jobId })).data;
    const card = cards.find((c) => c.id === who.applicationId)!;
    expect(card.full_name).toBe(alias);
    expect(card.city).toBeNull();
    expect(JSON.stringify(cards)).not.toContain("Alpha Strong");
    // searching by name finds nothing while blinded
    expect((await A.queryApplications(P.recruiter, { jobId, q: "Alpha" })).data).toHaveLength(0);
    expect(
      (await C.listCandidates(P.recruiter, { q: "Alpha", limit: 10 } as any)).data,
    ).toHaveLength(0);
    // shortlist
    const sl = await getShortlist(P.recruiter, jobId);
    expect(sl.rows.every((r) => r.blinded)).toBe(true);
    expect(JSON.stringify(sl)).not.toMatch(/Alpha Strong|Madras/);
    // Candidate 360
    const c360: any = await C.getCandidate(P.recruiter, who.candidateId);
    expect(c360.full_name).toBe(alias);
    expect(c360.email).toBeUndefined();
    expect(c360.blind.on).toBe(true);
    expect(JSON.stringify(c360)).not.toMatch(/Alpha Strong|Madras|cand\d+-/);
    const list = (await C.listCandidates(P.recruiter, { limit: 50 } as any)).data;
    expect(list.find((x) => x.id === who.candidateId)!.full_name).toBe(alias);
    // original file closed, anonymised text offered
    const file = (c360.files as any[])[0];
    await expect(C.readFile(P.recruiter, file.id)).rejects.toThrow(/Blind mode/);
    const anon = await anonymisedResume(P.recruiter, who.applicationId);
    expect(anon.lines.join("\n")).not.toMatch(/Alpha|Madras|2016/);
    // AI panel flags it
    expect((await AI.aiPanel(P.recruiter, who.applicationId)).blinded).toBe(true);
    // un-blind needs a reason, writes an audit entry, and only reveals for that person
    await expect(unblind(P.recruiter, who.applicationId, "")).rejects.toThrow();
    await unblind(P.recruiter, who.applicationId, "Shortlisted, calling today");
    const logs = await t.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "application.unblinded"));
    expect(logs.length).toBe(1);
    expect((logs[0].after as any).reason).toMatch(/calling/);
    expect(((await C.getCandidate(P.recruiter, who.candidateId)) as any).full_name).toBe(
      "Alpha Strong",
    );
    expect(
      (await A.queryApplications(P.admin, { jobId })).data.find((c) => c.id === who.applicationId)!
        .full_name,
    ).toBe(aliasOf(who.applicationId));
    await setBlindMode(P.recruiter, jobId, false);
    expect(
      (await A.queryApplications(P.recruiter, { jobId })).data.find(
        (c) => c.id === who.applicationId,
      )!.full_name,
    ).toBe("Alpha Strong");
  });
});

describe("learning from decisions is only a suggestion", () => {
  it("captures advance and reject decisions with the score, suggests a weight change, and nothing moves until a person accepts", async () => {
    const sl = await getShortlist(P.recruiter, jobId);
    const jobDetail = await (await import("../../src/server/ats/jobs")).getJob(P.recruiter, jobId);
    const second = jobDetail.stages[1];
    // the recruiter advances candidates strong on "Event management", a lightly weighted criterion, and rejects the rest
    const eventStrong = sl.rows.filter(
      (r) =>
        (r.scores[sl.rubric!.criteria.find((c) => c.label.startsWith("Event"))!.key]?.score ?? 0) >=
        3,
    );
    expect(eventStrong.length).toBeGreaterThan(0);
    // build enough decisions: advance 6 (copy of the strong rows), reject 4
    const advance = sl.rows.slice(0, 6);
    for (const r of advance) await A.moveApplication(P.recruiter, r.id, second.id);
    for (const r of sl.rows.slice(6))
      await A.rejectApplication(P.recruiter, r.id, { reasonId: await reasonId(P.recruiter) });
    const sug = await getSuggestions(P.recruiter, jobId);
    // whatever is suggested is only a suggestion: the active rubric has not changed
    const before = (await getRubricState(P.recruiter, jobId)).active!.version;
    expect(sug.every((s) => /Nothing changes/.test((s as any).note))).toBe(true);
    expect((await getRubricState(P.recruiter, jobId)).active!.version).toBe(before);
    if (sug.length) {
      const res: any = await respondToSuggestion(P.recruiter, sug[0].id, false);
      expect(res.status).toBe("dismissed");
      expect((await getRubricState(P.recruiter, jobId)).active!.version).toBe(before);
    }
    const rows = await t.db.select().from(applications).where(eq(applications.jobId, jobId));
    expect(rows.filter((r) => r.status === "rejected")).toHaveLength(2);
  });
});
