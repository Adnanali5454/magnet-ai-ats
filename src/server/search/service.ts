/**
 * Candidate search and rediscovery (plan 7.6, 9.1): search across everyone you may see, and "find past candidates for this job".
 * Results carry plain reasons (matched skills, similar past roles, earlier applications). Adding to a job goes through addApplication, so
 * duplicates, job rules, audit and webhooks behave exactly as for any other add.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { candidateScope, isInternal } from "../ats/access";
import { addApplication } from "../ats/applications";
import { shape } from "../ats/candidates";
import { audit, E, fire, has, need, type Actor } from "../ats/ctx";
import { loadJob } from "../ats/jobs";
import { maskCard, maskIdentityRows, notBlindedSql } from "../screening/blind";
import { candidateProfiles, candidates, sources } from "../db/schema";
import { embedJob } from "./embed";
import {
  embedQuery,
  filterConditions,
  hasFutureJobsConsent,
  rankCandidates,
  relevance,
  SearchFilters,
  type RawHit,
} from "./query";
import {
  jobEmbeddingText,
  keywordTokens,
  normalizeForEmbedding,
  normalizeSkill,
  tokensOf,
} from "./text";

export const SearchInput = z.object({
  q: z.string().trim().max(500).default(""),
  mode: z.enum(["hybrid", "semantic", "keyword"]).default("hybrid"),
  limit: z.number().int().min(1).max(50).default(20),
  filters: SearchFilters.optional(),
});
export type SearchInput = z.input<typeof SearchInput>;

interface ProfileData {
  experience?: { company?: string; title?: string | null }[];
}
const TITLE_STOP = new Set([
  "senior",
  "junior",
  "lead",
  "the",
  "of",
  "and",
  "sr",
  "jr",
  "associate",
  "manager",
]);
const titleWords = (t: string) => tokensOf(t).filter((w) => w.length > 2 && !TITLE_STOP.has(w));

type CandRow = typeof candidates.$inferSelect;

async function hydrate(
  actor: Actor,
  hits: RawHit[],
  ctx: { queryWords: string[]; jobSkills?: string[]; jobTitle?: string; wantedSkills?: string[] },
) {
  if (!hits.length) return [];
  const ids = hits.map((h) => h.id);
  const internal = isInternal(actor);
  const rows = await actor.db
    .select()
    .from(candidates)
    .where(and(eq(candidates.workspaceId, actor.workspaceId), inArray(candidates.id, ids)));
  const by = new Map(rows.map((r) => [r.id, r]));
  const profiles = await actor.db
    .select({ candidateId: candidateProfiles.candidateId, data: candidateProfiles.data })
    .from(candidateProfiles)
    .where(and(inArray(candidateProfiles.candidateId, ids), eq(candidateProfiles.isCurrent, true)));
  const profileOf = new Map(profiles.map((p) => [p.candidateId, p.data as ProfileData]));
  const extra = internal
    ? await actor.db.execute<{
        candidate_id: string;
        consent: boolean;
        apps: { job_title: string; outcome: string; when: string }[] | null;
        source_key: string | null;
        source_name: string | null;
      }>(sql`
        select c.id candidate_id, ${hasFutureJobsConsent("c")} consent, s.key source_key, s.name source_name,
          (select jsonb_agg(jsonb_build_object('job_title', j.title,
              'outcome', case when ap.status = 'active' then 'now in ' || coalesce(js.name, 'the pipeline') when ap.status = 'rejected' then 'not selected' else ap.status end,
              'when', to_char(ap.applied_at, 'Mon YYYY')) order by ap.applied_at desc)
           from applications ap join jobs j on j.id = ap.job_id left join job_stages js on js.id = ap.stage_id
           where ap.candidate_id = c.id) apps
        from candidates c left join sources s on s.id = c.source_id
        where c.id in (${sql.join(
          ids.map((i) => sql`${i}`),
          sql`, `,
        )})`)
    : [];
  const ex = new Map([...extra].map((r) => [r.candidate_id, r]));
  const out = [];
  for (const h of hits) {
    const row: CandRow | undefined = by.get(h.id);
    if (!row) continue;
    const x = ex.get(h.id);
    const skills = ((row.skills as string[]) ?? []).map((s) => String(s));
    const lower = new Map(skills.map((s) => [normalizeSkill(s), s]));
    const wanted = (ctx.jobSkills ?? ctx.wantedSkills ?? []).map(normalizeSkill);
    const matchedSkills = wanted.length
      ? wanted.filter((w) => lower.has(w)).map((w) => lower.get(w)!)
      : ctx.queryWords.filter((w) => lower.has(w)).map((w) => lower.get(w)!);
    const similarRoles: string[] = [];
    if (ctx.jobTitle) {
      const jw = new Set(titleWords(ctx.jobTitle));
      const titles = [
        ...(row.currentTitle ? [{ title: row.currentTitle, company: row.currentCompany }] : []),
        ...(profileOf.get(row.id)?.experience ?? []).map((e) => ({
          title: e.title ?? "",
          company: e.company,
        })),
      ];
      for (const t of titles)
        if (t.title && titleWords(t.title).some((w) => jw.has(w))) {
          const label = t.company ? `${t.title} at ${t.company}` : t.title;
          if (!similarRoles.includes(label)) similarRoles.push(label);
        }
    }
    const past = x?.apps ?? [];
    const reasons: string[] = [];
    if (matchedSkills.length) reasons.push(`Has ${matchedSkills.slice(0, 5).join(", ")}`);
    if (similarRoles.length) reasons.push(`Worked as ${similarRoles.slice(0, 2).join(" and ")}`);
    if (past.length) {
      const p = past[0];
      reasons.push(`Applied for ${p.job_title} in ${p.when} (${p.outcome})`);
    }
    if (!matchedSkills.length && !similarRoles.length && h.semRank != null && h.semRank <= 20)
      reasons.push("Close to what you asked for in meaning");
    if (!reasons.length && h.kwRank != null) reasons.push("Your words appear in the profile");
    const base = shape(actor, row);
    out.push({
      ...base,
      relevance: relevance(h.score),
      match: {
        semantic_rank: h.semRank,
        keyword_rank: h.kwRank,
        similarity: h.sim == null ? null : Math.round(h.sim * 1000) / 1000,
      },
      reasons,
      matched_skills: matchedSkills,
      similar_roles: similarRoles,
      ...(internal
        ? {
            source: x?.source_key ? { key: x.source_key, name: x.source_name } : null,
            future_jobs_consent: !!x?.consent,
            past_applications: past.slice(0, 5),
          }
        : {}),
    });
  }
  // blind mode: a blinded candidate shows as the alias, with nothing that points to who they are
  return maskIdentityRows(
    actor.db,
    actor,
    out,
    (r) => ({ candidateId: r.id }),
    (r, alias) => ({
      ...maskCard(r, alias),
      reasons: r.reasons.filter((x) => !/^Worked as /.test(x)),
      similar_roles: [],
      current_company: null,
      current_title: null,
    }),
  );
}

function needSearch(actor: Actor) {
  if (
    !has(
      actor,
      "magnet_admin",
      "recruiter",
      "hiring_manager",
      "interviewer",
      "coordinator",
      "viewer",
      "agency",
    )
  )
    throw E.forbidden();
}

export async function searchCandidates(actor: Actor, raw: SearchInput) {
  needSearch(actor);
  const input = SearchInput.parse(raw);
  const f = SearchFilters.parse(input.filters ?? {});
  const text = normalizeForEmbedding(input.q);
  const conditions = filterConditions(actor, f);
  // a words or city search must not confirm who a blinded candidate is
  if (text || f.city) conditions.push(notBlindedSql(actor, "c"));
  let vector: { vector: number[]; model: string } | null = null;
  if (text && input.mode !== "keyword") vector = await embedQuery(actor, text);
  const started = Date.now();
  let hits: RawHit[];
  if (!text) {
    // no words: newest first within the filters
    const rows = await actor.db.execute<{ id: string }>(
      sql`select c.id from candidates c where ${sql.join(conditions, sql` and `)} order by c.id desc limit ${input.limit}`,
    );
    hits = [...rows].map((r) => ({ id: r.id, score: 0, sim: null, semRank: null, kwRank: null }));
  } else
    hits = await rankCandidates(actor, {
      text,
      vector,
      conditions,
      mode: input.mode,
      limit: input.limit,
    });
  const data = await hydrate(actor, hits, {
    queryWords: keywordTokens(input.q),
    wantedSkills: f.skills,
  });
  return {
    data,
    meta: {
      query: input.q,
      mode: input.mode,
      took_ms: Date.now() - started,
      embedding_model: vector?.model ?? null,
    },
  };
}

export const RediscoverInput = z.object({
  limit: z.number().int().min(1).max(50).default(30),
  filters: SearchFilters.omit({ consent: true, exclude_job_id: true, status: true }).optional(),
});

export async function rediscoverForJob(
  actor: Actor,
  jobId: string,
  raw: z.input<typeof RediscoverInput> = {},
) {
  needSearch(actor);
  if (!isInternal(actor)) throw E.forbidden("Rediscovery is for the hiring team");
  const input = RediscoverInput.parse(raw);
  const job = await loadJob(actor, jobId);
  const f = SearchFilters.parse({
    ...(input.filters ?? {}),
    consent: "future_jobs",
    exclude_job_id: job.id,
  });
  const conditions = filterConditions(actor, f, { rediscovery: true });
  if (f.city) conditions.push(notBlindedSql(actor, "c"));
  const started = Date.now();
  const emb = await embedJob(actor.db, actor.workspaceId, job.id);
  const text = jobEmbeddingText(job) || normalizeForEmbedding(job.title);
  const hits = await rankCandidates(actor, {
    text,
    vector: emb ? { vector: emb.vector, model: emb.model } : null,
    conditions,
    mode: "hybrid",
    limit: input.limit,
  });
  const jobSkills = [
    ...((job.skillsMust as string[]) ?? []),
    ...((job.skillsNice as string[]) ?? []),
  ];
  const data = await hydrate(actor, hits, {
    queryWords: keywordTokens(job.title),
    jobSkills,
    jobTitle: job.title,
  });
  await audit(actor, "rediscovery.searched", "job", job.id, undefined, { results: data.length });
  return {
    job: { id: job.id, code: job.code, title: job.title, status: job.status },
    data,
    meta: {
      took_ms: Date.now() - started,
      embedding_model: emb?.model ?? null,
      consent: "future_jobs",
    },
  };
}

async function rediscoverySourceId(actor: Actor): Promise<string> {
  await actor.db
    .insert(sources)
    .values({
      workspaceId: actor.workspaceId,
      key: "rediscovery",
      name: "Rediscovery",
      kind: "other",
    })
    .onConflictDoNothing();
  const [s] = await actor.db
    .select()
    .from(sources)
    .where(and(eq(sources.workspaceId, actor.workspaceId), eq(sources.key, "rediscovery")));
  return s.id;
}

export const AddInput = z.object({
  candidate_ids: z.array(z.string().uuid()).min(1).max(100),
  dry_run: z.boolean().optional(),
});

/** Adds past candidates to a job with source "Rediscovery". Each one is checked again right now (consent, status, duplicates, scope). */
export async function addRediscovered(actor: Actor, jobId: string, raw: z.input<typeof AddInput>) {
  if (!isInternal(actor)) throw E.forbidden();
  need(actor, "pipeline.move");
  const input = AddInput.parse(raw);
  const job = await loadJob(actor, jobId);
  const ids = [...new Set(input.candidate_ids)];
  const scope = candidateScope(actor, "c");
  const ok = await actor.db.execute<{ id: string; full_name: string }>(sql`
    select c.id, c.full_name from candidates c
    where c.workspace_id = ${actor.workspaceId} and c.id in (${sql.join(
      ids.map((i) => sql`${i}`),
      sql`, `,
    )})
      and c.status = 'active' and ${hasFutureJobsConsent("c")}
      and not exists (select 1 from duplicate_reviews d where d.status = 'open' and (d.candidate_id = c.id or d.match_id = c.id))
      ${scope ? sql`and ${scope}` : sql``}`);
  const allowed = new Map([...ok].map((r) => [r.id, r.full_name]));
  const results: {
    candidate_id: string;
    name?: string;
    ok: boolean;
    reason?: string;
    application_id?: string;
  }[] = [];
  const sourceId = input.dry_run ? null : await rediscoverySourceId(actor);
  for (const id of ids) {
    if (!allowed.has(id)) {
      results.push({
        candidate_id: id,
        ok: false,
        reason:
          "Not available: no consent for future jobs, not active, a duplicate is waiting for review, or not in your scope",
      });
      continue;
    }
    const [dupe] = await actor.db.execute<{ id: string; status: string }>(
      sql`select id, status from applications where candidate_id = ${id} and job_id = ${job.id}`,
    );
    if (dupe) {
      results.push({
        candidate_id: id,
        name: allowed.get(id),
        ok: false,
        reason:
          dupe.status === "active" ? "Already in this job" : `Already applied (${dupe.status})`,
      });
      continue;
    }
    if (input.dry_run) {
      results.push({ candidate_id: id, name: allowed.get(id), ok: true });
      continue;
    }
    try {
      const a = await addApplication(actor, {
        candidateId: id,
        jobId: job.id,
        sourceId,
        sourceKey: "rediscovery",
      });
      results.push({ candidate_id: id, name: allowed.get(id), ok: true, application_id: a.id });
    } catch (e) {
      results.push({
        candidate_id: id,
        name: allowed.get(id),
        ok: false,
        reason: (e as Error).message,
      });
    }
  }
  const added = results.filter((r) => r.ok);
  if (!input.dry_run && added.length) {
    await audit(actor, "rediscovery.added", "job", job.id, undefined, {
      count: added.length,
      candidate_ids: added.map((r) => r.candidate_id),
    });
    await fire(actor, "rediscovery.added", {
      job_id: job.id,
      count: added.length,
      candidate_ids: added.map((r) => r.candidate_id),
    });
  }
  return {
    dry_run: !!input.dry_run,
    job: { id: job.id, title: job.title },
    added: added.length,
    skipped: results.length - added.length,
    results: await maskIdentityRows(
      actor.db,
      actor,
      results,
      (r) => ({ candidateId: r.candidate_id }),
      (r, alias) => ({ ...r, name: r.name ? alias : r.name }),
    ),
  };
}
