/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import { makeFixtures } from "../helpers/search-fixtures";
import { makeActors, openJob, newCandidate } from "../ats/_kit";
import * as A from "../../src/server/ats/applications";
import * as C from "../../src/server/ats/candidates";
import * as CRM from "../../src/server/ats/crm";
import * as J from "../../src/server/ats/jobs";
import type { Actor } from "../../src/server/ats/ctx";
import {
  applications,
  auditLog,
  candidateEmbeddings,
  candidates,
  duplicateReviews,
  sources,
  workspaces,
} from "../../src/server/db/schema";
import {
  backfill,
  embedCandidates,
  embeddingCoverage,
  staleCandidateIds,
} from "../../src/server/search/embed";
import { clearQueryCache, RRF_K } from "../../src/server/search/query";
import * as S from "../../src/server/search/service";
import { ensureAtsDefaults } from "../../src/server/ats/crm";
import { setUserRoles, upsertUser } from "../../src/server/services/bootstrap";

const t = setupTestDb("search");
let P: Record<string, Actor>;
const fx = makeFixtures(8);
const idOf = new Map<string, string>(); // email -> candidate id
let job: Awaited<ReturnType<typeof openJob>>;

const consentFor = (i: number) =>
  i % 2 === 0 ? { purpose: "talent_pool", channel: "careers_site" } : undefined;

beforeAll(async () => {
  P = await makeActors(t);
  for (const [i, f] of fx.entries()) {
    const r = await C.createCandidate(P.admin, {
      fullName: f.fullName,
      email: f.email,
      headline: f.headline,
      currentTitle: f.currentTitle,
      currentCompany: f.currentCompany,
      city: f.city,
      skills: f.skills,
      totalExperienceMonths: f.totalExperienceMonths,
      noticePeriodDays: f.noticePeriodDays,
      consent: consentFor(i),
      allowDuplicate: true,
    });
    idOf.set(f.email, r.candidate.id);
  }
  await backfill(t.db, t.workspaceId, 1000);
  job = await openJob(P.recruiter, {
    title: "Frontend Engineer",
    skillsMust: ["react", "typescript"],
    skillsNice: ["css"],
    description: "Build accessible React interfaces for our event products.",
  });
});

const names = (res: { data: any[] }) => res.data.map((r) => r.id);
const clusterOf = (id: string) => fx.find((f) => idOf.get(f.email) === id)?.cluster;

describe("embeddings", () => {
  it("every candidate has a vector and nothing is stale", async () => {
    const cov = await embeddingCoverage(t.db, t.workspaceId);
    expect(cov.candidates).toBe(fx.length);
    expect(cov.embedded).toBe(fx.length);
    expect(cov.model).toBe("mock");
    expect(await staleCandidateIds(t.db, t.workspaceId)).toHaveLength(0);
  });
  it("embedding unchanged text again costs nothing, a changed profile is re-embedded", async () => {
    const id = [...idOf.values()][0];
    const again = await embedCandidates(t.db, t.workspaceId, [id]);
    expect(again).toMatchObject({ embedded: 0, unchanged: 1 });
    await C.updateCandidate(P.admin, id, { skills: ["rust", "kernel"] });
    expect(await staleCandidateIds(t.db, t.workspaceId)).toContain(id);
    const r = await embedCandidates(t.db, t.workspaceId, [id]);
    expect(r.embedded).toBe(1);
    const [row] = await t.db
      .select()
      .from(candidateEmbeddings)
      .where(eq(candidateEmbeddings.candidateId, id));
    expect(row.embedding).toHaveLength(1536);
  });
  it("the vector text holds no name, e-mail or phone", async () => {
    const { candidateEmbeddingText } = await import("../../src/server/search/text");
    const txt = candidateEmbeddingText({
      headline: "Builds things",
      skills: ["react"],
      currentTitle: "Engineer",
    });
    expect(txt).not.toMatch(/@|\d{8}/);
  });
});

describe("ranking", () => {
  it("semantic ranking puts the right cluster first", async () => {
    for (const [q, cluster] of [
      ["react frontend developer", "frontend"],
      ["sales executive who can negotiate with customers", "sales"],
      ["event operations and vendor budgeting", "operations"],
      ["seo and google ads marketer", "marketing"],
      ["product designer with figma and prototyping", "design"],
    ] as const) {
      const res = await S.searchCandidates(P.admin, { q, limit: 8, mode: "semantic" });
      const top = res.data.slice(0, 5).map((r) => clusterOf(r.id));
      expect(top.filter((c) => c === cluster).length, q).toBeGreaterThanOrEqual(4);
    }
  });
  it("hybrid fusion is reciprocal rank fusion of the two lists", async () => {
    clearQueryCache();
    const res = await S.searchCandidates(P.admin, { q: "react typescript developer", limit: 20 });
    const both = res.data.find(
      (r) => r.match.semantic_rank != null && r.match.keyword_rank != null,
    )!;
    expect(both).toBeTruthy();
    const expected =
      1 / (RRF_K + both.match.semantic_rank!) + 1 / (RRF_K + both.match.keyword_rank!);
    const best = 2 / (RRF_K + 1);
    expect(both.relevance).toBe(Math.min(100, Math.round((expected / best) * 100)));
    // sorted by fused score
    const rel = res.data.map((r) => r.relevance);
    expect([...rel].sort((a, b) => b - a)).toEqual(rel);
    // an item found by both lists beats an item found by only one at the same rank
    const kwOnly = await S.searchCandidates(P.admin, {
      q: "react typescript developer",
      limit: 20,
      mode: "keyword",
    });
    expect(kwOnly.data.every((r) => r.match.semantic_rank == null)).toBe(true);
    const semOnly = await S.searchCandidates(P.admin, {
      q: "react typescript developer",
      limit: 20,
      mode: "semantic",
    });
    expect(semOnly.data.every((r) => r.match.keyword_rank == null)).toBe(true);
  });
  it("empty query lists newest first inside the filters", async () => {
    const res = await S.searchCandidates(P.admin, { q: "", limit: 5, filters: { city: "Pune" } });
    expect(res.data.length).toBe(5);
    expect(res.data.every((r) => r.city === "Pune")).toBe(true);
  });
  it("reasons name matched skills", async () => {
    const res = await S.searchCandidates(P.admin, {
      q: "react",
      limit: 5,
      filters: { skills: ["react"] },
    });
    expect(res.data[0].matched_skills).toContain("react");
    expect(res.data[0].reasons.join(" ")).toMatch(/react/);
  });
});

describe("filters", () => {
  it("city, notice, experience, skills, source, stage and pool", async () => {
    const pune = await S.searchCandidates(P.admin, {
      q: "engineer",
      limit: 50,
      filters: { city: "pune" },
    });
    expect(pune.data.every((r) => r.city === "Pune")).toBe(true);
    const quick = await S.searchCandidates(P.admin, {
      q: "engineer",
      limit: 50,
      filters: { notice_max_days: 15 },
    });
    expect(quick.data.length).toBeGreaterThan(0);
    expect(quick.data.every((r) => (r.notice_period_days ?? 999) <= 15)).toBe(true);
    const senior = await S.searchCandidates(P.admin, {
      q: "",
      limit: 50,
      filters: { exp_min_months: 60, exp_max_months: 84 },
    });
    expect(
      senior.data.every(
        (r) => r.total_experience_months! >= 60 && r.total_experience_months! <= 84,
      ),
    ).toBe(true);
    const sk = await S.searchCandidates(P.admin, {
      q: "",
      limit: 50,
      filters: { skills: ["react", "typescript"] },
    });
    expect(sk.data.length).toBeGreaterThan(0);
    expect(
      sk.data.every((r) => r.skills.includes("react") && r.skills.includes("typescript")),
    ).toBe(true);
    const src = await S.searchCandidates(P.admin, {
      q: "",
      limit: 5,
      filters: { source: "manual" },
    });
    expect(src.data.length).toBe(5);
    const none = await S.searchCandidates(P.admin, {
      q: "",
      limit: 5,
      filters: { source: "nope" },
    });
    expect(none.data).toHaveLength(0);
    // stage and pool
    const one = [...idOf.values()][3];
    const app = await A.addApplication(P.recruiter, { candidateId: one, jobId: job.id });
    const inApplied = await S.searchCandidates(P.admin, {
      q: "",
      limit: 5,
      filters: { stage: "applied" },
    });
    expect(names(inApplied)).toContain(one);
    await A.bulkMove(P.recruiter, [app.id], (await J.getJob(P.recruiter, job.id)).stages[1].id);
    const stillApplied = await S.searchCandidates(P.admin, {
      q: "",
      limit: 5,
      filters: { stage: "applied" },
    });
    expect(names(stillApplied)).not.toContain(one);
    const pool = await CRM.createPool(P.admin, { name: "Search pool" });
    await CRM.addToPool(P.admin, pool.id, one);
    const inPool = await S.searchCandidates(P.admin, {
      q: "",
      limit: 5,
      filters: { pool_id: pool.id },
    });
    expect(names(inPool)).toEqual([one]);
    await t.db.delete(applications).where(eq(applications.id, app.id));
  });
});

describe("consent for future jobs", () => {
  it("rediscovery only returns people who agreed; withdrawing removes them", async () => {
    const res = await S.rediscoverForJob(P.admin, job.id, { limit: 50 });
    expect(res.data.length).toBeGreaterThan(5);
    const consented = new Set(fx.filter((_, i) => i % 2 === 0).map((f) => idOf.get(f.email)));
    expect(res.data.every((r) => consented.has(r.id))).toBe(true);
    expect(res.data.every((r: any) => r.future_jobs_consent === true)).toBe(true);
    // frontend people come first
    expect(res.data.slice(0, 3).every((r) => clusterOf(r.id) === "frontend")).toBe(true);
    const victim = res.data[0].id;
    await C.setConsent(P.admin, victim, { purpose: "talent_pool", given: false });
    const after = await S.rediscoverForJob(P.admin, job.id, { limit: 50 });
    expect(names(after)).not.toContain(victim);
    // and a later yes brings them back
    await C.setConsent(P.admin, victim, { purpose: "talent_pool", given: true });
    expect(names(await S.rediscoverForJob(P.admin, job.id, { limit: 50 }))).toContain(victim);
  });
  it("normal search shows everyone, with a consent flag; consent=future_jobs narrows it", async () => {
    const all = await S.searchCandidates(P.admin, { q: "", limit: 50 });
    expect(all.data.length).toBeGreaterThanOrEqual(45);
    expect(all.data.some((r: any) => r.future_jobs_consent === false)).toBe(true);
    const only = await S.searchCandidates(P.admin, {
      q: "",
      limit: 50,
      filters: { consent: "future_jobs" },
    });
    expect(only.data.every((r: any) => r.future_jobs_consent)).toBe(true);
  });
  it("reasons: matched skills and similar past roles", async () => {
    const res = await S.rediscoverForJob(P.admin, job.id, { limit: 10 });
    const top: any = res.data[0];
    expect(top.matched_skills.length).toBeGreaterThan(0);
    expect(top.similar_roles.join(" ")).toMatch(/Frontend|UI|React/i);
    expect(top.reasons.length).toBeGreaterThan(0);
  });
});

describe("add to job", () => {
  it("skips people already in the job, people with open duplicate reviews, withdrawn consent and non active; adds the rest with source Rediscovery", async () => {
    const res = await S.rediscoverForJob(P.admin, job.id, { limit: 10 });
    const ids = res.data.map((r) => r.id);
    const [a, b, c, d, e] = ids;
    // b already applied elsewhere in this job
    await A.addApplication(P.recruiter, { candidateId: b, jobId: job.id });
    // c has a duplicate review waiting
    await t.db
      .insert(duplicateReviews)
      .values({ workspaceId: t.workspaceId, candidateId: c, matchId: ids[9] });
    // d archived
    await t.db.update(candidates).set({ status: "archived" }).where(eq(candidates.id, d));
    // e not consented (a stranger id from the non consented half)
    const noConsent = idOf.get(fx[1].email)!;
    const dry = await S.addRediscovered(P.recruiter, job.id, {
      candidate_ids: [a, b, c, d, noConsent],
      dry_run: true,
    });
    expect(dry).toMatchObject({ dry_run: true, added: 1, skipped: 4 });
    expect(
      await t.db
        .select()
        .from(applications)
        .where(and(eq(applications.jobId, job.id), eq(applications.candidateId, a))),
    ).toHaveLength(0);
    const done = await S.addRediscovered(P.recruiter, job.id, {
      candidate_ids: [a, b, c, d, noConsent, e],
    });
    expect(done.added).toBe(2);
    const apps = await t.db
      .select()
      .from(applications)
      .where(and(eq(applications.jobId, job.id), eq(applications.candidateId, a)));
    expect(apps).toHaveLength(1);
    const [src] = await t.db.select().from(sources).where(eq(sources.id, apps[0].sourceId!));
    expect(src.key).toBe("rediscovery");
    const log = await t.db.select().from(auditLog).where(eq(auditLog.action, "rediscovery.added"));
    expect(log.length).toBeGreaterThan(0);
    // running it again adds nobody twice
    const again = await S.addRediscovered(P.recruiter, job.id, { candidate_ids: [a, e] });
    expect(again.added).toBe(0);
    // they no longer appear in the rediscovery list
    expect(names(await S.rediscoverForJob(P.admin, job.id, { limit: 50 }))).not.toContain(a);
  });
});

describe("scope and isolation", () => {
  it("a hiring manager only finds candidates of their own jobs", async () => {
    const mine = await openJob(P.recruiter, {
      title: "Designer",
      skillsMust: ["figma"],
      hiringManagerId: P.manager.userId,
    });
    const cand = idOf.get(fx[20].email)!;
    await A.addApplication(P.recruiter, { candidateId: cand, jobId: mine.id });
    const res = await S.searchCandidates(P.manager, { q: "", limit: 50 });
    expect(names(res)).toEqual([cand]);
    const other = await S.searchCandidates(P.manager2, { q: "", limit: 50 });
    expect(other.data).toHaveLength(0);
    // rediscovery for their own job only sees what they may see (nobody else's candidates)
    const re = await S.rediscoverForJob(P.manager, mine.id, {});
    expect(re.data.every((r) => r.id === cand)).toBe(true);
  });
  it("interviewer and agency are limited; internal filters are refused", async () => {
    const ivr = await S.searchCandidates(P.interviewer, { q: "", limit: 50 });
    expect(ivr.data).toHaveLength(0);
    const ag = await S.searchCandidates(P.agency, { q: "", limit: 50 });
    expect(ag.data).toHaveLength(0);
    await expect(
      S.searchCandidates(P.agency, { q: "x", filters: { source: "manual" } }),
    ).rejects.toThrow(/cannot filter/);
    await expect(
      S.searchCandidates(P.interviewer, { q: "x", filters: { consent: "future_jobs" } }),
    ).rejects.toThrow();
    await expect(S.rediscoverForJob(P.agency, job.id, {})).rejects.toThrow();
    await expect(
      S.addRediscovered(P.viewer, job.id, { candidate_ids: [[...idOf.values()][0]] }),
    ).rejects.toThrow();
  });
  it("no contact details in results", async () => {
    const res = await S.searchCandidates(P.admin, { q: "react", limit: 3 });
    expect(JSON.stringify(res)).not.toMatch(/fixture\d+@example\.test|"phone"|"email"/);
  });
  it("another workspace never shows up", async () => {
    const [w2] = await t.db
      .insert(workspaces)
      .values({ slug: "client-two", name: "Client Two", kind: "client" })
      .returning();
    const u = await upsertUser(t.db, { email: "wendy.two@example.test", name: "Wendy Two" });
    await setUserRoles(t.db, w2.id, u.id, ["magnet_admin"]);
    await ensureAtsDefaults(t.db, w2.id);
    const A2: Actor = {
      db: t.db,
      workspaceId: w2.id,
      userId: u.id,
      email: u.email,
      name: "Wendy Two",
      roles: ["magnet_admin"],
      label: u.email,
    };
    const mine = await C.createCandidate(A2, {
      fullName: "Zed Unique",
      email: "zed@example.test",
      skills: ["react"],
      headline: "React developer",
      consent: { purpose: "talent_pool" },
    });
    await embedCandidates(t.db, w2.id, [mine.candidate.id]);
    const fromOne = await S.searchCandidates(P.admin, { q: "zed unique react", limit: 50 });
    expect(names(fromOne)).not.toContain(mine.candidate.id);
    const fromTwo = await S.searchCandidates(A2, { q: "react", limit: 50 });
    expect(names(fromTwo)).toEqual([mine.candidate.id]);
    const cross = await S.addRediscovered(P.recruiter, job.id, {
      candidate_ids: [mine.candidate.id],
    });
    expect(cross.added).toBe(0);
  });
  it("a new candidate created through the service is picked up by the sweep", async () => {
    const c = await newCandidate(P.admin, { skills: ["kubernetes"], headline: "platform wizard" });
    expect(await staleCandidateIds(t.db, t.workspaceId)).toContain(c.id);
    await backfill(t.db, t.workspaceId, 100);
    expect(await staleCandidateIds(t.db, t.workspaceId)).toHaveLength(0);
    const res = await S.searchCandidates(P.admin, { q: "kubernetes platform", limit: 5 });
    expect(names(res)).toContain(c.id);
  });
});
void sql;
