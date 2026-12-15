/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeAll, describe, expect, it } from "vitest";
import { setupTestDb } from "../helpers/setup-test-db";
import { makeActors, openJob } from "../ats/_kit";
import { useCollectingQueue } from "../helpers/screening-kit";
import { PROTECTED_RX, saveRubric } from "../../src/server/screening/rubric";
import { redactRules } from "../../src/server/screening/redact";
import type { Actor } from "../../src/server/ats/ctx";

const t = setupTestDb("screening");
let P: Record<string, Actor>;
let jobId = "";
beforeAll(async () => {
  P = (await makeActors(t)) as never;
  useCollectingQueue();
  jobId = (await openJob(P.recruiter)).id;
});

const base = { criteria: [{ label: "TypeScript", weight: 5, keywords: ["typescript"] }] };

describe("rubric protected attribute check covers every string that reaches a prompt or a rule", () => {
  it("rejects keywords, red flag descriptions, evidence rules, knock-out labels and params, and the change note", async () => {
    const cases: any[] = [
      { criteria: [{ label: "TypeScript", weight: 5, keywords: ["young", "typescript"] }] },
      { ...base, redFlags: [{ label: "Gap", description: "Prefer unmarried people" }] },
      { ...base, evidenceRules: "Favour candidates from top college alumni" },
      { ...base, knockouts: [{ type: "skill", label: "Must be Hindu", params: { skill: "x" } }] },
      { ...base, knockouts: [{ type: "skill", label: "Skill", params: { skill: "wheelchair" } }] },
      { ...base, changeNote: "Looking for someone aged 25 to 30" },
      { criteria: [{ label: "Name origin check", weight: 2 }] },
      { criteria: [{ label: "Pregnancy plans", weight: 2 }] },
    ];
    for (const c of cases)
      await expect(saveRubric(P.recruiter, jobId, c), JSON.stringify(c)).rejects.toThrow(
        /cannot be about/,
      );
  });
  it("still accepts ordinary work criteria", async () => {
    for (const s of [
      "Led a team of five",
      "Regional sales manager",
      "Node.js and SQL",
      "Mentored juniors",
    ])
      expect(PROTECTED_RX.test(s), s).toBe(false);
    const ok: any = await saveRubric(P.recruiter, jobId, {
      ...base,
      redFlags: [{ label: "Unexplained gap" }],
      evidenceRules: "Count a skill only when work done with it is described.",
    });
    expect(ok.version).toBeGreaterThan(0);
  });
});

describe("redaction covers age, health, family and college cues", () => {
  const out = (s: string) => redactRules(s, { names: [] }).text;
  it("strips cues that are not keyword fields", () => {
    const text = [
      "Born 1996 in a small town",
      "Class of 2018, batch 2014-2018",
      "Backend Engineer, 2019 - 2023",
      "Volunteered at the local temple and the church choir",
      "Took maternity leave and later paternity leave support, mother of two daughters",
      "Uses a wheelchair; ADHD; differently abled",
      "Alumnus of Stanford. Studied at Delhi Public School",
      "Maintained the parent company billing component",
    ].join("\n");
    const r = out(text);
    for (const leak of [
      "1996",
      "Class of 2018",
      "2014",
      "2019",
      "2023",
      "temple",
      "church",
      "maternity",
      "paternity",
      "daughters",
      "wheelchair",
      "ADHD",
      "differently abled",
      "Stanford",
      "Public School",
    ])
      expect(r.toLowerCase(), leak).not.toContain(leak.toLowerCase());
    expect(r).toContain("(4 years)"); // job length survives without the dates
    expect(r).toContain("parent company billing component");
    expect(r.split("\n")).toHaveLength(text.split("\n").length);
  });
});
