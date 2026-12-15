/**
 * Embeddings for rediscovery: one vector per candidate (profile text without name or contact details) and per job.
 * Created by queue jobs (search.embed_candidate on every profile change, search.embed_backfill sweep) through the AI gateway task `embed`.
 * Mock AI gives hash vectors so everything works offline; a real provider gives real embeddings (a model change re-embeds, because the model is
 * part of the content hash and search only compares vectors of the same model).
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import {
  candidateEmbeddings,
  candidateProfiles,
  candidates,
  jobEmbeddings,
  jobs,
} from "../db/schema";
import { embedTexts } from "../ai/gateway";
import { getAiConfig, resolveProvider } from "../ai/config";
import { candidateEmbeddingText, hashText, jobEmbeddingText, normalizeForEmbedding } from "./text";

const BATCH = 64;

export async function currentEmbedModel(db: Db, workspaceId: string) {
  const config = await getAiConfig(db, workspaceId);
  const st = resolveProvider(config);
  return { model: st.mock ? "mock" : config.models.embed, mock: st.mock };
}

/** Embeds the given candidates; unchanged ones (same text, same model) cost nothing. Returns how many were embedded or skipped. */
export async function embedCandidates(
  db: Db,
  workspaceId: string,
  ids: string[],
): Promise<{ embedded: number; unchanged: number; missing: number; model: string }> {
  const { model } = await currentEmbedModel(db, workspaceId);
  let embedded = 0;
  let unchanged = 0;
  let missing = 0;
  for (let i = 0; i < ids.length; i += BATCH) {
    const chunk = ids.slice(i, i + BATCH);
    const rows = await db
      .select()
      .from(candidates)
      .where(and(eq(candidates.workspaceId, workspaceId), inArray(candidates.id, chunk)));
    missing += chunk.length - rows.length;
    const profiles = rows.length
      ? await db
          .select({ candidateId: candidateProfiles.candidateId, data: candidateProfiles.data })
          .from(candidateProfiles)
          .where(
            and(
              inArray(
                candidateProfiles.candidateId,
                rows.map((r) => r.id),
              ),
              eq(candidateProfiles.isCurrent, true),
            ),
          )
      : [];
    const profileOf = new Map(profiles.map((p) => [p.candidateId, p.data]));
    const existing = rows.length
      ? await db
          .select({
            candidateId: candidateEmbeddings.candidateId,
            contentHash: candidateEmbeddings.contentHash,
          })
          .from(candidateEmbeddings)
          .where(
            inArray(
              candidateEmbeddings.candidateId,
              rows.map((r) => r.id),
            ),
          )
      : [];
    const hashOf = new Map(existing.map((e) => [e.candidateId, e.contentHash]));
    const todo: { id: string; text: string; hash: string }[] = [];
    for (const r of rows) {
      const text = candidateEmbeddingText(r, profileOf.get(r.id));
      const hash = hashText(model, text);
      if (hashOf.get(r.id) === hash) {
        unchanged++;
        // touch updated_at so the sweep stops considering it stale
        await db
          .update(candidateEmbeddings)
          .set({ updatedAt: new Date() })
          .where(eq(candidateEmbeddings.candidateId, r.id));
      } else todo.push({ id: r.id, text: text || "candidate", hash });
    }
    if (!todo.length) continue;
    const res = await embedTexts(
      { db, workspaceId },
      todo.map((t) => t.text),
    );
    for (let k = 0; k < todo.length; k++) {
      await db
        .insert(candidateEmbeddings)
        .values({
          workspaceId,
          candidateId: todo[k].id,
          model: res.model,
          contentHash: hashText(res.model, todo[k].text),
          embedding: res.vectors[k],
        })
        .onConflictDoUpdate({
          target: candidateEmbeddings.candidateId,
          set: {
            model: res.model,
            contentHash: hashText(res.model, todo[k].text),
            embedding: res.vectors[k],
            updatedAt: new Date(),
          },
        });
      embedded++;
    }
  }
  return { embedded, unchanged, missing, model };
}

/** Candidates with no embedding, or changed since it was made (candidate row or a newer profile version). */
export async function staleCandidateIds(
  db: Db,
  workspaceId: string,
  limit = 500,
): Promise<string[]> {
  const rows = await db.execute<{ id: string }>(sql`
    select c.id from candidates c
    left join candidate_embeddings e on e.candidate_id = c.id
    where c.workspace_id = ${workspaceId} and c.status not in ('anonymised', 'merged')
      and (e.id is null or c.updated_at > e.updated_at
        or exists (select 1 from candidate_profiles p where p.candidate_id = c.id and p.is_current and p.updated_at > e.updated_at))
    order by c.updated_at desc limit ${limit}`);
  return [...rows].map((r) => r.id);
}

export async function embeddingCoverage(db: Db, workspaceId: string) {
  const [r] = await db.execute<{ total: number; embedded: number }>(sql`
    select count(*)::int total, count(e.id)::int embedded
    from candidates c left join candidate_embeddings e on e.candidate_id = c.id
    where c.workspace_id = ${workspaceId} and c.status not in ('anonymised', 'merged')`);
  const { model, mock } = await currentEmbedModel(db, workspaceId);
  const [m] = await db.execute<{ n: number }>(
    sql`select count(*)::int n from candidate_embeddings where workspace_id = ${workspaceId} and model <> ${model}`,
  );
  return {
    candidates: r?.total ?? 0,
    embedded: r?.embedded ?? 0,
    other_model: m?.n ?? 0,
    model,
    mock,
  };
}

/** Embeds all stale candidates, up to `max` per call. Returns what is left so the caller can queue another pass. */
export async function backfill(db: Db, workspaceId: string, max = 1000) {
  const ids = await staleCandidateIds(db, workspaceId, max);
  const r = ids.length ? await embedCandidates(db, workspaceId, ids) : null;
  const left = Math.max(0, (await staleCandidateIds(db, workspaceId, 1)).length);
  return {
    processed: ids.length,
    ...(r ?? { embedded: 0, unchanged: 0, missing: 0 }),
    more: left > 0,
  };
}

/** The embedding of a job's text, cached in job_embeddings by content hash. */
export async function embedJob(db: Db, workspaceId: string, jobId: string) {
  const [j] = await db
    .select()
    .from(jobs)
    .where(and(eq(jobs.id, jobId), eq(jobs.workspaceId, workspaceId)));
  if (!j) return null;
  const { model } = await currentEmbedModel(db, workspaceId);
  const text = jobEmbeddingText(j) || normalizeForEmbedding(j.title);
  const hash = hashText(model, text);
  const [ex] = await db.select().from(jobEmbeddings).where(eq(jobEmbeddings.jobId, jobId));
  if (ex && ex.contentHash === hash) return { vector: ex.embedding, model: ex.model };
  const res = await embedTexts({ db, workspaceId }, [text]);
  await db
    .insert(jobEmbeddings)
    .values({
      workspaceId,
      jobId,
      model: res.model,
      contentHash: hashText(res.model, text),
      embedding: res.vectors[0],
    })
    .onConflictDoUpdate({
      target: jobEmbeddings.jobId,
      set: {
        model: res.model,
        contentHash: hashText(res.model, text),
        embedding: res.vectors[0],
        updatedAt: new Date(),
      },
    });
  return { vector: res.vectors[0], model: res.model };
}

/** Tell the queue a candidate changed. Best effort and never blocks the caller; the sweep job catches anything missed. */
export async function notifyCandidateChanged(db: Db, workspaceId: string, candidateId: string) {
  if (process.env.NODE_ENV === "test" || (process.env.MAGNET_SEARCH_EMBED ?? "") === "off") return;
  try {
    if ((process.env.MAGNET_INTAKE_INLINE ?? "off").toLowerCase() === "on") {
      // single-process demos: no worker is running, so embed here without making the caller wait
      void embedCandidates(db, workspaceId, [candidateId]).catch(() => undefined);
      return;
    }
    const { getJobQueue } = await import("../queue/service");
    await getJobQueue().enqueue("search.embed_candidate", { candidateId });
  } catch {
    /* the sweep will pick it up */
  }
}
