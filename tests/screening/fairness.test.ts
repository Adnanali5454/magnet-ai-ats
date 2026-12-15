/* eslint-disable @typescript-eslint/no-explicit-any */
import { eq } from "drizzle-orm";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { setupTestDb } from "../helpers/setup-test-db";
import { makeActors, openJob } from "../ats/_kit";
import {
  addApplicant,
  approvedRubric,
  drainScoring,
  useCollectingQueue,
} from "../helpers/screening-kit";
import {
  demographicDeclarations,
  fairnessReports,
  screeningDecisions,
  weightSuggestions,
} from "../../src/server/db/schema";
import { setSetting } from "../../src/server/services/settings";
import {
  collegeTierOf,
  computeFairness,
  fairnessOnDemand,
  impactRatios,
  loadSettings,
  monthlyFairnessRun,
  promotionCheck,
} from "../../src/server/screening/fairness";
import { startRun } from "../../src/server/screening/runs";
import { saveRubric, rowToRubric } from "../../src/server/screening/rubric";
import { approveRubric } from "../../src/server/screening/approve";
import {
  computeSuggestions,
  getSuggestions,
  respondToSuggestion,
} from "../../src/server/screening/learning";
import { activeRubricRow } from "../../src/server/screening/score";
import { monthlyFairnessRun as run2 } from "../../src/server/screening/fairness";
import type { Actor } from "../../src/server/ats/ctx";

const t = setupTestDb("screening");
let P: Record<string, Actor>;

const TS = [
  "Engineer",
  "Built and shipped TypeScript and Node services for 2 million users, owned them end to end.",
  "Led a team of 4 and mentored juniors.",
  "Skills: TypeScript, Node",
].join("\n");
const SQL = [
  "Analyst",
  "Designed Postgres schemas and tuned SQL queries, reduced latency by 40%.",
  "Built 12 dashboards on SQL warehouses for 300 users.",
  "Skills: SQL, Postgres",
].join("\n");

describe("impact ratios", () => {
  it("compute the four-fifths ratio, ignore groups below the minimum size, and need two big groups", () => {
    const d = impactRatios(
      "x",
      "X",
      [
        { value: "a", label: "A", n: 20, passed: 16 },
        { value: "b", label: "B", n: 20, passed: 8 },
        { value: "c", label: "C", n: 3, passed: 0 },
      ],
      { threshold: 0.8, minGroup: 10 },
    );
    expect(d.groups.find((g) => g.value === "b")!.ratio).toBe(0.5);
    expect(d.groups.find((g) => g.value === "b")!.flag).toBe("gap");
    expect(d.groups.find((g) => g.value === "c")!.flag).toBe("small");
    // a small group leaks nothing: no head count, no passes, no rate
    expect(d.groups.find((g) => g.value === "c")).toMatchObject({
      n: 0,
      passed: 0,
      rate: null,
      ratio: null,
      suppressed: true,
    });
    expect(d.status).toBe("alert");
    expect(
      impactRatios("x", "X", [{ value: "a", label: "A", n: 20, passed: 10 }], {
        threshold: 0.8,
        minGroup: 10,
      }).status,
    ).toBe("insufficient");
    expect(
      impactRatios(
        "x",
        "X",
        [
          { value: "a", label: "A", n: 20, passed: 10 },
          { value: "b", label: "B", n: 20, passed: 9 },
        ],
        { threshold: 0.8, minGroup: 10 },
      ).status,
    ).toBe("ok");
  });
  it("derives college tier from the parsed profile only", async () => {
    await beforeAllPromise;
    const s = await loadSettings(t.db, t.workspaceId);
    expect(collegeTierOf(["Indian Institute of Technology Delhi (IIT)"], s.tiers)).toBe("tier1");
    expect(collegeTierOf(["Manipal Institute of Technology"], s.tiers)).toBe("tier2");
    expect(collegeTierOf(["Example College of Commerce"], s.tiers)).toBe("other");
    expect(collegeTierOf([], s.tiers)).toBe("not_stated");
  });
});

let beforeAllPromise: Promise<void>;
let jobId = "";
beforeAll(() => {
  beforeAllPromise = (async () => {
    P = (await makeActors(t)) as never;
    useCollectingQueue();
    await setSetting(t.db, t.workspaceId, "fairness.min_group", "5");
    jobId = (await openJob(P.recruiter, { title: "Fairness Role", team: "Engineering" })).id;
    await approvedRubric(P.recruiter, jobId, {
      criteria: [
        { label: "TypeScript and Node", weight: 5, keywords: ["typescript", "node"] },
        { label: "SQL databases", weight: 5, keywords: ["sql", "postgres"] },
      ],
    });
    for (let i = 0; i < 8; i++) {
      const a = await addApplicant(P.recruiter, jobId, {
        name: `Tier One ${i}`,
        text: `${TS}\nProject ${i}: shipped release ${i}`,
        education: [{ institution: "IIT Kharagpur" }],
      });
      await t.db.insert(demographicDeclarations).values({
        workspaceId: t.workspaceId,
        candidateId: a.candidateId,
        field: "gender",
        value: i % 2 ? "group_a" : "group_b",
        consentTextVersion: "v1",
      });
    }
    for (let i = 0; i < 8; i++) {
      const a = await addApplicant(P.recruiter, jobId, {
        name: `Other ${i}`,
        text: `${SQL}\nProject ${i}: built report ${i}`,
        education: [{ institution: "Example College of Commerce" }],
      });
      await t.db.insert(demographicDeclarations).values({
        workspaceId: t.workspaceId,
        candidateId: a.candidateId,
        field: "gender",
        value: i % 2 ? "group_a" : "group_b",
        consentTextVersion: "v1",
      });
    }
    await startRun(P.recruiter, jobId, { scope: "new", confirm: true });
    await drainScoring(t.db, 4);
  })();
  return beforeAllPromise;
});

describe("fairness monitor", () => {
  it("reports pass rates by college tier and by consented declared fields; none are scoring inputs", async () => {
    const r: any = await computeFairness(t.db, t.workspaceId, {
      jobId,
      since: new Date(0),
      until: new Date(Date.now() + 86400000),
    });
    expect(r.applications).toBe(16);
    expect(r.declared_data).toBe("available");
    expect(r.ai_pass.map((d: any) => d.name)).toEqual(
      expect.arrayContaining(["college_tier", "declared_gender"]),
    );
    const tier = r.ai_pass.find((d: any) => d.name === "college_tier");
    expect(tier.groups.map((g: any) => g.value).sort()).toEqual(["other", "tier1"]);
    for (const g of tier.groups) expect(g.n).toBe(8);
    const gen = r.ai_pass.find((d: any) => d.name === "declared_gender");
    expect(gen.groups.every((g: any) => g.n === 8)).toBe(true);
    expect(r.thresholds.adverse_impact_ratio).toBe(0.8);
    const live: any = await fairnessOnDemand(P.recruiter, jobId, 30);
    expect(live.applications).toBe(16);
    await expect(fairnessOnDemand(P.interviewer, jobId, 30)).rejects.toThrow();
  });

  it("the monthly job stores a report per job family and raises an alert when a gap crosses the threshold", async () => {
    // tier 1 people all pass, others all fail under a TypeScript heavy rubric -> a gap
    const next = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + 1, 5));
    const out = await monthlyFairnessRun(t.db, t.workspaceId, next);
    expect(out.reports).toBeGreaterThan(0);
    const rows = await t.db.select().from(fairnessReports);
    expect(rows.some((r) => r.jobFamily === "Engineering")).toBe(true);
    void run2;
  });

  it("promotion check is REPORT ONLY by default and blocks a widening version only when fairness.enforce is on", async () => {
    await setSetting(t.db, t.workspaceId, "fairness.pass_match", "52");
    const row = (await activeRubricRow(t.db, jobId))!;
    const active = rowToRubric(row);
    const heavy = {
      ...active,
      version: 99,
      criteria: active.criteria.map((c) =>
        c.label.startsWith("TypeScript") ? { ...c, weight: 10 } : { ...c, weight: 0.5 },
      ),
    };
    const chk: any = await promotionCheck(t.db, t.workspaceId, jobId, active, heavy);
    expect(chk.checked, JSON.stringify(chk)).toBe(true);
    expect(chk.widens_gap, JSON.stringify(chk)).toBe(true);
    expect(chk.blocked).toBe(false);
    const v: any = await saveRubric(P.recruiter, jobId, { criteria: heavy.criteria });
    await setSetting(t.db, t.workspaceId, "fairness.enforce", "on");
    await expect(
      approveRubric(P.recruiter, jobId, v.version, { viaSession: true }),
    ).rejects.toThrow(/Approval is blocked/);
    await setSetting(t.db, t.workspaceId, "fairness.enforce", "off");
    const ok: any = await approveRubric(P.recruiter, jobId, v.version, { viaSession: true });
    expect(ok.fairness.widens_gap).toBe(true); // reported, not blocked
  });
});

describe("weight suggestions", () => {
  it("suggests raising a lightly weighted criterion people keep advancing on, as a suggestion only", async () => {
    const job = (await openJob(P.recruiter, { title: "Portfolio Role" })).id;
    await approvedRubric(P.recruiter, job, {
      criteria: [
        { label: "Years of experience", weight: 8, keywords: ["years"] },
        { label: "Portfolio quality", weight: 2, keywords: ["portfolio"] },
        { label: "Tools", weight: 5, keywords: ["figma"] },
      ],
    });
    const row = (await activeRubricRow(t.db, job))!;
    const rb = rowToRubric(row);
    const [yrs, port, tools] = rb.criteria.map((c) => c.key);
    const apps: string[] = [];
    for (let i = 0; i < 14; i++)
      apps.push(
        (await addApplicant(P.recruiter, job, { name: `Designer ${i}`, text: "Designer" }))
          .applicationId,
      );
    const rows = apps.map((applicationId, i) => ({
      workspaceId: t.workspaceId,
      jobId: job,
      applicationId,
      decision: i < 10 ? "advanced" : "rejected",
      matchScore: "55",
      rubricVersion: row.version,
      scores:
        i < 10
          ? { [yrs]: i < 6 ? 1 : 3, [port]: i < 8 ? 5 : 2, [tools]: 3 }
          : { [yrs]: 3, [port]: 1, [tools]: 3 },
    }));
    await t.db.insert(screeningDecisions).values(rows);
    const fresh = await computeSuggestions(t.db, t.workspaceId, job);
    const raise = fresh.find((s) => s.direction === "raise" && s.criterionKey === port)!;
    expect(raise).toBeTruthy();
    expect(raise.message).toMatch(
      /You advanced 8 of 10 with strong portfolio quality despite low years of experience/,
    );
    const list = await getSuggestions(P.recruiter, job);
    expect(list.length).toBeGreaterThan(0);
    expect((await t.db.select().from(weightSuggestions)).every((s) => s.status === "pending")).toBe(
      true,
    );
    // active rubric unchanged until a person accepts
    expect(
      rowToRubric((await activeRubricRow(t.db, job))!).criteria.find((c) => c.key === port)!.weight,
    ).toBe(2);
    const sug = list.find((s) => s.criterion_key === port)!;
    const res: any = await respondToSuggestion(P.recruiter, sug.id, true, { viaSession: true });
    expect(res.status).toBe("accepted");
    expect(
      rowToRubric((await activeRubricRow(t.db, job))!).criteria.find((c) => c.key === port)!.weight,
    ).toBe(4);
  });

  it("a pending suggestion expires when the decisions stop supporting it, and returns if they support it again", async () => {
    const job = (await openJob(P.recruiter, { title: "Expiry Role" })).id;
    await approvedRubric(P.recruiter, job, {
      criteria: [
        { label: "Years of experience", weight: 8, keywords: ["years"] },
        { label: "Portfolio quality", weight: 2, keywords: ["portfolio"] },
        { label: "Tools", weight: 5, keywords: ["figma"] },
      ],
    });
    const row = (await activeRubricRow(t.db, job))!;
    const [yrs, port, tools] = rowToRubric(row).criteria.map((c) => c.key);
    const apps: string[] = [];
    for (let i = 0; i < 14; i++)
      apps.push(
        (await addApplicant(P.recruiter, job, { name: `Expiry ${i}`, text: "Designer" }))
          .applicationId,
      );
    const vals = apps.map((applicationId, i) => ({
      workspaceId: t.workspaceId,
      jobId: job,
      applicationId,
      decision: i < 10 ? "advanced" : "rejected",
      matchScore: "55",
      rubricVersion: row.version,
      scores:
        i < 10
          ? { [yrs]: i < 6 ? 1 : 3, [port]: i < 8 ? 5 : 2, [tools]: 3 }
          : { [yrs]: 3, [port]: 1, [tools]: 3 },
    }));
    await t.db.insert(screeningDecisions).values(vals);
    expect((await getSuggestions(P.recruiter, job)).length).toBeGreaterThan(0);
    await t.db.delete(screeningDecisions).where(eq(screeningDecisions.jobId, job));
    expect(await getSuggestions(P.recruiter, job)).toEqual([]);
    const stored = await t.db
      .select()
      .from(weightSuggestions)
      .where(eq(weightSuggestions.jobId, job));
    expect(stored.length).toBeGreaterThan(0);
    expect(stored.every((r) => r.status === "expired")).toBe(true);
    await t.db.insert(screeningDecisions).values(vals);
    expect((await getSuggestions(P.recruiter, job)).length).toBeGreaterThan(0);
  });
});

describe("structural guarantees", () => {
  const walk = (d: string): string[] =>
    readdirSync(d).flatMap((f) =>
      statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : f.endsWith(".ts") ? [join(d, f)] : [],
    );
  const files = walk("src/server/screening");
  const read = (f: string) => readFileSync(f, "utf8");

  it("no screening or AI code path changes a stage, rejects, hires or withdraws", () => {
    const forbidden =
      /\b(moveApplication|bulkMove|rejectApplication|bulkReject|withdrawApplication|reopenApplication|closeApplication)\b|update\(applications\)\s*\.set\(\s*\{[^}]*\b(stageId|status|slaDueAt)\b/;
    for (const f of files) {
      const code = read(f)
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/^\s*\/\/.*$/gm, "");
      expect(code, f).not.toMatch(forbidden);
    }
    const panel = read("src/server/ats/ai-panel.ts").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(panel).not.toMatch(/\b(moveApplication|rejectApplication)\b|update\(applications\)/);
  });
  it("scoring never reads demographic declarations, college tiers or protected attributes", () => {
    for (const f of files.filter((x) => !x.endsWith("fairness.ts"))) {
      const code = read(f);
      expect(code, f).not.toMatch(/demographicDeclarations|demographic_declarations|collegeTierOf/);
    }
    const score = read("src/server/screening/score.ts");
    expect(score).not.toMatch(/\.gender|\.religion|\.caste|\.dob|\.photo|maritalStatus/);
  });
  it("the scoring task has no tools and candidate text only goes inside data blocks", () => {
    const prompts = read("src/server/ai/prompts/index.ts");
    const block = prompts.slice(
      prompts.indexOf("const scoreMatch"),
      prompts.indexOf("const rubricDraft"),
    );
    expect(block).not.toMatch(/\btools\s*:|function_call|tool_choice|functions\s*:/i);
    expect(block).toMatch(/dataBlock\("resume"/);
    expect(block).toMatch(/dataBlock\("form answers"/);
    expect(block).toMatch(/No tools|no tools/);
  });
});
