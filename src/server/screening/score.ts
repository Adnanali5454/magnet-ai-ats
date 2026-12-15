/**
 * Scoring one application against the active rubric (plan 7.7, 9.2, 9.6).
 *   1. read the resume text and profile, 2. cut text that looks like instructions (intake/security), 3. strip protected attributes
 *   (redact.ts), 4. cache by hash of that text + rubric version + prompt version + model, 5. ask the `score_match` task (no tools, candidate
 *   text only inside data blocks, JSON out), 6. check every evidence quote against the text and locate it (unverifiable quotes are
 *   dropped, a criterion without evidence is "unknown"), 7. weighted Match with a range, 8. knock-outs from structured facts, 9. store.
 * Nothing here moves a candidate, rejects, or changes a stage. A knock-out fail only sets the `knocked_out` flag a person can see.
 */
import { and, eq, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { runTask, type AiContext, type TaskMeta } from "../ai/gateway";
import { getPrompt } from "../ai/prompts";
import { getAiConfig, resolveProvider } from "../ai/config";
import {
  applicationEvents,
  applicationScores,
  applications,
  candidateFiles,
  candidateProfiles,
  candidates,
  jobCriteria,
  jobs,
} from "../db/schema";
import { neutralise, patternHits } from "../intake/security";
import { getSetting } from "../services/settings";
import { computeMatch, type Rubric, type RubricCriterion } from "@/lib/screening";
import { evaluateAll, type KnockoutOutcome } from "./knockouts";
import { numberLines, redactForScoring, sha256, REDACT_VERSION } from "./redact";
import { PROTECTED_RX, rowToRubric } from "./rubric";

export const SCORE_KIND = "match";

export interface StoredCriterion {
  key: string;
  label: string;
  weight: number;
  score: number | null;
  confidence: number;
  evidence: { quote: string; source: string }[];
  gap: string | null;
  /** true when the only evidence is short or part of it was dropped as unverifiable: shown differently in the UI */
  weak?: boolean;
}
export interface ScoreDetails {
  knockouts: { overall: string; outcomes: KnockoutOutcome[] };
  risks: string[];
  questions: string[];
  toVerify: string[];
  redFlags: { key: string; label: string; quote: string; source: string }[];
  range: { low: number; high: number };
  confidence: number;
  coverage: number;
  redaction: { engine: string; version: string; counts: Record<string, number> };
  droppedEvidence: number;
  /** model sentences (summary, risks, questions, gaps) held back because they named a protected attribute or looked like an instruction */
  filteredText?: number;
  reweighedFrom?: number;
  noText?: boolean;
}

export interface ScoringInput {
  application: typeof applications.$inferSelect;
  job: typeof jobs.$inferSelect;
  candidate: typeof candidates.$inferSelect;
  rawText: string;
  profile: Record<string, unknown> | null;
  fileId: string | null;
}

export async function loadScoringInput(
  db: Db,
  workspaceId: string,
  applicationId: string,
): Promise<ScoringInput | null> {
  const [application] = await db
    .select()
    .from(applications)
    .where(and(eq(applications.id, applicationId), eq(applications.workspaceId, workspaceId)));
  if (!application) return null;
  const [[job], [candidate], [file], [profile]] = await Promise.all([
    db.select().from(jobs).where(eq(jobs.id, application.jobId)),
    db.select().from(candidates).where(eq(candidates.id, application.candidateId)),
    db
      .select()
      .from(candidateFiles)
      .where(
        and(
          eq(candidateFiles.candidateId, application.candidateId),
          eq(candidateFiles.isCurrent, true),
          eq(candidateFiles.kind, "resume"),
        ),
      )
      .limit(1),
    db
      .select()
      .from(candidateProfiles)
      .where(
        and(
          eq(candidateProfiles.candidateId, application.candidateId),
          eq(candidateProfiles.isCurrent, true),
        ),
      )
      .limit(1),
  ]);
  const pdata = (profile?.data as Record<string, unknown>) ?? null;
  let rawText = file?.parsedText ?? "";
  if (!rawText.trim() && pdata) rawText = profileToText(pdata);
  if (!rawText.trim())
    rawText = [
      candidate.headline,
      candidate.currentTitle,
      candidate.currentCompany,
      (candidate.skills as string[]).join(", "),
    ]
      .filter(Boolean)
      .join("\n");
  return { application, job, candidate, rawText, profile: pdata, fileId: file?.id ?? null };
}

/** A readable text from a parsed profile (used when no original text is stored). */
export function profileToText(p: Record<string, unknown>): string {
  const lines: string[] = [];
  const s = (v: unknown) => (typeof v === "string" ? v : "");
  if (s(p.headline)) lines.push(s(p.headline));
  const exp = Array.isArray(p.experience) ? (p.experience as Record<string, unknown>[]) : [];
  for (const e of exp)
    lines.push(
      `${s(e.title)} at ${s(e.company)} (${s(e.start)} to ${s(e.end) || "present"})`.trim(),
    );
  const edu = Array.isArray(p.education) ? (p.education as Record<string, unknown>[]) : [];
  for (const e of edu) lines.push(`${s(e.degree)} ${s(e.field)} ${s(e.institution)}`.trim());
  const skills = Array.isArray(p.skills) ? (p.skills as string[]) : [];
  if (skills.length) lines.push(`Skills: ${skills.join(", ")}`);
  return lines.filter(Boolean).join("\n");
}

export async function stripCollegesSetting(db: Db, workspaceId: string): Promise<boolean> {
  return (await getSetting(db, workspaceId, "screening.strip_colleges")) !== "off";
}

export interface PreparedText {
  numbered: string;
  answersText: string;
  hash: string;
  engine: string;
  counts: Record<string, number>;
  lines: string[];
  answerLines: { question: string; text: string }[];
}

/** Steps 2 and 3 plus the hash. Pure given the redaction engine. */
export async function prepareText(
  input: ScoringInput,
  stripColleges: boolean,
): Promise<PreparedText> {
  const neutral = neutralise(input.rawText).text.slice(0, 60_000);
  const edu = Array.isArray(input.profile?.education)
    ? (input.profile?.education as { institution?: string }[])
        .map((e) => e.institution ?? "")
        .filter(Boolean)
    : [];
  const names = [input.candidate.fullName];
  const pn = input.profile?.fullName;
  if (typeof pn === "string") names.push(pn);
  const red = await redactForScoring(neutral, { names, institutions: edu, stripColleges });
  const answers = ((input.application.answers as { question?: string; answer?: string }[]) ?? [])
    .filter((a) => a.question && a.answer)
    .slice(0, 30);
  const answerLines: { question: string; text: string }[] = [];
  let answersText = "";
  const counts = { ...red.counts };
  if (answers.length) {
    const joined = answers
      .map(
        (a) =>
          `${String(a.question).replace(/\n/g, " ").slice(0, 200)} :: ${String(a.answer).replace(/\n/g, " ").slice(0, 1000)}`,
      )
      .join("\n");
    const rd = await redactForScoring(neutralise(joined).text, {
      names,
      institutions: edu,
      stripColleges,
    });
    const rl = rd.text.split("\n");
    answers.forEach((a, i) =>
      answerLines.push({
        question: String(a.question).slice(0, 200),
        text: (rl[i] ?? "").split(" :: ").slice(1).join(" :: "),
      }),
    );
    answersText = rl.map((l) => l.replace(" :: ", ": ")).join("\n");
    for (const [k, v] of Object.entries(rd.counts)) counts[k] = (counts[k] ?? 0) + v;
  }
  const lines = red.text.split("\n");
  return {
    numbered: numberLines(red.text),
    answersText,
    hash: sha256(`${REDACT_VERSION}\n${red.text}\n--\n${answersText}`),
    engine: red.engine,
    counts,
    lines,
    answerLines,
  };
}

const PLACEHOLDER = /\[(?:removed|candidate|email|phone|link|handle|address|college|year)\]/gi;
const normQuote = (s: string) =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\s+/g, " ")
    .replace(/^\[\d+\]\s*/, "")
    .trim();
const tokensOf = (s: string) =>
  normQuote(s)
    .match(/[\p{L}\p{N}+#.]+/gu)
    ?.map((w) => w.replace(/^\.+|\.+$/g, ""))
    .filter(Boolean) ?? [];
const STOP = new Set([
  "and",
  "the",
  "for",
  "with",
  "of",
  "in",
  "to",
  "a",
  "an",
  "on",
  "at",
  "or",
  "experience",
  "skills",
  "work",
]);

export const MIN_QUOTE_CHARS = 14;
export const MIN_QUOTE_WORDS = 3;

export interface QuoteMatch {
  source: string;
  /** the text of the resume or answer that was matched: this is what gets stored, not the model's wording */
  text: string;
}
export interface CriterionTerms {
  label: string;
  description?: string | null;
  keywords?: string[];
}

function termsOf(c: CriterionTerms): string[] {
  return [
    ...new Set(
      tokensOf([c.label, c.description ?? "", ...(c.keywords ?? [])].join(" ")).filter(
        (w) => w.length > 2 && !STOP.has(w),
      ),
    ),
  ];
}
const mentions = (text: string, terms: string[]) => {
  const t = normQuote(text);
  return terms.some((w) => t.includes(w.length >= 7 ? w.slice(0, 5) : w));
};

/**
 * Finds where a quote came from and returns the SOURCE text, or null. A quote counts only when it is long enough to mean something (not a
 * single word or a placeholder), appears in the redacted resume or form answers verbatim after unicode and whitespace normalisation (also
 * across two lines), or in order with every number intact, and, when the criterion is given, the matched text really mentions it.
 */
export function locateQuote(
  quote: string,
  p: PreparedText,
  criterion?: CriterionTerms,
): QuoteMatch | null {
  const q = normQuote(quote)
    .replace(/^["'`]+|["'`]+$/g, "")
    .trim();
  const real = q.replace(PLACEHOLDER, " ").replace(/\s+/g, " ").trim();
  const words = tokensOf(real);
  if (real.length < MIN_QUOTE_CHARS || words.length < MIN_QUOTE_WORDS) return null;
  const terms = criterion ? termsOf(criterion) : [];
  const tied = (text: string) => !terms.length || mentions(text, terms);
  const meaningful = (text: string) =>
    text.replace(PLACEHOLDER, "").trim().length >= MIN_QUOTE_CHARS;

  type Unit = { source: string; text: string; i?: number };
  const units: Unit[] = [
    ...p.lines.map((text, i) => ({ source: `resume line ${i + 1}`, text, i })),
    ...p.answerLines.map((a) => ({
      source: `form answer: ${a.question.slice(0, 60)}`,
      text: a.text,
    })),
  ];
  // 1. verbatim, in one line first, then across two neighbouring lines
  for (const u of units)
    if (normQuote(u.text).includes(q) && meaningful(u.text) && tied(u.text))
      return { source: u.source, text: u.text.trim() };
  for (let u = 0; u < units.length - 1; u++) {
    const one = units[u];
    const next = units[u + 1];
    if (one.i == null || next.i == null) continue;
    const text = `${one.text} ${next.text}`;
    if (normQuote(text).includes(q) && meaningful(text) && tied(text))
      return { source: one.source, text: text.trim() };
  }
  // 2. ordered fuzzy: the words appear in the same order, close together, and every number matches
  const need = Math.ceil(words.length * 0.85);
  for (let u = 0; u < units.length; u++) {
    const one = units[u];
    const next = one.i != null ? units[u + 1] : undefined;
    const text = next && next.i != null ? `${one.text} ${next.text}` : one.text;
    const hay = tokensOf(text);
    let at = 0;
    let first = -1;
    let last = -1;
    let hit = 0;
    const missed: string[] = [];
    for (const w of words) {
      const k = hay.indexOf(w, at);
      if (k < 0) {
        missed.push(w);
        continue;
      }
      if (first < 0) first = k;
      last = k;
      at = k + 1;
      hit++;
    }
    if (
      hit >= need &&
      !missed.some((w) => /\d/.test(w)) &&
      last - first + 1 <= words.length * 2 &&
      meaningful(text) &&
      tied(text)
    )
      return { source: one.source, text: text.trim() };
  }
  return null;
}

/** Model sentences that name a protected attribute or read like an instruction are never stored or shown. */
export function safeModelText(t: string): string | null {
  return PROTECTED_RX.test(t) || patternHits(t).length ? null : t;
}

export function factsOf(input: ScoringInput, text: string) {
  const c = input.candidate;
  return {
    city: c.city,
    totalExperienceMonths: c.totalExperienceMonths,
    noticePeriodDays: c.noticePeriodDays,
    skills: (c.skills as string[]) ?? [],
    answers: ((input.application.answers as { question?: string; answer?: string }[]) ?? [])
      .filter((a) => a.question)
      .map((a) => ({ question: String(a.question), answer: String(a.answer ?? "") })),
    text,
  };
}

export interface ScoreResult {
  scoreId: string;
  match: number;
  cached: boolean;
  costUsd: number;
  meta?: TaskMeta;
  knockout: string;
}

type Ctx = AiContext & { label?: string };

/** The active rubric of a job, or null when no version was approved. `implicit` builds a default from the job's skills (single runs only). */
export async function activeRubricRow(db: Db, jobId: string) {
  const rows = await db
    .select()
    .from(jobCriteria)
    .where(eq(jobCriteria.jobId, jobId))
    .orderBy(sql`${jobCriteria.version} desc`);
  return rows.find((r) => r.approvedAt) ?? null;
}

export async function scoreApplication(
  ctx: Ctx,
  applicationId: string,
  opts: { rubric: Rubric; force?: boolean; trigger?: "single" | "run" },
): Promise<ScoreResult | null> {
  const { db, workspaceId } = ctx;
  const input = await loadScoringInput(db, workspaceId, applicationId);
  if (!input) return null;
  const rubric = opts.rubric;
  const strip = await stripCollegesSetting(db, workspaceId);
  const prep = await prepareText(input, strip);
  const prompt = getPrompt("score_match");
  const config = await getAiConfig(db, workspaceId);
  const status = resolveProvider(config);
  const modelVersion = status.mock ? "mock" : config.models.score_match;

  // 4. cache: same redacted text, same rubric version, same prompt, same model, same job
  if (!opts.force) {
    const [hit] = await db
      .select({ s: applicationScores })
      .from(applicationScores)
      .innerJoin(applications, eq(applications.id, applicationScores.applicationId))
      .where(
        and(
          eq(applications.jobId, input.job.id),
          eq(applicationScores.kind, SCORE_KIND),
          eq(applicationScores.resumeHash, prep.hash),
          eq(applicationScores.rubricVersion, rubric.version),
          eq(applicationScores.promptVersion, prompt.version),
          eq(applicationScores.modelVersion, modelVersion),
        ),
      )
      .limit(1);
    if (hit) {
      if (hit.s.applicationId === applicationId && hit.s.isCurrent)
        return {
          scoreId: hit.s.id,
          match: Number(hit.s.score),
          cached: true,
          costUsd: 0,
          knockout: (hit.s.details as ScoreDetails).knockouts?.overall ?? "pass",
        };
      return storeScore(ctx, input, rubric, {
        criteria: hit.s.criteria as StoredCriterion[],
        details: hit.s.details as ScoreDetails,
        summary: hit.s.summary ?? "",
        resumeHash: prep.hash,
        modelVersion,
        promptVersion: prompt.version,
        costUsd: 0,
        text: prep.lines.join("\n"),
        cachedFrom: hit.s.id,
      });
    }
  }

  const noText = !prep.lines.join("").trim();
  let out: Awaited<ReturnType<typeof runTask<"score_match">>> | null = null;
  if (!noText) {
    out = await runTask({ db, workspaceId, userId: ctx.userId }, "score_match", {
      jobTitle: input.job.title,
      criteria: rubric.criteria.map((c) => ({
        key: c.key,
        label: c.label,
        description: c.description,
        weight: c.weight,
        keywords: c.keywords,
      })),
      redFlags: rubric.redFlags.map((r) => ({
        key: r.key,
        label: r.label,
        description: r.description,
      })),
      evidenceRules: rubric.evidenceRules,
      resumeText: prep.numbered,
      answersText: prep.answersText,
    });
  }

  let dropped = 0;
  let filtered = 0;
  /** model free text is shown to people: hold back anything that names a protected attribute or reads like an instruction */
  const clean = (t: string | null | undefined): string | null => {
    if (!t) return null;
    const ok = safeModelText(t);
    if (!ok) filtered++;
    return ok;
  };
  const byKey = new Map(out?.output.criteria.map((c) => [c.key, c]) ?? []);
  const criteria: StoredCriterion[] = rubric.criteria.map((rc: RubricCriterion) => {
    const m = byKey.get(rc.key);
    const evidence: { quote: string; source: string }[] = [];
    let droppedHere = 0;
    for (const e of m?.evidence ?? []) {
      const hit = locateQuote(e.quote, prep, rc);
      // store the resume's own words, never the model's version of them
      if (hit && !evidence.some((x) => x.quote === hit.text.slice(0, 240)))
        evidence.push({ quote: hit.text.slice(0, 240), source: hit.source });
      else if (!hit) {
        dropped++;
        droppedHere++;
      }
    }
    const unknown = !m || evidence.length === 0;
    const shortOnly = !unknown && evidence.every((e) => e.quote.length < 40);
    const weak = !unknown && (droppedHere > 0 || shortOnly);
    const share = evidence.length / Math.max(1, evidence.length + droppedHere);
    return {
      key: rc.key,
      label: rc.label,
      weight: rc.weight,
      score: unknown ? null : Math.round(Math.min(5, Math.max(0, m.score)) * 2) / 2,
      confidence: unknown
        ? Math.min(0.3, m?.confidence ?? 0.2)
        : Math.round(Math.min(m.confidence * share, shortOnly ? 0.6 : 1) * 100) / 100,
      evidence,
      gap: unknown
        ? (clean(m?.gap) ?? "No evidence of this in the resume or answers yet.")
        : clean(m.gap),
      ...(weak ? { weak: true } : {}),
    };
  });
  const scoreMap = Object.fromEntries(
    criteria.map((c) => [c.key, { score: c.score, confidence: c.confidence }]),
  );
  const m = computeMatch(rubric.criteria, scoreMap);
  const ko = evaluateAll(
    rubric.knockouts,
    (input.job.screeningQuestions as never[]) ?? [],
    factsOf(input, prep.lines.join("\n")),
  );
  const toVerify = criteria.filter((c) => c.score == null).map((c) => c.key);
  const flags = (out?.output.redFlags ?? []).flatMap((f) => {
    const def = rubric.redFlags.find((r) => r.key === f.key);
    const hit = locateQuote(f.quote, prep);
    return def && hit
      ? [{ key: def.key, label: def.label, quote: hit.text.slice(0, 240), source: hit.source }]
      : [];
  });
  const details: ScoreDetails = {
    knockouts: { overall: ko.overall, outcomes: ko.outcomes },
    risks: (out?.output.risks.slice(0, 6) ?? []).map(clean).filter((x): x is string => !!x),
    questions: (out?.output.questions.slice(0, 6) ?? []).map(clean).filter((x): x is string => !!x),
    toVerify,
    redFlags: flags,
    range: { low: m.low, high: m.high },
    confidence: m.confidence,
    coverage: m.coverage,
    redaction: { engine: prep.engine, version: REDACT_VERSION, counts: prep.counts },
    droppedEvidence: dropped,
    filteredText: 0,
    noText: noText || undefined,
  };
  const summary = noText
    ? "There is no resume text to read yet. Add or re-upload the resume to score this application."
    : (clean(out?.output.summary) ??
      "The written summary was held back by a safety check. Read the criteria and evidence below.");
  details.filteredText = filtered;
  return storeScore(ctx, input, rubric, {
    criteria,
    details,
    summary,
    resumeHash: prep.hash,
    modelVersion: out?.meta.mock ? "mock" : (out?.meta.model ?? modelVersion),
    promptVersion: prompt.version,
    costUsd: out?.meta.costUsd ?? 0,
    text: prep.lines.join("\n"),
    meta: out?.meta,
  });
}

/** Transaction-scoped advisory locks on applications, taken in id order so two writers never deadlock. */
async function lockApplications(
  tx: { execute: (q: ReturnType<typeof sql>) => Promise<unknown> },
  ids: string[],
) {
  for (const id of [...new Set(ids)].sort())
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"score:" + id}))`);
}

async function storeScore(
  ctx: Ctx,
  input: ScoringInput,
  rubric: Rubric,
  r: {
    criteria: StoredCriterion[];
    details: ScoreDetails;
    summary: string;
    resumeHash: string;
    modelVersion: string;
    promptVersion: string;
    costUsd: number;
    text: string;
    meta?: TaskMeta;
    cachedFrom?: string;
  },
): Promise<ScoreResult> {
  const { db, workspaceId } = ctx;
  const a = input.application;
  const scoreMap = Object.fromEntries(
    r.criteria.map((c) => [c.key, { score: c.score, confidence: c.confidence }]),
  );
  const m = computeMatch(rubric.criteria, scoreMap);
  // knock-outs are always re-evaluated: the candidate's facts may have changed since the cached row
  const ko = evaluateAll(
    rubric.knockouts,
    (input.job.screeningQuestions as never[]) ?? [],
    factsOf(input, r.text),
  );
  const details: ScoreDetails = {
    ...r.details,
    knockouts: { overall: ko.overall, outcomes: ko.outcomes },
    range: { low: m.low, high: m.high },
    confidence: m.confidence,
    coverage: m.coverage,
  };
  const criteria = r.criteria.map((c) => ({
    ...c,
    weight: rubric.criteria.find((x) => x.key === c.key)?.weight ?? c.weight,
  }));
  const id = await db.transaction(async (tx) => {
    // Two scorers for the same application (a run and a single score, or two runs) queue up here, so only one "current" row ever exists.
    await lockApplications(tx, [a.id]);
    await tx
      .update(applicationScores)
      .set({ isCurrent: false })
      .where(
        and(
          eq(applicationScores.applicationId, a.id),
          eq(applicationScores.kind, SCORE_KIND),
          eq(applicationScores.isCurrent, true),
        ),
      );
    const [row] = await tx
      .insert(applicationScores)
      .values({
        workspaceId,
        applicationId: a.id,
        kind: SCORE_KIND,
        score: m.match.toString(),
        passed: ko.overall !== "fail",
        modelVersion: r.modelVersion,
        promptVersion: r.promptVersion,
        rubricVersion: rubric.version || null,
        criteria,
        evidence: { toVerify: details.toVerify, redFlags: details.redFlags },
        summary: r.summary,
        resumeHash: r.resumeHash,
        costUsd: r.costUsd.toFixed(6),
        details: { ...details, cachedFrom: r.cachedFrom } as never,
        createdBy: ctx.userId ?? null,
      })
      .returning({ id: applicationScores.id });
    await tx
      .update(applications)
      .set({ matchScore: m.match.toString(), knockedOut: ko.overall === "fail" })
      .where(eq(applications.id, a.id));
    await tx.insert(applicationEvents).values({
      workspaceId,
      candidateId: a.candidateId,
      applicationId: a.id,
      jobId: a.jobId,
      type: "scored",
      actorId: ctx.userId ?? null,
      actorLabel: ctx.label ?? "Magnet screening",
      data: {
        score: m.match,
        model: r.modelVersion,
        rubric_version: rubric.version,
        cached: !!r.cachedFrom,
        knockout: ko.overall,
      },
    });
    return row.id;
  });
  return {
    scoreId: id,
    match: m.match,
    cached: !!r.cachedFrom,
    costUsd: r.costUsd,
    meta: r.meta,
    knockout: ko.overall,
  };
}

export { rowToRubric };

/**
 * Weights changed but the criteria did not: recompute every current score of the job from its stored per-criterion scores. No model call,
 * no cost, same evidence. Returns how many scores were recomputed.
 */
export async function reweighJob(
  ctx: Ctx,
  jobId: string,
  rubric: Rubric,
  fromVersion: number,
): Promise<number> {
  const { db, workspaceId } = ctx;
  const rows = await db
    .select({ s: applicationScores, appId: applications.id })
    .from(applicationScores)
    .innerJoin(applications, eq(applications.id, applicationScores.applicationId))
    .where(
      and(
        eq(applications.jobId, jobId),
        eq(applicationScores.kind, SCORE_KIND),
        eq(applicationScores.isCurrent, true),
      ),
    );
  const keys = new Set(rubric.criteria.map((c) => c.key));
  let n = 0;
  for (let i = 0; i < rows.length; i += 200) {
    const chunk = rows.slice(i, i + 200).filter((r) => {
      const ks = (r.s.criteria as StoredCriterion[]).map((c) => c.key);
      return (
        ks.length === keys.size &&
        ks.every((k) => keys.has(k)) &&
        r.s.rubricVersion !== rubric.version
      );
    });
    if (!chunk.length) continue;
    n += await db.transaction(async (tx) => {
      await lockApplications(
        tx,
        chunk.map((c) => c.appId),
      );
      // only the rows that are still current: another scorer may have replaced some since they were read
      const flipped = await tx
        .update(applicationScores)
        .set({ isCurrent: false })
        .where(
          and(
            eq(applicationScores.isCurrent, true),
            sql`${applicationScores.id} in (${sql.join(
              chunk.map((c) => sql`${c.s.id}`),
              sql`, `,
            )})`,
          ),
        )
        .returning({ id: applicationScores.id });
      const still = new Set(flipped.map((f) => f.id));
      const live = chunk.filter((c) => still.has(c.s.id));
      if (!live.length) return 0;
      const values = live.map((c) => {
        const crit = (c.s.criteria as StoredCriterion[]).map((x) => ({
          ...x,
          weight: rubric.criteria.find((y) => y.key === x.key)?.weight ?? x.weight,
        }));
        const mm = computeMatch(
          rubric.criteria,
          Object.fromEntries(
            crit.map((x) => [x.key, { score: x.score, confidence: x.confidence }]),
          ),
        );
        const d = c.s.details as ScoreDetails;
        return {
          workspaceId,
          applicationId: c.appId,
          kind: SCORE_KIND,
          score: mm.match.toString(),
          passed: c.s.passed,
          modelVersion: c.s.modelVersion,
          promptVersion: c.s.promptVersion,
          rubricVersion: rubric.version,
          criteria: crit,
          evidence: c.s.evidence,
          summary: c.s.summary,
          resumeHash: c.s.resumeHash,
          costUsd: "0",
          details: {
            ...d,
            range: { low: mm.low, high: mm.high },
            confidence: mm.confidence,
            coverage: mm.coverage,
            reweighedFrom: fromVersion,
          } as never,
          createdBy: ctx.userId ?? null,
        };
      });
      await tx.insert(applicationScores).values(values);
      await tx.execute(
        sql`update applications a set match_score = v.score::numeric from (values ${sql.join(
          values.map((v) => sql`(${v.applicationId}::uuid, ${v.score})`),
          sql`, `,
        )}) as v(id, score) where a.id = v.id`,
      );
      return live.length;
    });
  }
  return n;
}
