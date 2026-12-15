/**
 * npm run perf:search: measures hybrid search over 10,000 invented candidates (mark: p95 under 500 ms).
 * Uses its own throwaway database (magnet_test_<MAGNET_TEST_PREFIX>perf_search on the local docker Postgres) and the mock embeddings,
 * so the numbers are the database and server side only; a real embedding provider adds its own network time for the query text (cached for 10 minutes).
 */
import { performance } from "node:perf_hooks";
import { ensureTestDatabase, testDbUrl } from "../tests/helpers/test-db";
import { makeFixtures } from "../tests/helpers/search-fixtures";

const N = Number(process.env.PERF_CANDIDATES ?? 10_000);
const RUNS = Number(process.env.PERF_RUNS ?? 300);
await ensureTestDatabase("perf_search");
const url = testDbUrl("perf_search");
process.env.DATABASE_URL = url;
const { createDb } = await import("../src/server/db/client");
const { runMigrations } = await import("../src/server/db/migrate");
const { bootstrap, setUserRoles, upsertUser } = await import("../src/server/services/bootstrap");
const { hashEmbedding } = await import("../src/server/ai/providers/mock");
const { candidateEmbeddingText, hashText } = await import("../src/server/search/text");
const { candidates, candidateEmbeddings, consents, jobs } = await import("../src/server/db/schema");
const S = await import("../src/server/search/service");
const { backfill } = await import("../src/server/search/embed");
const { ensureAtsDefaults } = await import("../src/server/ats/crm");
const J = await import("../src/server/ats/jobs");

const { db, sql } = createDb(url, 4);
await sql.unsafe(
  "drop schema if exists public cascade; drop schema if exists drizzle cascade; create schema public;",
);
await runMigrations(db);
const ws = await bootstrap(db);
await ensureAtsDefaults(db, ws.id);
const u = await upsertUser(db, { email: "perf.admin@example.test", name: "Perf Admin" });
await setUserRoles(db, ws.id, u.id, ["magnet_admin"]);
const actor = {
  db,
  workspaceId: ws.id,
  userId: u.id,
  email: u.email,
  name: u.name,
  roles: ["magnet_admin" as const],
  label: u.email,
};

console.log(`Building ${N} invented candidates...`);
const t0 = performance.now();
const per = Math.ceil(N / 6);
const all = [] as ReturnType<typeof makeFixtures>;
for (let s = 1; all.length < N; s++) all.push(...makeFixtures(per > 40 ? 40 : per, s));
const rows = all.slice(0, N);
for (let i = 0; i < rows.length; i += 1000) {
  const chunk = rows.slice(i, i + 1000);
  const ins = await db
    .insert(candidates)
    .values(
      chunk.map((f, k) => ({
        workspaceId: ws.id,
        fullName: f.fullName,
        headline: f.headline,
        currentTitle: f.currentTitle,
        currentCompany: f.currentCompany,
        city: f.city,
        skills: f.skills,
        totalExperienceMonths: f.totalExperienceMonths + (k % 7),
        noticePeriodDays: f.noticePeriodDays,
        searchText: [
          f.fullName,
          f.headline,
          f.currentCompany,
          f.currentTitle,
          f.city,
          ...f.skills,
        ].join(" "),
      })),
    )
    .returning({ id: candidates.id });
  await db.insert(consents).values(
    ins
      .filter((_, k) => k % 2 === 0)
      .map((r) => ({
        workspaceId: ws.id,
        candidateId: r.id,
        purpose: "talent_pool",
        given: true,
        givenAt: new Date(),
      })),
  );
  await db.insert(candidateEmbeddings).values(
    ins.map((r, k) => {
      const f = chunk[k];
      const text = candidateEmbeddingText({ ...f, totalExperienceMonths: f.totalExperienceMonths });
      return {
        workspaceId: ws.id,
        candidateId: r.id,
        model: "mock",
        contentHash: hashText("mock", text),
        embedding: hashEmbedding(text),
      };
    }),
  );
}
await sql`analyze`;
console.log(`Loaded in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
const stale = await backfill(db, ws.id, 5);
console.log(`Stale after load: ${stale.processed}`);

const job = await J.createJob(actor, {
  title: "Frontend Engineer",
  skillsMust: ["react", "typescript"],
  skillsNice: ["css"],
  description: "Build accessible React interfaces.",
} as never);
void jobs;

const QUERIES = [
  "react frontend developer",
  "sales executive negotiation crm",
  "event operations vendor budgeting",
  "seo google ads marketer",
  "product designer figma prototyping",
  "node postgres backend engineer",
  "someone who runs live events on time",
  "growth marketer with analytics",
  "ux research and branding",
  "account manager communication excel",
];
const pct = (a: number[], p: number) =>
  a.slice().sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor((p / 100) * a.length))];
const report = (name: string, a: number[]) =>
  console.log(
    `${name.padEnd(34)} n=${String(a.length).padStart(3)}  p50 ${pct(a, 50).toFixed(0).padStart(4)} ms  p95 ${pct(a, 95).toFixed(0).padStart(4)} ms  p99 ${pct(a, 99).toFixed(0).padStart(4)} ms  max ${Math.max(...a).toFixed(0)} ms`,
  );

async function timed(fn: () => Promise<unknown>) {
  const s = performance.now();
  await fn();
  return performance.now() - s;
}
// warm up
for (const q of QUERIES) await S.searchCandidates(actor, { q, limit: 20 });
const plain: number[] = [];
const filtered: number[] = [];
const consented: number[] = [];
const rediscover: number[] = [];
for (let i = 0; i < RUNS; i++) {
  const q =
    `${QUERIES[i % QUERIES.length]} ${["", "pune", "mumbai", "senior", "remote"][i % 5]}`.trim();
  plain.push(await timed(() => S.searchCandidates(actor, { q, limit: 20 })));
  filtered.push(
    await timed(() =>
      S.searchCandidates(actor, {
        q,
        limit: 20,
        filters: { city: "Pune", notice_max_days: 30, exp_min_months: 24, skills: ["react"] },
      }),
    ),
  );
  consented.push(
    await timed(() =>
      S.searchCandidates(actor, {
        q,
        limit: 20,
        filters: { consent: "future_jobs", source: "manual" },
      }),
    ),
  );
  if (i % 5 === 0)
    rediscover.push(await timed(() => S.rediscoverForJob(actor, job.id, { limit: 30 })));
}
console.log(
  `\nSearch over ${N} candidates (PostgreSQL + pgvector HNSW, mock embeddings, ${RUNS} runs each):`,
);
report("hybrid, no filters", plain);
report("hybrid, city+notice+exp+skill", filtered);
report("hybrid, consent + source", consented);
report("rediscover for a job (cached vec)", rediscover);
await sql.end();
process.exit(0);
