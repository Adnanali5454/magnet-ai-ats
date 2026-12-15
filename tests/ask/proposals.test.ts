/* eslint-disable @typescript-eslint/no-explicit-any */
/** Confirmation cards for tags, pools and tasks name the candidate and the target, are masked in blind mode and reject ids out of scope. */
import { beforeAll, describe, expect, it } from "vitest";
import { setupTestDb } from "../helpers/setup-test-db";
import { makeActors, newCandidate, openJob } from "../ats/_kit";
import * as A from "../../src/server/ats/applications";
import * as CRM from "../../src/server/ats/crm";
import type { Actor } from "../../src/server/ats/ctx";
import { buildProposal } from "../../src/server/chat/tools";
import { setBlindMode } from "../../src/server/screening/blind";

const t = setupTestDb("ask_proposals");
let P: Record<string, Actor>;
let visible = "";
let hidden = "";
let blindCand = "";
let pool = "";
const NAME = "Quentin Marlowe";
const BLIND = "Brigid Oakenshield";
const dump = (x: unknown) => JSON.stringify(x);

beforeAll(async () => {
  P = await makeActors(t);
  const job = await openJob(P.recruiter, {
    title: "Sales Associate",
    pipelineTemplate: "sales",
    hiringManagerId: P.manager.userId,
  });
  const c = await newCandidate(P.recruiter, { fullName: NAME });
  visible = c.id;
  await A.addApplication(P.recruiter, { candidateId: c.id, jobId: job.id });
  // not attached to any job the hiring manager owns
  hidden = (await newCandidate(P.recruiter, { fullName: "Hidden Person" })).id;
  const blindJob = await openJob(P.recruiter, { title: "Blind Role", pipelineTemplate: "sales" });
  const b = await newCandidate(P.recruiter, { fullName: BLIND });
  blindCand = b.id;
  await A.addApplication(P.recruiter, { candidateId: b.id, jobId: blindJob.id });
  await setBlindMode(P.recruiter, blindJob.id, true);
  pool = ((await CRM.createPool(P.recruiter, { name: "Warm leads" })) as any).id;
});

describe("write proposals are specific and scope checked", () => {
  it("tag card names the candidate and the tag", async () => {
    const p = await buildProposal(
      P.recruiter,
      "candidates_add_tag",
      { id: visible, tag: "star" },
      [],
    );
    expect(p.title).toContain(NAME);
    expect(p.title).toContain("star");
    expect(p.items[0].label).toBe(NAME);
  });
  it("pool card names the candidate and the pool", async () => {
    const p = await buildProposal(
      P.recruiter,
      "pools_add_member",
      { pool_id: pool, candidate_id: visible },
      [],
    );
    expect(p.title).toContain(NAME);
    expect(p.title).toContain("Warm leads");
  });
  it("task card names the candidate it is for", async () => {
    const p = await buildProposal(
      P.recruiter,
      "tasks_create",
      { title: "Call back", candidate_id: visible },
      [],
    );
    expect(p.title).toContain("Call back");
    expect(p.title).toContain(NAME);
  });
  it("blind mode: cards show the alias, never the name", async () => {
    for (const [tool, args] of [
      ["candidates_add_tag", { id: blindCand, tag: "x1" }],
      ["pools_add_member", { pool_id: pool, candidate_id: blindCand }],
      ["tasks_create", { title: "Ring them", candidate_id: blindCand }],
    ] as const) {
      const p = await buildProposal(P.recruiter, tool, args, []);
      expect(dump(p), tool).not.toContain(BLIND);
      expect(dump(p), tool).toMatch(/Candidate [A-Z0-9]{4}/);
    }
  });
  it("ids that do not exist or are out of scope are rejected at proposal time", async () => {
    const nobody = "00000000-0000-4000-8000-000000000001";
    await expect(
      buildProposal(P.recruiter, "candidates_add_tag", { id: nobody, tag: "a1" }, []),
    ).rejects.toThrow(/could not find/);
    await expect(
      buildProposal(
        P.recruiter,
        "pools_add_member",
        { pool_id: nobody, candidate_id: visible },
        [],
      ),
    ).rejects.toThrow(/pool/);
    await expect(
      buildProposal(P.recruiter, "tasks_create", { title: "Ghost", candidate_id: nobody }, []),
    ).rejects.toThrow();
    // a person whose data scope does not include the candidate (or who may not write at all)
    await expect(
      buildProposal(P.manager, "candidates_add_tag", { id: hidden, tag: "a1" }, []),
    ).rejects.toThrow();
    await expect(
      buildProposal(P.viewer, "candidates_add_tag", { id: visible, tag: "a1" }, []),
    ).rejects.toThrow();
    await expect(
      buildProposal(P.viewer, "pools_add_member", { pool_id: pool, candidate_id: visible }, []),
    ).rejects.toThrow();
  });
});
