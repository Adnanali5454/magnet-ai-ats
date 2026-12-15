/**
 * Reading transcripts: the viewer, insights, the AI draft scorecard, search, speaker fixes and deletion.
 * Every read is audited. Blind mode goes through the central helpers (screening/blind.ts): a blinded candidate shows as an alias and the real
 * name is cut out of every text we return. Interviewers see only interviews they sit on (interviews/access.ts); Coordinator, Viewer and Agency see none.
 */
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { audit, E, has, need, type Actor } from "../ats/ctx";
import {
  aiInterviewInsights,
  applications,
  candidates,
  injectionFlags,
  interviews,
  jobs,
  scorecardDrafts,
  transcriptChunks,
  transcriptSegments,
  transcripts,
} from "../db/schema";
import { loadInterview, interviewScope } from "../interviews/access";
import { embedQuery, RRF_K, relevance, vectorLiteral } from "../search/query";
import { tsQueryOf } from "../search/text";
import { maskIdentityRows, maskNameInText } from "../screening/blind";
import { emit } from "../webhooks/outbound";
import { recordingGate } from "./consent";
import { loadSegments, segText } from "./ingest";
import { refreshTalkTime } from "./insights";
import { SOURCE_LABELS, type TranscriptSourceId } from "./types";
import type { Role } from "./speakers";

async function identity(actor: Actor, iv: typeof interviews.$inferSelect) {
  const [c] = await actor.db
    .select({ name: candidates.fullName })
    .from(candidates)
    .where(eq(candidates.id, iv.candidateId));
  const name = c?.name ?? "";
  const [masked] = await maskIdentityRows(
    actor.db,
    actor,
    [{ name, blinded: false }],
    () => ({ candidateId: iv.candidateId, applicationId: iv.applicationId }),
    (r, alias) => ({ ...r, name: alias, blinded: true }),
  );
  return { real: name, shown: masked.name, blinded: masked.blinded };
}
/** Cuts the real name out of any JSON-able value when the candidate is blinded for this person. */
function mask<T>(v: T, id: { real: string; shown: string; blinded: boolean }): T {
  if (!id.blinded || !id.real) return v;
  const parts = [id.real, ...id.real.split(/\s+/).filter((p) => p.length > 2)];
  let s = JSON.stringify(v);
  for (const p of parts) s = maskNameInText(s, p, id.shown);
  return JSON.parse(s) as T;
}

export async function getTranscriptView(actor: Actor, interviewId: string) {
  need(actor, "transcripts.view");
  const iv = await loadInterview(actor, interviewId);
  const id = await identity(actor, iv);
  const gate = await recordingGate(actor.db, iv);
  const all = await actor.db
    .select()
    .from(transcripts)
    .where(eq(transcripts.interviewId, iv.id))
    .orderBy(desc(transcripts.createdAt));
  const ready = all.find((t) => t.status === "ready") ?? null;
  const waiting = all.find((t) => t.status === "pending" || t.status === "failed") ?? null;
  const segments = ready ? await loadSegments(actor.db, ready.id) : [];
  const moments = ready
    ? (((
        await actor.db
          .select()
          .from(aiInterviewInsights)
          .where(
            and(
              eq(aiInterviewInsights.interviewId, iv.id),
              eq(aiInterviewInsights.kind, "key_moments"),
            ),
          )
      )[0]?.content as { seg: number; kind: string; label: string }[] | undefined) ?? [])
    : [];
  const flagRows = has(actor, "magnet_admin", "recruiter", "hiring_manager")
    ? await actor.db
        .select()
        .from(injectionFlags)
        .where(and(eq(injectionFlags.interviewId, iv.id), eq(injectionFlags.channel, "transcript")))
        .orderBy(desc(injectionFlags.createdAt))
        .limit(20)
    : [];
  await audit(actor, "transcript.read", "interview", iv.id, undefined, {
    transcript_id: ready?.id ?? null,
  });
  const out = {
    interview_id: iv.id,
    candidate: { name: id.shown, blinded: id.blinded },
    consent: {
      recording_enabled: iv.recordingEnabled,
      room_answer: iv.roomConsent,
      allowed: gate.allowed,
      reason: gate.reason,
    },
    status: ready ? "ready" : waiting ? waiting.status : "none",
    waiting:
      waiting && !ready
        ? {
            status: waiting.status,
            source: waiting.source,
            message: waiting.error,
            attempts: waiting.attempts,
            next_attempt_at: waiting.nextAttemptAt?.toISOString() ?? null,
          }
        : null,
    transcript: ready
      ? {
          id: ready.id,
          source: ready.source,
          source_label: SOURCE_LABELS[ready.source as TranscriptSourceId] ?? ready.source,
          language: ready.language,
          duration_sec: ready.durationSec,
          stt_provider: ready.sttProvider,
          retention_until: ready.retentionUntil?.toISOString() ?? null,
          speaker_map: ready.speakerMap as Record<string, Role>,
          injection_flag_count: ready.injectionFlagCount,
        }
      : null,
    segments: segments.map((s) => ({
      ...s,
      speaker: s.speaker && id.blinded && s.speakerRole === "candidate" ? id.shown : s.speaker,
    })),
    highlights: moments,
    manipulation_flags: flagRows.map((f) => ({
      id: f.id,
      severity: f.severity,
      excerpt: f.excerpt,
      status: f.status,
    })),
  };
  return mask(out, id);
}

export async function getInsights(actor: Actor, interviewId: string) {
  need(actor, "transcripts.view");
  const iv = await loadInterview(actor, interviewId);
  const id = await identity(actor, iv);
  const rows = await actor.db
    .select()
    .from(aiInterviewInsights)
    .where(eq(aiInterviewInsights.interviewId, iv.id));
  const [draft] = await actor.db
    .select()
    .from(scorecardDrafts)
    .where(eq(scorecardDrafts.interviewId, iv.id))
    .orderBy(desc(scorecardDrafts.createdAt))
    .limit(1);
  const kinds = Object.fromEntries(rows.map((r) => [r.kind, r.content]));
  const first = rows[0];
  await audit(actor, "insights.read", "interview", iv.id);
  return mask(
    {
      interview_id: iv.id,
      ready: rows.length > 0,
      model: first?.model ?? null,
      prompt_version: first?.modelVersion ?? null,
      generated_at: rows
        .reduce((m, r) => (r.updatedAt > m ? r.updatedAt : m), new Date(0))
        .toISOString(),
      mock: first?.mock ?? false,
      note: "AI notes for the panel to check. They are not a score and not a decision.",
      insights: kinds,
      draft: draft
        ? {
            id: draft.id,
            status: draft.status,
            ratings: draft.ratings as {
              key: string;
              label?: string;
              score: number;
              confidence?: number;
              evidence: { quote: string; start_ms: number }[];
            }[],
            summary: draft.summary,
            model: draft.model,
            prompt_version: draft.modelVersion,
            generated_at: draft.updatedAt.toISOString(),
            mock: draft.mock,
            label: "AI DRAFT. Not a score. You review it and write your own scorecard.",
          }
        : null,
    },
    id,
  );
}

export async function setDraftStatus(
  actor: Actor,
  draftId: string,
  status: "used" | "dismissed",
  dryRun = false,
) {
  need(actor, "scorecards.submit");
  const [d] = await actor.db
    .select()
    .from(scorecardDrafts)
    .where(
      and(eq(scorecardDrafts.id, draftId), eq(scorecardDrafts.workspaceId, actor.workspaceId)),
    );
  if (!d) throw E.notFound("No such draft");
  await loadInterview(actor, d.interviewId);
  if (dryRun) return { dry_run: true, would: `mark the AI draft as ${status}` };
  await actor.db
    .update(scorecardDrafts)
    .set({ status, reviewedBy: actor.userId, reviewedAt: new Date() })
    .where(eq(scorecardDrafts.id, d.id));
  await audit(actor, `scorecard_draft.${status}`, "interview", d.interviewId, undefined, {
    draft_id: d.id,
  });
  return { ok: true, dry_run: false, status };
}

export const SpeakerMapInput = z.object({
  map: z
    .record(z.string().max(120), z.enum(["interviewer", "candidate", "other"]))
    .refine((m) => Object.keys(m).length <= 30),
  dry_run: z.boolean().default(false),
});
/** A person fixes who is who. Segment roles and talk time follow. */
export async function setSpeakerMap(
  actor: Actor,
  transcriptId: string,
  raw: z.input<typeof SpeakerMapInput>,
) {
  need(actor, "transcripts.manage");
  const input = SpeakerMapInput.parse(raw);
  const [t] = await actor.db
    .select()
    .from(transcripts)
    .where(and(eq(transcripts.id, transcriptId), eq(transcripts.workspaceId, actor.workspaceId)));
  if (!t) throw E.notFound("No such transcript");
  await loadInterview(actor, t.interviewId);
  if (input.dry_run)
    return {
      dry_run: true,
      would: "change who is the interviewer and the candidate, and recompute talk time",
    };
  const map = { ...(t.speakerMap as Record<string, Role>), ...input.map };
  await actor.db.update(transcripts).set({ speakerMap: map }).where(eq(transcripts.id, t.id));
  for (const [label, role] of Object.entries(input.map))
    await actor.db
      .update(transcriptSegments)
      .set({ speakerRole: role })
      .where(and(eq(transcriptSegments.transcriptId, t.id), eq(transcriptSegments.speaker, label)));
  const tt = await refreshTalkTime(actor.db, actor.workspaceId, t.interviewId, t.id);
  await audit(actor, "transcript.speakers_changed", "interview", t.interviewId, undefined, {
    map: input.map,
  });
  return { ok: true, dry_run: false, talk_time: tt };
}

export async function deleteTranscript(actor: Actor, transcriptId: string, dryRun = false) {
  need(actor, "transcripts.manage");
  const [t] = await actor.db
    .select()
    .from(transcripts)
    .where(and(eq(transcripts.id, transcriptId), eq(transcripts.workspaceId, actor.workspaceId)));
  if (!t) throw E.notFound("No such transcript");
  const iv = await loadInterview(actor, t.interviewId);
  if (dryRun)
    return {
      dry_run: true,
      would:
        "delete the transcript, its search index, the AI insights and the AI draft (the human scorecards stay)",
    };
  const { purgeTranscriptData } = await import("./consent");
  await purgeTranscriptData(actor.db, iv.id);
  await audit(actor, "transcript.deleted", "interview", iv.id, undefined, { transcript_id: t.id });
  await emit(actor.db, actor.workspaceId, "transcript.deleted", {
    interview_id: iv.id,
    transcript_id: t.id,
    application_id: iv.applicationId,
    candidate_id: iv.candidateId,
  });
  return { ok: true, dry_run: false };
}

/* ------------------------------------------------------------------- search */

export const SearchInput = z.object({
  q: z.string().trim().min(2).max(300),
  mode: z.enum(["hybrid", "semantic", "keyword"]).default("hybrid"),
  job_id: z.string().uuid().optional(),
  limit: z.number().int().min(1).max(30).default(10),
});

/** "Candidates who talked about Figma prototyping": keyword (Postgres full text) plus meaning (embeddings), fused with reciprocal rank. */
export async function searchTranscripts(actor: Actor, raw: z.input<typeof SearchInput>) {
  need(actor, "transcripts.view");
  const input = SearchInput.parse(raw);
  const scope = interviewScope(actor, "iv");
  const conds = [sql`tc.workspace_id = ${actor.workspaceId}`, sql`t.status = 'ready'`];
  if (scope) conds.push(scope);
  if (input.job_id) conds.push(sql`iv.job_id = ${input.job_id}`);
  const where = sql.join(conds, sql` and `);
  const tsq = input.mode === "semantic" ? null : tsQueryOf(input.q);
  let vec: { vector: number[]; model: string } | null = null;
  if (input.mode !== "keyword") {
    try {
      vec = await embedQuery(actor, input.q);
    } catch {
      vec = null;
    }
  }
  const lit = vec ? vectorLiteral(vec.vector) : null;
  const rows = await actor.db.transaction(async (tx) => {
    await tx.execute(
      sql`select set_config('hnsw.iterative_scan', 'relaxed_order', true), set_config('hnsw.ef_search', '200', true)`,
    );
    return tx.execute<{ id: string; score: number; sim: number | null }>(sql`
      with sem0 as (
        select tc.id, tc.embedding <=> ${lit}::vector as dist
        from transcript_chunks tc join transcripts t on t.id = tc.transcript_id join interviews iv on iv.id = tc.interview_id
        where ${vec ? sql`tc.embedding is not null and tc.embedding_model = ${vec.model} and ${where}` : sql`false`}
        order by tc.embedding <=> ${lit}::vector limit 50
      ), sem as (select id, row_number() over (order by dist, id) rn, 1 - dist sim from sem0),
      kw0 as (
        select tc.id, ts_rank_cd(to_tsvector('simple', tc.terms), to_tsquery('simple', ${tsq})) rk
        from transcript_chunks tc join transcripts t on t.id = tc.transcript_id join interviews iv on iv.id = tc.interview_id
        where ${tsq ? sql`to_tsvector('simple', tc.terms) @@ to_tsquery('simple', ${tsq}) and ${where}` : sql`false`}
        order by rk desc, tc.id limit 50
      ), kw as (select id, row_number() over (order by rk desc, id) rn from kw0)
      select coalesce(sem.id, kw.id) id,
        coalesce(1.0 / (${RRF_K} + sem.rn), 0) + coalesce(1.0 / (${RRF_K} + kw.rn), 0) score, sem.sim
      from sem full outer join kw on kw.id = sem.id
      order by score desc, id limit ${input.limit * 3}`);
  });
  const hits = [...rows];
  if (!hits.length) {
    await audit(actor, "transcript.search", "workspace", actor.workspaceId, undefined, {
      q_len: input.q.length,
      results: 0,
    });
    return { query: input.q, mode: input.mode, results: [] };
  }
  const chunks = await actor.db
    .select()
    .from(transcriptChunks)
    .where(
      inArray(
        transcriptChunks.id,
        hits.map((h) => h.id),
      ),
    );
  const ivs = await actor.db
    .select()
    .from(interviews)
    .where(inArray(interviews.id, [...new Set(chunks.map((c) => c.interviewId))]));
  const apps = await actor.db
    .select({ id: applications.id, name: candidates.fullName, jobTitle: jobs.title })
    .from(applications)
    .innerJoin(candidates, eq(candidates.id, applications.candidateId))
    .innerJoin(jobs, eq(jobs.id, applications.jobId))
    .where(
      inArray(
        applications.id,
        ivs.map((i) => i.applicationId),
      ),
    );
  // one result per interview: the best chunk
  const seen = new Set<string>();
  const picked: { hit: (typeof hits)[number]; chunk: (typeof chunks)[number] }[] = [];
  for (const h of hits) {
    const c = chunks.find((x) => x.id === h.id);
    if (!c || seen.has(c.interviewId)) continue;
    seen.add(c.interviewId);
    picked.push({ hit: h, chunk: c });
    if (picked.length >= input.limit) break;
  }
  const masked = await maskIdentityRows(
    actor.db,
    actor,
    picked.map((p) => {
      const iv = ivs.find((i) => i.id === p.chunk.interviewId)!;
      const a = apps.find((x) => x.id === iv.applicationId);
      return { p, iv, name: a?.name ?? "", jobTitle: a?.jobTitle ?? "", blinded: false };
    }),
    (r) => ({ candidateId: r.iv.candidateId, applicationId: r.iv.applicationId }),
    (r, alias) => ({ ...r, name: alias, blinded: true }),
  );
  const out = [];
  for (const r of masked) {
    const segs = await actor.db
      .select()
      .from(transcriptSegments)
      .where(
        and(
          eq(transcriptSegments.transcriptId, r.p.chunk.transcriptId),
          sql`${transcriptSegments.idx} between ${r.p.chunk.segmentFrom} and ${r.p.chunk.segmentTo}`,
        ),
      )
      .orderBy(asc(transcriptSegments.idx));
    const real = (apps.find((x) => x.id === r.iv.applicationId)?.name ?? "").trim();
    const id = { real, shown: r.name, blinded: r.blinded };
    out.push(
      mask(
        {
          interview_id: r.iv.id,
          application_id: r.iv.applicationId,
          candidate: { name: r.name, blinded: r.blinded },
          job_title: r.jobTitle,
          round: r.iv.round,
          starts_at: r.iv.startsAt?.toISOString() ?? null,
          start_ms: r.p.chunk.startMs,
          relevance: relevance(r.p.hit.score),
          snippet: segs.map((s) => ({
            speaker_role: s.speakerRole,
            start_ms: s.startMs,
            text: segText(s.transcriptId, s.idx, s.text),
          })),
        },
        id,
      ),
    );
  }
  await audit(actor, "transcript.search", "workspace", actor.workspaceId, undefined, {
    q_len: input.q.length,
    results: out.length,
  });
  return { query: input.q, mode: input.mode, results: out };
}

/** What each source needs and whether it is switched on (for the viewer and the Control Center page). */
export async function sourceStatus(actor: Actor) {
  need(actor, "transcripts.view");
  const { connectorOn, CONNECTOR_OF } = await import("./sources");
  const { sttProvider } = await import("./stt");
  const stt = await sttProvider(actor.db, actor.workspaceId);
  const rows = [];
  for (const id of ["meet", "teams", "lms"] as const)
    rows.push({
      source: id,
      label: SOURCE_LABELS[id],
      connector: CONNECTOR_OF[id],
      on: await connectorOn(actor.db, actor.workspaceId, CONNECTOR_OF[id]),
    });
  return {
    sources: rows,
    upload: {
      label: SOURCE_LABELS.upload,
      provider: stt.id,
      provider_label: stt.label,
      mock: stt.mock,
    },
  };
}
