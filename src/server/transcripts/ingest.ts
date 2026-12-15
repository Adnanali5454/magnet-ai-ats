/**
 * Stores a fetched or transcribed transcript: consent gate, speaker roles, a security scan of the spoken text (transcripts are untrusted data, plan 9.6),
 * encrypted segments, a search index (words without the candidate's name, plus embeddings) and the follow up work (insights). Safe to repeat: the same
 * source and external id returns the transcript that already exists.
 */
import { and, asc, eq } from "drizzle-orm";
import { audit, E, type Actor } from "../ats/ctx";
import type { Db } from "../db/client";
import {
  candidates,
  injectionFlags,
  interviewParticipants,
  interviews,
  recordings,
  transcriptChunks,
  transcriptSegments,
  transcripts,
  users,
} from "../db/schema";
import { embedTexts } from "../ai/gateway";
import { currentEmbedModel } from "../search/embed";
import { scanText, type InjectionFinding } from "../intake/security";
import { decryptText, encryptText } from "../security/crypto";
import { getJobQueue } from "../queue/service";
import { emit } from "../webhooks/outbound";
import { log } from "../log";
import { candidateActor } from "../interviews/service";
import { assertRecordingAllowed } from "./consent";
import { mergeAdjacent } from "./parse";
import { guessRoles, withRoles, type Role } from "./speakers";
import type { FetchedTranscript } from "./types";

export const retentionYears = () =>
  Number(process.env.TRANSCRIPT_RETENTION_YEARS) > 0
    ? Number(process.env.TRANSCRIPT_RETENTION_YEARS)
    : 5;
const aadSeg = (transcriptId: string, idx: number) => `transcript_segment:${transcriptId}:${idx}`;
export const segText = (transcriptId: string, idx: number, enc: string) =>
  decryptText(enc, aadSeg(transcriptId, idx));

const STOP = new Set(
  "the and for are but not you your was were with that this have has had from they them their there then than what when where which who whom will would could should about into over also just like very much more some any all can our out how why yes yeah okay one two its it's i'm don't can't".split(
    " ",
  ),
);
const wordsOf = (t: string) =>
  (t.toLowerCase().match(/[\p{L}\p{N}+#]{3,}/gu) ?? []).filter((w) => !STOP.has(w));

/** Words for the plain text index: lower case, de-duplicated, with every part of the candidate's name taken out so a name search cannot confirm a blinded person. */
export function termsOf(text: string, name: string): string {
  const drop = new Set(wordsOf(name));
  return [...new Set(wordsOf(text).filter((w) => !drop.has(w)))].join(" ");
}
export const stripName = (text: string, name: string) => {
  let t = text;
  for (const part of name.split(/\s+/).filter((p) => p.length > 1))
    t = t.replace(
      new RegExp(`\\b${part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "gi"),
      "the candidate",
    );
  return t;
};

export interface Chunk {
  from: number;
  to: number;
  startMs: number;
  endMs: number;
  text: string;
}
export function chunkSegments(
  segs: { text: string; startMs: number; endMs: number }[],
  maxSegs = 6,
  maxChars = 1200,
): Chunk[] {
  const out: Chunk[] = [];
  let cur: Chunk | null = null;
  segs.forEach((s, i) => {
    if (cur && (cur.to - cur.from + 1 >= maxSegs || cur.text.length + s.text.length > maxChars)) {
      out.push(cur);
      cur = null;
    }
    if (!cur) cur = { from: i, to: i, startMs: s.startMs, endMs: s.endMs, text: s.text };
    else {
      cur.to = i;
      cur.endMs = s.endMs;
      cur.text += ` ${s.text}`;
    }
  });
  if (cur) out.push(cur);
  return out;
}

export const systemActor = (db: Db, workspaceId: string, label = "system (transcripts)") => ({
  ...candidateActor(db, workspaceId),
  label,
});

export interface IngestOpts {
  by?: Actor;
  sttProvider?: string | null;
  mock?: boolean;
}

export async function ingestTranscript(
  db: Db,
  workspaceId: string,
  interviewId: string,
  f: FetchedTranscript,
  opts: IngestOpts = {},
) {
  const actor = opts.by ?? systemActor(db, workspaceId);
  const [iv] = await db
    .select()
    .from(interviews)
    .where(and(eq(interviews.id, interviewId), eq(interviews.workspaceId, workspaceId)));
  if (!iv) throw E.notFound("No such interview");
  await assertRecordingAllowed(db, iv);

  const [dup] = await db
    .select()
    .from(transcripts)
    .where(
      and(
        eq(transcripts.interviewId, iv.id),
        eq(transcripts.source, f.source),
        eq(transcripts.externalId, f.externalId),
      ),
    );
  if (dup && dup.status === "ready")
    return {
      transcript_id: dup.id,
      segments: dup.segmentCount,
      idempotent_replay: true,
      flags: dup.injectionFlagCount,
    };

  const [cand] = await db
    .select({ name: candidates.fullName })
    .from(candidates)
    .where(eq(candidates.id, iv.candidateId));
  const panel = await db
    .select({ name: users.name })
    .from(interviewParticipants)
    .innerJoin(users, eq(users.id, interviewParticipants.userId))
    .where(eq(interviewParticipants.interviewId, iv.id));
  const candName = cand?.name ?? "";

  const merged = mergeAdjacent(
    f.segments.filter((s) => s.text.trim()).sort((a, b) => a.startMs - b.startMs),
  );
  if (!merged.length) throw E.invalid("The transcript has no text");
  const labels = [...new Set(merged.map((s) => s.speaker).filter((x): x is string => !!x))];
  const roles = guessRoles(
    labels,
    panel.map((p) => p.name),
    candName,
    (dup?.speakerMap ?? {}) as Record<string, Role>,
  );
  const segs = withRoles(merged, roles);

  // spoken text is untrusted: scan every turn, keep the exact words of anything that looks like an instruction
  const findings: (InjectionFinding & { at: number })[] = [];
  segs.forEach((s) => {
    for (const x of scanText(s.text, "transcript")) findings.push({ ...x, at: s.startMs });
  });

  const retention = new Date();
  retention.setFullYear(retention.getFullYear() + retentionYears());
  const id = await db.transaction(async (tx) => {
    const t = dup
      ? (
          await tx
            .update(transcripts)
            .set({ status: "ready", error: null, segmentCount: segs.length, fetchedAt: new Date() })
            .where(eq(transcripts.id, dup.id))
            .returning()
        )[0]
      : (
          await tx
            .insert(transcripts)
            .values({
              workspaceId,
              interviewId: iv.id,
              source: f.source,
              externalId: f.externalId,
              language: f.language ?? null,
              status: "ready",
              consentId: iv.recordingConsentId,
              sttProvider: opts.sttProvider ?? null,
              durationSec: f.durationSec ?? Math.round(segs[segs.length - 1].endMs / 1000),
              segmentCount: segs.length,
              injectionFlagCount: findings.length,
              speakerMap: roles,
              fetchedAt: new Date(),
              retentionUntil: retention,
            })
            .returning()
        )[0];
    await tx.delete(transcriptSegments).where(eq(transcriptSegments.transcriptId, t.id));
    await tx.insert(transcriptSegments).values(
      segs.map((s, i) => ({
        workspaceId,
        transcriptId: t.id,
        idx: i,
        speaker: s.speaker,
        speakerRole: s.speakerRole,
        startMs: s.startMs,
        endMs: s.endMs,
        text: encryptText(s.text, aadSeg(t.id, i)),
      })),
    );
    if (findings.length)
      await tx.insert(injectionFlags).values(
        findings.slice(0, 50).map((x) => ({
          workspaceId,
          candidateId: iv.candidateId,
          interviewId: iv.id,
          kind: x.kind,
          channel: "transcript",
          severity: x.severity,
          patternId: x.patternId ?? null,
          excerpt:
            `[${Math.floor(x.at / 60000)}:${String(Math.floor(x.at / 1000) % 60).padStart(2, "0")}] ${x.excerpt}`.slice(
              0,
              4000,
            ),
          score: x.score,
          detector: x.detector,
        })),
      );
    if (f.recording || f.source === "upload")
      await tx.insert(recordings).values({
        workspaceId,
        interviewId: iv.id,
        consentId: iv.recordingConsentId!,
        provider: f.source,
        externalId: f.recording?.externalId ?? f.externalId,
        status: "available",
        durationSec: f.recording?.durationSec ?? f.durationSec ?? null,
        fetchedAt: new Date(),
        retentionUntil: retention,
      });
    return t.id;
  });

  await indexTranscript(db, workspaceId, id, iv.id, candName, segs);
  if (findings.length)
    await emit(db, workspaceId, "candidate.manipulation_flagged", {
      candidate_id: iv.candidateId,
      interview_id: iv.id,
      source: "transcript",
      count: findings.length,
    });
  await audit(actor, "transcript.ingested", "interview", iv.id, undefined, {
    transcript_id: id,
    source: f.source,
    segments: segs.length,
    flags: findings.length,
  });
  await emit(db, workspaceId, "transcript.ready", {
    interview_id: iv.id,
    transcript_id: id,
    application_id: iv.applicationId,
    candidate_id: iv.candidateId,
    job_id: iv.jobId,
    source: f.source,
    segments: segs.length,
  });
  await enqueueInsights(iv.id);
  return {
    transcript_id: id,
    segments: segs.length,
    flags: findings.length,
    idempotent_replay: false,
  };
}

export async function enqueueInsights(interviewId: string) {
  // MAGNET_INTAKE_INLINE=on (single process demos and Playwright) writes the insights in this process
  if ((process.env.MAGNET_INTAKE_INLINE ?? "off").toLowerCase() === "on") {
    const { runInsightsJob } = await import("./insights");
    const { getDb } = await import("../db/client");
    void runInsightsJob(getDb(), interviewId).catch((e) =>
      log.warn("transcripts: inline insights failed", { error: String(e) }),
    );
    return;
  }
  try {
    await getJobQueue().enqueue(
      "transcripts.insights",
      { interviewId },
      { singletonKey: `insights:${interviewId}` },
    );
  } catch (e) {
    log.warn("transcripts: could not queue insights", { error: String(e) });
  }
}

/** The search index of one transcript. Replaces the old chunks. An embedding that fails (budget, provider down) leaves the keyword side working. */
export async function indexTranscript(
  db: Db,
  workspaceId: string,
  transcriptId: string,
  interviewId: string,
  candidateName: string,
  segs: { text: string; startMs: number; endMs: number }[],
) {
  const chunks = chunkSegments(segs);
  await db.delete(transcriptChunks).where(eq(transcriptChunks.transcriptId, transcriptId));
  if (!chunks.length) return;
  const clean = chunks.map((c) => stripName(c.text, candidateName).slice(0, 2000));
  let vectors: number[][] | null = null;
  let model: string | null = null;
  try {
    const m = await currentEmbedModel(db, workspaceId);
    const r = await embedTexts({ db, workspaceId }, clean);
    vectors = r.vectors;
    model = m.model;
  } catch (e) {
    log.warn("transcripts: embeddings skipped", { error: String(e) });
  }
  await db.insert(transcriptChunks).values(
    chunks.map((c, i) => ({
      workspaceId,
      transcriptId,
      interviewId,
      idx: i,
      startMs: c.startMs,
      endMs: c.endMs,
      segmentFrom: c.from,
      segmentTo: c.to,
      terms: termsOf(c.text, candidateName),
      embedding: vectors?.[i] ?? null,
      embeddingModel: vectors ? model : null,
    })),
  );
}

export async function loadSegments(db: Db, transcriptId: string) {
  const rows = await db
    .select()
    .from(transcriptSegments)
    .where(eq(transcriptSegments.transcriptId, transcriptId))
    .orderBy(asc(transcriptSegments.idx));
  return rows.map((r) => ({
    idx: r.idx,
    speaker: r.speaker,
    speakerRole: r.speakerRole as Role | null,
    startMs: r.startMs,
    endMs: r.endMs,
    text: segText(transcriptId, r.idx, r.text),
  }));
}
