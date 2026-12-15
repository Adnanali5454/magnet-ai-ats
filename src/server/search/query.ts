/**
 * Hybrid candidate search: semantic (pgvector cosine, HNSW) and keyword (Postgres full text) lists fused with reciprocal rank fusion.
 * Every query runs with the Phase 1A data scope (ats/access.ts candidateScope) inside the SQL, in both lists, so a person can never be ranked,
 * counted or hinted at outside what their role may see. Filters that reveal internal facts (source, pool, stage, consent) are for internal roles.
 */
import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { stageMatch } from "../analytics/pipeline";
import { candidateScope, applicationScope, isInternal } from "../ats/access";
import { E, has, type Actor } from "../ats/ctx";
import { embedTexts } from "../ai/gateway";
import { getAiConfig, resolveProvider } from "../ai/config";
import { currentEmbedModel } from "./embed";
import { keywordTokens, normalizeForEmbedding, normalizeSkill, tsQueryOf } from "./text";

export const RRF_K = 60;
const LIST_SIZE = 100;
/** "Future jobs" consent is the talent_pool purpose (careers site tick box, plan 11). */
export const FUTURE_JOBS_PURPOSE = "talent_pool";

export const SearchFilters = z.object({
  city: z.string().trim().max(80).optional(),
  notice_max_days: z.number().int().min(0).max(365).optional(),
  exp_min_months: z.number().int().min(0).max(1200).optional(),
  exp_max_months: z.number().int().min(0).max(1200).optional(),
  skills: z.array(z.string().trim().min(1).max(60)).max(10).optional(),
  source: z.string().trim().max(60).optional(),
  stage: z.string().trim().max(80).optional(),
  pool_id: z.string().uuid().optional(),
  /** "future_jobs": only people who agreed to be considered for future jobs. */
  consent: z.enum(["any", "future_jobs"]).default("any"),
  /** leave out people who already have an application for this job */
  exclude_job_id: z.string().uuid().optional(),
  status: z.enum(["active", "archived", "do_not_contact"]).optional(),
});
export type SearchFilters = z.input<typeof SearchFilters>;

export const hasFutureJobsConsent = (alias = "c"): SQL => {
  const c = sql.raw(alias);
  return sql`coalesce((select k.given and k.withdrawn_at is null from consents k
    where k.candidate_id = ${c}.id and k.purpose = ${FUTURE_JOBS_PURPOSE} order by k.created_at desc, k.id desc limit 1), false)`;
};

export function filterConditions(
  actor: Actor,
  f: z.output<typeof SearchFilters>,
  opts: { rediscovery?: boolean } = {},
): SQL[] {
  const internal = isInternal(actor);
  if ((f.source || f.stage || f.pool_id || f.consent !== "any") && !internal)
    throw E.forbidden("You cannot filter by that");
  const w: SQL[] = [
    sql`c.workspace_id = ${actor.workspaceId}`,
    sql`c.status not in ('anonymised', 'merged')`,
  ];
  const scope = candidateScope(actor, "c");
  if (scope) w.push(scope);
  w.push(sql`c.status = ${opts.rediscovery ? "active" : (f.status ?? "active")}`);
  if (f.city) w.push(sql`lower(c.city) = ${f.city.toLowerCase()}`);
  if (f.notice_max_days != null) w.push(sql`c.notice_period_days <= ${f.notice_max_days}`);
  if (f.exp_min_months != null) w.push(sql`c.total_experience_months >= ${f.exp_min_months}`);
  if (f.exp_max_months != null) w.push(sql`c.total_experience_months <= ${f.exp_max_months}`);
  for (const s of f.skills ?? [])
    w.push(
      sql`exists (select 1 from jsonb_array_elements_text(c.skills) s where lower(s) in (${normalizeSkill(s)}, ${s.toLowerCase()}))`,
    );
  if (f.source)
    w.push(
      sql`c.source_id in (select id from sources where workspace_id = ${actor.workspaceId} and key = ${f.source})`,
    );
  if (f.stage) {
    const aps = applicationScope(actor, "ap");
    w.push(
      sql`exists (select 1 from applications ap join job_stages js on js.id = ap.stage_id
        where ap.candidate_id = c.id and ap.status = 'active' and ${stageMatch("js.name", f.stage)}${aps ? sql` and ${aps}` : sql``})`,
    );
  }
  if (f.pool_id)
    w.push(
      sql`exists (select 1 from pool_members pm where pm.candidate_id = c.id and pm.pool_id = ${f.pool_id})`,
    );
  if (f.consent === "future_jobs" || opts.rediscovery) w.push(hasFutureJobsConsent("c"));
  if (f.exclude_job_id)
    w.push(
      sql`not exists (select 1 from applications xa where xa.candidate_id = c.id and xa.job_id = ${f.exclude_job_id})`,
    );
  if (opts.rediscovery)
    w.push(
      sql`not exists (select 1 from duplicate_reviews d where d.status = 'open' and (d.candidate_id = c.id or d.match_id = c.id))`,
    );
  return w;
}

// ---- query embedding cache -------------------------------------------------------------------------------------------------------

const cache = new Map<string, { at: number; vector: number[]; model: string }>();
const CACHE_MS = 10 * 60_000;
export function clearQueryCache() {
  cache.clear();
}

export async function embedQuery(
  actor: Actor,
  text: string,
): Promise<{ vector: number[]; model: string }> {
  const config = await getAiConfig(actor.db, actor.workspaceId);
  const st = resolveProvider(config);
  const modelKey = st.mock ? "mock" : config.models.embed;
  const key = `${actor.workspaceId}|${modelKey}|${text}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit;
  const res = await embedTexts(
    { db: actor.db, workspaceId: actor.workspaceId, userId: actor.userId ?? undefined },
    [text],
  );
  const v = { at: Date.now(), vector: res.vectors[0], model: res.model };
  if (cache.size > 500) cache.delete(cache.keys().next().value as string);
  cache.set(key, v);
  return v;
}

export const vectorLiteral = (v: number[]) => `[${v.map((x) => Number(x.toFixed(6))).join(",")}]`;

// ---- the search ------------------------------------------------------------------------------------------------------------------

export interface RawHit {
  id: string;
  score: number;
  sim: number | null;
  semRank: number | null;
  kwRank: number | null;
}
export type SearchMode = "hybrid" | "semantic" | "keyword";

/** Ranked candidate ids with the fusion details. `vector` null means keyword only. */
export async function rankCandidates(
  actor: Actor,
  args: {
    text: string;
    vector: { vector: number[]; model: string } | null;
    conditions: SQL[];
    mode: SearchMode;
    limit: number;
  },
): Promise<RawHit[]> {
  const where = sql.join(args.conditions, sql` and `);
  const tsq = args.mode === "semantic" ? null : tsQueryOf(args.text);
  const useSem = args.mode !== "keyword" && args.vector;
  const vec = useSem ? vectorLiteral(args.vector!.vector) : null;
  const rows = await actor.db.transaction(async (tx) => {
    // filtered HNSW scans keep going until enough rows pass the filters (pgvector 0.8 iterative scan)
    await tx.execute(
      sql`select set_config('hnsw.iterative_scan', 'relaxed_order', true), set_config('hnsw.ef_search', '200', true)`,
    );
    return tx.execute<{
      id: string;
      score: number;
      sim: number | null;
      sem_rank: number | null;
      kw_rank: number | null;
    }>(sql`
      with sem0 as (
        select c.id, e.embedding <=> ${vec}::vector as dist
        from candidate_embeddings e join candidates c on c.id = e.candidate_id
        where ${useSem ? sql`e.workspace_id = ${actor.workspaceId} and e.model = ${args.vector!.model} and ${where}` : sql`false`}
        order by e.embedding <=> ${vec}::vector limit ${LIST_SIZE}
      ), sem as (
        select id, row_number() over (order by dist, id) rn, 1 - dist sim from sem0
      ), kw0 as (
        select c.id, ts_rank_cd(to_tsvector('simple', c.search_text), to_tsquery('simple', ${tsq})) rk
        from candidates c
        where ${tsq ? sql`to_tsvector('simple', c.search_text) @@ to_tsquery('simple', ${tsq}) and ${where}` : sql`false`}
        order by rk desc, c.id limit ${LIST_SIZE}
      ), kw as (
        select id, row_number() over (order by rk desc, id) rn from kw0
      )
      select coalesce(sem.id, kw.id) id,
        coalesce(1.0 / (${RRF_K} + sem.rn), 0) + coalesce(1.0 / (${RRF_K} + kw.rn), 0) score,
        sem.sim, sem.rn::int sem_rank, kw.rn::int kw_rank
      from sem full outer join kw on kw.id = sem.id
      order by score desc, id limit ${args.limit}`);
  });
  return [...rows].map((r) => ({
    id: r.id,
    score: Number(r.score),
    sim: r.sim == null ? null : Number(r.sim),
    semRank: r.sem_rank,
    kwRank: r.kw_rank,
  }));
}

/** Best possible fused score (first in both lists): used to turn a score into a 0 to 100 relevance for display. */
export const MAX_RRF = 2 / (RRF_K + 1);
export const relevance = (score: number) => Math.min(100, Math.round((score / MAX_RRF) * 100));

export { keywordTokens, normalizeForEmbedding };
export const canSearch = (a: Actor) =>
  has(
    a,
    "magnet_admin",
    "recruiter",
    "hiring_manager",
    "interviewer",
    "coordinator",
    "viewer",
    "agency",
  );
export { currentEmbedModel };
