/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import { makeActors, openJob } from "../ats/_kit";
import {
  addApplicant,
  approvedRubric,
  RUBRIC,
  STRONG,
  useCollectingQueue,
  WEAK,
} from "../helpers/screening-kit";
import * as AI from "../../src/server/ats/ai-panel";
import { applicationScores, applications, aiCalls } from "../../src/server/db/schema";
import { redactRules } from "../../src/server/screening/redact";
import { saveRubric, draftRubricFromText } from "../../src/server/screening/rubric";
import { approveRubric } from "../../src/server/screening/approve";
import { computeMatch } from "../../src/lib/screening";
import type { Actor } from "../../src/server/ats/ctx";

const t = setupTestDb("screening");
let P: Record<string, Actor>;
let jobId = "";

beforeAll(async () => {
  P = (await makeActors(t)) as never;
  useCollectingQueue();
  jobId = (await openJob(P.recruiter)).id;
});

describe("redaction strips protected attributes before scoring", () => {
  const RESUME = [
    "Priya Sharma",
    "Female | Age: 29 | Married | Hindu",
    "Address: 14 MG Road, Indiranagar, Bengaluru 560038",
    "Phone +91 98765 43210 | priya.sharma@example.test | linkedin.com/in/priyasharma",
    "She built payment APIs in TypeScript. Her team shipped weekly. Ms. Sharma mentored juniors.",
    "B.Tech Computer Science, Indian Institute of Technology Bombay, 2014 - 2018",
    "Father's name: Mr. Example Sharma",
    "Skills: TypeScript, SQL",
  ].join("\n");
  it("removes name, gender, age, marital status, religion, address, contact, college and education years", () => {
    const r = redactRules(RESUME, { names: ["Priya Sharma"] });
    const out = r.text;
    for (const leak of [
      "Priya",
      "Sharma",
      "Female",
      "Age: 29",
      "Married",
      "Hindu",
      "MG Road",
      "560038",
      "98765",
      "priya.sharma@",
      "linkedin.com",
      "Indian Institute",
      "Bombay",
      "2014",
      "Father",
    ])
      expect(out, leak).not.toContain(leak);
    expect(out).toContain("TypeScript");
    expect(out).toContain("payment APIs");
    expect(out.split("\n")).toHaveLength(RESUME.split("\n").length); // line numbers stay stable
    expect(r.counts.name).toBeGreaterThan(0);
  });
  it("can keep college names when the workspace decides they are job relevant", () => {
    const r = redactRules("M.Sc, Example Institute of Technology, 2019", { stripColleges: false });
    expect(r.text).toContain("Example Institute of Technology");
  });
});

describe("scoring one application", () => {
  it("stores criteria with evidence and source, unknown is not zero, version and cost fields", async () => {
    await approvedRubric(P.recruiter, jobId);
    const { applicationId } = await addApplicant(P.recruiter, jobId, {
      name: "Asha Verma",
      text: STRONG,
      city: "Pune",
      experienceMonths: 60,
      notice: 30,
    });
    const panel = await AI.runMatch(P.recruiter, applicationId);
    const m = panel.match!;
    expect(m.score).toBeGreaterThan(50);
    const ts = m.criteria.find((c) => c.label.startsWith("TypeScript"))!;
    expect(ts.score).toBeGreaterThanOrEqual(3);
    expect(ts.evidence.length).toBeGreaterThan(0);
    expect(ts.evidence[0].source).toMatch(/^resume line \d+/);
    const ev = m.criteria.find((c) => c.label === "Event management")!;
    expect(ev.score).toBeNull(); // no evidence: unknown, not zero
    expect(m.to_verify).toContain("Event management");
    expect(m.range!.low).toBeLessThan(m.score!);
    expect(m.range!.high).toBeGreaterThan(m.score!);
    expect(m.knockouts.overall).toBe("pass");
    expect(m.summary_lines).toHaveLength(3);
    expect(m.prompt_version).toBe("score_match.v2");
    expect(m.rubric_version).toBe(1);
    const [row] = await t.db
      .select()
      .from(applicationScores)
      .where(eq(applicationScores.applicationId, applicationId));
    expect(row.resumeHash).toHaveLength(64);
    expect(row.modelVersion).toBe("mock");
    // weighted sum with breakdown is reproducible from the stored per-criterion scores
    const again = computeMatch(
      RUBRIC.criteria.map((c, i) => ({ key: (row.criteria as any[])[i].key, weight: c.weight })),
      Object.fromEntries(
        (row.criteria as any[]).map((c) => [c.key, { score: c.score, confidence: c.confidence }]),
      ),
    );
    expect(again.match).toBe(Number(row.score));
  });

  it("the model never sees the name or college, and caches by resume hash plus rubric version", async () => {
    const rubric = await approvedRubric(P.recruiter, jobId);
    const spec = {
      name: "Kavita Nair",
      text: `Kavita Nair\nFemale\n${STRONG}\nB.Tech, Indian Institute of Technology Delhi, 2015 - 2019`,
      experienceMonths: 48,
      notice: 30,
      education: [{ institution: "Indian Institute of Technology Delhi", degree: "B.Tech" }],
    };
    const a = await addApplicant(P.recruiter, jobId, spec);
    const before = (await t.db.select().from(aiCalls)).length;
    await AI.runMatch(P.recruiter, a.applicationId);
    const afterFirst = await t.db.select().from(aiCalls);
    expect(afterFirst.length).toBe(before + 1);
    await AI.runMatch(P.recruiter, a.applicationId); // same text, same rubric: answered from the stored score
    expect((await t.db.select().from(aiCalls)).length).toBe(before + 1);
    const rows = await t.db
      .select()
      .from(applicationScores)
      .where(eq(applicationScores.applicationId, a.applicationId));
    expect(rows.filter((r) => r.isCurrent)).toHaveLength(1);
    expect(rows[0].rubricVersion).toBe(rubric);
    expect(JSON.stringify((rows[0].details as any).redaction.counts)).toContain("name");
    // same resume under another name and another college: identical hash and identical score
    const b = await addApplicant(P.recruiter, jobId, {
      ...spec,
      name: "Rahul Menon",
      text: spec.text
        .replace("Kavita Nair", "Rahul Menon")
        .replace("Female", "Male")
        .replace("Indian Institute of Technology Delhi", "Example College of Commerce"),
      education: [{ institution: "Example College of Commerce" }],
    });
    await AI.runMatch(P.recruiter, b.applicationId);
    const [sa] = await t.db
      .select()
      .from(applicationScores)
      .where(eq(applicationScores.applicationId, a.applicationId));
    const [sb] = await t.db
      .select()
      .from(applicationScores)
      .where(eq(applicationScores.applicationId, b.applicationId));
    expect(sb.resumeHash).toBe(sa.resumeHash);
    expect(Number(sb.score)).toBe(Number(sa.score));
  });

  it("a weak resume scores lower; knock-outs pass, fail and unknown come from facts", async () => {
    await approvedRubric(P.recruiter, jobId);
    const weak = await addApplicant(P.recruiter, jobId, {
      name: "Weak One",
      text: WEAK,
      experienceMonths: 12,
      notice: 90,
    });
    const unk = await addApplicant(P.recruiter, jobId, { name: "Unknown One", text: STRONG });
    const w = (await AI.runMatch(P.recruiter, weak.applicationId)).match!;
    const u = (await AI.runMatch(P.recruiter, unk.applicationId)).match!;
    expect(w.score!).toBeLessThan(u.score!);
    expect(w.knockouts.overall).toBe("fail");
    expect(w.knockouts.outcomes.filter((o) => o.result === "fail")).toHaveLength(2);
    expect(u.knockouts.overall).toBe("unknown");
    expect(u.knockouts.outcomes.every((o) => o.result === "unknown")).toBe(true);
    const [row] = await t.db
      .select()
      .from(applications)
      .where(eq(applications.id, weak.applicationId));
    expect(row.knockedOut).toBe(true);
    // scoring never moved or closed anyone
    expect(row.status).toBe("active");
  });

  it("a made-up evidence quote is dropped and the criterion becomes unknown", async () => {
    const { locateQuote, prepareText } = await import("../../src/server/screening/score");
    const prep = await prepareText(
      {
        application: { answers: [] } as any,
        job: {} as any,
        candidate: { fullName: "X Y" } as any,
        rawText: "Built APIs in TypeScript\nLed a small team",
        profile: null,
        fileId: null,
      },
      true,
    );
    expect(locateQuote("Built APIs in TypeScript", prep)?.source).toBe("resume line 1");
    expect(locateQuote("Won the Nobel prize in physics", prep)).toBeNull();
  });
});

describe("rubric rules", () => {
  it("refuses criteria about protected attributes and AI drafts need a person in the web app", async () => {
    await expect(
      saveRubric(P.recruiter, jobId, {
        criteria: [{ label: "Young and energetic, under 30", weight: 5 }],
      }),
    ).rejects.toThrow(/cannot be about age/i);
    const d: any = await draftRubricFromText(
      P.recruiter,
      jobId,
      "We need 4 years of TypeScript. Must be based in Pune or Bengaluru. Notice period under 45 days. Nice to have: event experience. Prefer a young candidate under 28.",
    );
    expect(d.draft.ai_origin).toBe(true);
    expect(d.draft.needs_human_approval).toBe(true);
    expect(d.draft.knockouts.map((k: any) => k.type)).toEqual(
      expect.arrayContaining(["notice_period", "location"]),
    );
    expect(d.open_questions.join(" ")).toMatch(/Left out/);
    expect(JSON.stringify(d.draft.criteria)).not.toMatch(/young|28/i);
    // not active until a person approves: an API key (not a session) is refused
    await expect(
      approveRubric(P.recruiter, jobId, d.draft.version, { viaSession: false }),
    ).rejects.toThrow(/web app/);
    // editing the draft keeps the AI origin until a session approves
    const edited: any = await saveRubric(P.recruiter, jobId, {
      criteria: d.draft.criteria,
      knockouts: d.draft.knockouts,
    });
    expect(edited.ai_origin).toBe(true);
    const ok: any = await approveRubric(P.recruiter, jobId, edited.version, { viaSession: true });
    expect(ok.approved).toBe(true);
  });
  it("roles: interviewer and agency never see scoring; viewer reads but cannot run", async () => {
    const { getShortlist } = await import("../../src/server/screening/shortlist");
    const { getRubricState } = await import("../../src/server/screening/rubric");
    for (const who of ["interviewer", "agency"]) {
      await expect(getRubricState(P[who], jobId)).rejects.toThrow();
      await expect(getShortlist(P[who], jobId)).rejects.toThrow();
    }
    await expect(getRubricState(P.viewer, jobId)).resolves.toBeTruthy();
    await expect(saveRubric(P.viewer, jobId, RUBRIC)).rejects.toThrow();
  });
});
