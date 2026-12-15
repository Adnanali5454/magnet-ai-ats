/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Blind mode safety net. Any server file that selects a candidate's name must either use the blind helpers (screening/blind.ts) or be listed
 * here with the reason it is safe. A new surface that forgets blind mode therefore fails CI.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

import { sql } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import { makeActors, openJob, newCandidate } from "../ats/_kit";
import * as A from "../../src/server/ats/applications";
import * as C from "../../src/server/ats/candidates";
import * as CRM from "../../src/server/ats/crm";
import * as S from "../../src/server/search/service";
import { stuckCandidates } from "../../src/server/analytics/pipeline";
import { setBlindMode, unblind } from "../../src/server/screening/blind";
import type { Actor } from "../../src/server/ats/ctx";
import { useCollectingQueue } from "../helpers/screening-kit";

const SELECTS_NAME =
  /candidates\.fullName|\bc\.full_name\b|\bc\.fullName\b|\bcand\.full_name\b|select[^;`]*\bfull_name\b/;
const USES_HELPER = /screening\/blind"|from "\.\/blind"/;

/** file -> why it may read a candidate name without the blind helpers */
const ALLOW: Record<string, string> = {
  "src/server/chat/mock-agent.ts": "formats tool output that was already masked",
  "src/server/intake/pipeline.ts":
    "intake of a new file: the name is written to the record, nothing is shown from a blind job",
  "src/server/intake/dedupe.ts":
    "duplicate lookup used inside intake; screens that show it use duplicates.ts",
  "src/server/intake/spreadsheet.ts": "import preview of uploaded rows, before a candidate exists",
  "src/server/intake/review.ts": "the parsed file under review, before any application exists",
  "src/server/careers/apply.ts": "the applicant's own submission",
  "src/server/services/demo-ats.ts": "invented demo data seeder",
  "src/server/ai/rule-extract.ts": "extracts a name from resume text",
  "src/server/interviews/messages.ts": "message addressed to the candidate themselves",
  "src/server/comms/common.ts":
    "loads the contact to address a message to the candidate themselves; inbox lists use maskIdentityRows",
  "src/server/comms/templates.ts":
    "fills {{candidate.first_name}} in a message addressed to the candidate themselves",
  "src/server/portal/service.ts":
    "the signed-in candidate's own portal greets them by name; no recruiter surface",
  "src/server/verification/employer.ts":
    "the e-mail and reply form for a past employer name the candidate who agreed to the check; no recruiter list",
  "src/server/automations/engine.ts":
    "merge fields for messages addressed to the candidate themselves; run step input and output are redacted of contact data",
  "src/server/assessments/attempt.ts":
    "the candidate's own test page greets them by their first name; no recruiter surface",
  "src/server/capture/paste.ts":
    "the preview shows names read from the text a recruiter just pasted, before any candidate exists",
  "src/server/campus/tpo.ts":
    "the placement officer of a college sees the names of their own college's students (they registered through that college); one college only, no contact details, no marks before results are published; not a reviewer surface",
  "src/server/prescreen/voice.ts":
    "the candidate's own voice pre-screen page greets them by their first name; no recruiter surface",
  "src/server/transcripts/ingest.ts":
    "reads the name only to take it out of the search index and the model input; nothing is shown",
};

const walk = (d: string): string[] =>
  readdirSync(d).flatMap((f) =>
    statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : f.endsWith(".ts") ? [join(d, f)] : [],
  );

describe("blind mode covers every surface that selects a candidate name", () => {
  const files = walk("src/server").filter((f) => !f.includes("/db/schema"));
  it("files selecting candidates.full_name use the blind helpers or are allowlisted", () => {
    const bad = files.filter((f) => {
      const src = readFileSync(f, "utf8");
      return (
        SELECTS_NAME.test(src) &&
        !USES_HELPER.test(src) &&
        !(f in ALLOW) &&
        !f.endsWith("screening/blind.ts")
      );
    });
    expect(
      bad,
      "These files select a candidate name without blind mode. Use maskIdentityRows or allowlist with a reason.",
    ).toEqual([]);
  });
  it("the allowlist has no stale entries", () => {
    for (const f of Object.keys(ALLOW)) expect(files, f).toContain(f);
  });
});

// ---- behaviour: the surfaces really mask -------------------------------------------------------------------------------------------

const t = setupTestDb("screening");
const NAME = "Zelda Quillfeather";
let P: Record<string, Actor>;
let blindJob = "";
let otherJob = "";
let zid = "";
let zapp = "";
const dump = (x: unknown) => JSON.stringify(x);

describe("blinded candidates are masked on every surface", () => {
  beforeAll(async () => {
    P = (await makeActors(t)) as never;
    useCollectingQueue();
    blindJob = (await openJob(P.recruiter)).id;
    otherJob = (await openJob(P.recruiter, { title: "Platform Engineer" })).id;
    const r = await C.createCandidate(P.admin, {
      fullName: NAME,
      email: "zelda@example.test",
      headline: "Quillfeather the Brave",
      city: "Pune",
      skills: ["typescript", "sql"],
      consent: { purpose: "talent_pool", channel: "careers_site" },
    });
    zid = r.candidate.id;
    const app = await A.addApplication(P.recruiter, { candidateId: zid, jobId: blindJob });
    zapp = app.id;
    await setBlindMode(P.recruiter, blindJob, true);
  });

  it("global search never matches by name or city, and lists show the alias", async () => {
    const byName = await S.searchCandidates(P.recruiter, { q: "Quillfeather", mode: "keyword" });
    expect(byName.data).toEqual([]);
    const byCity = await S.searchCandidates(P.recruiter, { filters: { city: "Pune" } });
    expect(byCity.data.find((r: any) => r.id === zid)).toBeUndefined();
    const all = await S.searchCandidates(P.recruiter, { q: "" });
    const row: any = all.data.find((r: any) => r.id === zid);
    expect(row.full_name).toMatch(/^Candidate /);
    expect(dump(all)).not.toContain("Quillfeather");
    expect(row.headline).toBeNull();
  });

  it("rediscovery and its add step mask the name", async () => {
    const res = await S.rediscoverForJob(P.recruiter, otherJob);
    expect(dump(res)).not.toContain("Quillfeather");
    expect(res.data.some((r: any) => r.id === zid)).toBe(true);
    const dry = await S.addRediscovered(P.recruiter, otherJob, {
      candidate_ids: [zid],
      dry_run: true,
    });
    expect(dump(dry)).not.toContain("Quillfeather");
  });

  it("similar candidates, pools, tasks and stuck candidates mask the name", async () => {
    const other = await newCandidate(P.admin, { skills: ["typescript", "sql"] });
    expect(dump(await C.similarCandidates(P.recruiter, other.id))).not.toContain("Quillfeather");
    const pool: any = await CRM.createPool(P.recruiter, { name: "Blind pool" });
    await CRM.addToPool(P.recruiter, pool.id, zid);
    expect(dump(await CRM.getPool(P.recruiter, pool.id))).not.toContain("Quillfeather");
    await CRM.createTask(P.recruiter, { title: `Call ${NAME}`, candidateId: zid });
    expect(dump(await CRM.listTasks(P.recruiter, { mine: true }))).not.toContain("Quillfeather");
    await t.db.execute(
      sql`update applications set stage_entered_at = now() - interval '30 days' where id = ${zapp}`,
    );
    expect(dump(await stuckCandidates(P.admin, { days: 1 }))).not.toContain("Quillfeather");
  });

  it("stored task text uses the alias and the SLA nudge too", async () => {
    await t.db.execute(
      sql`update applications set sla_due_at = now() - interval '1 day' where id = ${zapp}`,
    );
    const { createSlaNudges } = await import("../../src/server/ats/applications");
    await createSlaNudges(t.db, t.workspaceId);
    const rows = await t.db.execute<{ title: string }>(
      sql`select title from tasks where kind = 'sla_nudge' and application_id = ${zapp}`,
    );
    expect([...rows].length).toBe(1);
    expect(dump([...rows])).not.toContain("Quillfeather");
  });

  it("interviews: the list, the panel kit and the duplicate lookup mask the name", async () => {
    const { createInterview, listInterviews } = await import("../../src/server/interviews/service");
    const { getPanelKit } = await import("../../src/server/interviews/kit");
    const made: any = await createInterview(P.recruiter, {
      application_id: zapp,
      mode: "self_schedule",
      participants: [{ user_id: P.manager.userId, role: "lead" }],
    } as never);
    const id = made.id ?? made.interview?.id;
    expect(id).toBeTruthy();
    expect(dump(made)).not.toContain("Quillfeather");
    expect(dump(await listInterviews(P.recruiter, {} as never))).not.toContain("Quillfeather");
    const kit: any = await getPanelKit(P.recruiter, id);
    expect(dump(kit)).not.toContain("Quillfeather");
    expect(kit.candidate.blinded).toBe(true);
    expect(kit.candidate.headline).toBeNull();
    expect(kit.resume).toBeNull();
    const dups = await C.findDuplicates(P.recruiter, { email: "zelda@example.test" });
    expect(dups.length).toBe(1);
    expect(dump(dups)).not.toContain("Quillfeather");
  });

  it("the blinded profile is an allowlist: no summary, languages, links, pay or names, and free text is redacted", async () => {
    await C.addProfileVersion(
      P.admin,
      zid,
      {
        fullName: NAME,
        summary: "Zelda is a proud Hindu mother of two from Pune",
        languages: ["Marathi", "Hindi"],
        compensation: { current: 1200000 },
        currentCtc: 1200000,
        dob: "1990-02-03",
        photo: "https://example.test/z.jpg",
        links: [{ label: "site", url: "https://zelda.example.test" }],
        description: "Likes cricket",
        skills: ["typescript", "sql"],
        certifications: ["AWS Developer, held by Zelda Quillfeather"],
        education: [
          { institution: "Madras Christian College", degree: "BSc", field: "Maths", year: 2012 },
        ],
        experience: [
          {
            company: "Acme Labs",
            title: "Engineer",
            months: 36,
            start: "2018-01",
            end: null,
            current: true,
            description: "Zelda led the team",
          },
        ],
      } as never,
      "manual",
    );
    const c360: any = await C.getCandidate(P.recruiter, zid);
    expect(c360.blind.on).toBe(true);
    const data = c360.profile.data;
    expect(Object.keys(data).sort()).toEqual([
      "certifications",
      "education",
      "experience",
      "skills",
      "total_experience_months",
    ]);
    expect(data.experience[0]).toEqual({ company: "Acme Labs", title: "Engineer", months: 36 });
    expect(data.skills).toEqual(["typescript", "sql"]);
    const all = dump(c360);
    for (const leak of [
      "Quillfeather",
      "Hindu",
      "Marathi",
      "1200000",
      "1990",
      "cricket",
      "zelda.example",
      "Madras",
      "led the team",
    ])
      expect(all, leak).not.toContain(leak);
  });

  it("the anonymised resume is for the hiring team only, not interviewers or agencies", async () => {
    const { anonymisedResume } = await import("../../src/server/screening/blind");
    const ok = await anonymisedResume(P.recruiter, zapp);
    expect(ok.alias).toMatch(/^Candidate /);
    await expect(anonymisedResume(P.interviewer, zapp)).rejects.toThrow();
    await expect(anonymisedResume(P.agency, zapp)).rejects.toThrow();
    await expect(anonymisedResume(P.manager2, zapp)).rejects.toThrow();
  });

  it("un-blinding shows the real name to that person only", async () => {
    await unblind(P.recruiter, zapp, "Shortlisted, calling today");
    expect(
      dump(await S.searchCandidates(P.recruiter, { q: "Quillfeather", mode: "keyword" })),
    ).toContain("Quillfeather");
    expect(dump(await S.searchCandidates(P.admin, { q: "" }))).not.toContain("Quillfeather");
  });
});
