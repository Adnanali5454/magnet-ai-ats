/**
 * The rubric of a job (plan 7.7, 9.2): criteria with weights, knock-outs, nice-to-haves, red flags and evidence rules. Versioned in
 * job_criteria: every save is a new version; only a version a person approved is ever used for bulk scoring. A version drafted by AI
 * (`rubric_draft` gateway task) carries ai_origin and can only be approved from the web app (a session), never by an API key or MCP tool.
 */
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { runTask } from "../ai/gateway";
import { jobCriteria, jobs } from "../db/schema";
import { E, audit, fire, need, type Actor } from "../ats/ctx";
import { jobScope } from "../ats/access";
import { uuidOr404 } from "../ats/ctx";
import {
  KNOCKOUT_TYPES,
  keyOf,
  type Rubric,
  type RubricCriterion,
  type RubricKnockout,
  type RubricRedFlag,
} from "@/lib/screening";

/** Words a criterion may not be built on (plan 9.2). The model prompt says the same; this is the hard check. */
export const PROTECTED_RX = new RegExp(
  "\\b(" +
    [
      "age",
      "aged",
      "ageing",
      "young",
      "younger",
      "youth",
      "youthful",
      "old",
      "older",
      "elderly",
      "senior citizen",
      "fresh graduate look",
      "gender",
      "male",
      "female",
      "man",
      "woman",
      "men",
      "women",
      "girl",
      "boy",
      "sex",
      "lady",
      "gentleman",
      "married",
      "unmarried",
      "marital",
      "divorced",
      "widow",
      "widowed",
      "spouse",
      "husband",
      "wife",
      "newly wed",
      "family status",
      "children",
      "kids",
      "daughter",
      "son",
      "mother",
      "father",
      "pregnan\\w*",
      "maternity",
      "paternity",
      "childcare",
      "caregiver",
      "religion",
      "religious",
      "caste",
      "sub-?caste",
      "community",
      "hindu",
      "muslim",
      "christian",
      "sikh",
      "jain",
      "buddhist",
      "brahmin",
      "dalit",
      "nationality",
      "citizen of",
      "ethnic",
      "ethnicity",
      "race",
      "racial",
      "native speaker",
      "accent",
      "mother tongue",
      "name origin",
      "foreign sounding",
      "surname",
      "last name",
      "hometown",
      "native place",
      "birthplace",
      "born",
      "disabled",
      "disability",
      "disabilities",
      "handicap\\w*",
      "wheelchair",
      "impaired",
      "impairment",
      "adhd",
      "autis\\w*",
      "mental health",
      "photo",
      "photograph",
      "appearance",
      "good looking",
      "attractive",
      "presentable",
      "college prestige",
      "tier ?[123] college",
      "ivy",
      "ivy league",
      "iit only",
      "iit",
      "nit",
      "iim",
      "top college",
      "premier institute",
      "elite college",
      "prestigious (?:college|university|institute)",
      "pedigree",
    ].join("|") +
    ")\\b|\\b(?:aged?|age)\\s*(?:between|under|below|above|over)?\\s*\\d{2}\\b|\\b(?:under|below|above|over|younger than|older than)\\s*\\d{2}\\s*(?:years? old|yrs? old|y\\/o)\\b|\\b(?:19|20)\\d{2}\\s*(?:batch|graduat)",
  "i",
);

const Weight = z.number().min(0).max(10);
export const CriterionInput = z.object({
  key: z.string().trim().max(40).optional(),
  label: z.string().trim().min(2).max(120),
  description: z.string().trim().max(400).optional(),
  weight: Weight,
  tier: z.enum(["core", "nice"]).optional(),
  keywords: z.array(z.string().trim().min(1).max(40)).max(12).optional(),
});
export const KnockoutInput = z.object({
  key: z.string().trim().max(40).optional(),
  type: z.enum(KNOCKOUT_TYPES.map((k) => k.type) as [string, ...string[]]),
  label: z.string().trim().min(2).max(160),
  params: z.record(z.string(), z.unknown()).default({}),
});
export const RedFlagInput = z.object({
  key: z.string().trim().max(40).optional(),
  label: z.string().trim().min(2).max(160),
  description: z.string().trim().max(300).optional(),
});
export const RubricInput = z.object({
  criteria: z.array(CriterionInput).min(1).max(20),
  knockouts: z.array(KnockoutInput).max(12).default([]),
  redFlags: z.array(RedFlagInput).max(12).default([]),
  evidenceRules: z.string().trim().max(1000).default(""),
  changeNote: z.string().trim().max(300).optional(),
});
export type RubricInput = z.input<typeof RubricInput>;

type Row = typeof jobCriteria.$inferSelect;

/** Rows saved before Phase 2 have {key,label,weight,must,description}: read them into the current shape. */
export function rowToRubric(r: Row): Rubric {
  const taken: string[] = [];
  const criteria: RubricCriterion[] = ((r.criteria as Record<string, unknown>[]) ?? []).map((c) => {
    const label = String(c.label ?? c.criterion ?? "Criterion");
    const key = String(c.key ?? "") || keyOf(label, taken);
    taken.push(key);
    return {
      key,
      label,
      description: c.description ? String(c.description) : undefined,
      weight: Number(c.weight ?? 1),
      tier: c.tier === "nice" ? "nice" : "core",
      keywords: Array.isArray(c.keywords) ? (c.keywords as string[]) : undefined,
    };
  });
  return {
    version: r.version,
    status: r.approvedAt ? "approved" : "draft",
    criteria,
    knockouts: ((r.knockouts as RubricKnockout[]) ?? []).map((k, i) => ({
      ...k,
      key: k.key || `ko_${i + 1}`,
      params: k.params ?? {},
    })),
    redFlags: (r.redFlags as RubricRedFlag[]) ?? [],
    evidenceRules: r.evidenceRules ?? "",
    sourceText: r.sourceText,
    aiOrigin: r.aiOrigin,
  };
}

export async function loadJobFor(
  actor: Actor,
  jobId: string,
  cap: "screening.view" | "screening.manage",
) {
  need(actor, cap);
  const [j] = await actor.db
    .select()
    .from(jobs)
    .where(
      and(
        eq(jobs.id, uuidOr404(jobId, "job")),
        eq(jobs.workspaceId, actor.workspaceId),
        jobScope(actor, "jobs"),
      ),
    );
  if (!j) throw E.notFound("No such job");
  return j;
}

export async function listVersions(db: Actor["db"], jobId: string) {
  return db
    .select()
    .from(jobCriteria)
    .where(eq(jobCriteria.jobId, jobId))
    .orderBy(desc(jobCriteria.version));
}

/** The version scoring uses: the newest one a person approved. */
export function activeOf(rows: Row[]): Row | null {
  return rows.find((r) => r.approvedAt) ?? null;
}

export function describeRubric(r: Row, extra: Record<string, unknown> = {}) {
  const rb = rowToRubric(r);
  return {
    version: r.version,
    status: rb.status,
    ai_origin: r.aiOrigin,
    needs_human_approval: r.aiOrigin && !r.approvedAt,
    criteria: rb.criteria,
    knockouts: rb.knockouts,
    red_flags: rb.redFlags,
    evidence_rules: rb.evidenceRules,
    source_text: r.sourceText,
    change_note: r.changeNote,
    approved_at: r.approvedAt?.toISOString() ?? null,
    approved_by: r.approvedBy,
    created_at: r.createdAt.toISOString(),
    fairness_check: r.fairnessCheck ?? null,
    ...extra,
  };
}

export async function getRubricState(actor: Actor, jobId: string) {
  const job = await loadJobFor(actor, jobId, "screening.view");
  const rows = await listVersions(actor.db, job.id);
  const active = activeOf(rows);
  const latest = rows[0] ?? null;
  return {
    job_id: job.id,
    blind_mode: job.blindMode,
    auto_score_new: job.autoScoreNew,
    active: active ? describeRubric(active) : null,
    latest: latest && latest.version !== active?.version ? describeRubric(latest) : null,
    versions: rows.map((r) => ({
      version: r.version,
      status: r.approvedAt ? "approved" : "draft",
      ai_origin: r.aiOrigin,
      change_note: r.changeNote,
      created_at: r.createdAt.toISOString(),
      approved_at: r.approvedAt?.toISOString() ?? null,
    })),
    default_rubric: active || latest ? null : defaultFromJob(job),
  };
}

/** A starting point from the job's own must-have and nice-to-have skills; nothing is stored until a person saves it. */
export function defaultFromJob(job: typeof jobs.$inferSelect) {
  const taken: string[] = [];
  const mk = (label: string, weight: number, tier: "core" | "nice"): RubricCriterion => {
    const key = keyOf(label, taken);
    taken.push(key);
    return { key, label, weight, tier, keywords: [label] };
  };
  const criteria = [
    ...(job.skillsMust as string[]).map((s) => mk(s, 7, "core")),
    ...(job.skillsNice as string[]).map((s) => mk(s, 3, "nice")),
  ];
  if (!criteria.length) criteria.push(mk(job.title, 5, "core"));
  const knockouts: RubricKnockout[] = [];
  if (job.expMinYears != null && Number(job.expMinYears) > 0)
    knockouts.push({
      key: "ko_experience",
      type: "min_experience",
      label: `At least ${job.expMinYears} years of experience`,
      params: { min_months: Math.round(Number(job.expMinYears) * 12) },
    });
  return { criteria, knockouts, red_flags: [], evidence_rules: "" };
}

/** Every string of a rubric that reaches a prompt or a rule. */
function rubricStrings(input: z.output<typeof RubricInput>): string[] {
  const out: string[] = [];
  for (const c of input.criteria) out.push(c.label, c.description ?? "", ...(c.keywords ?? []));
  for (const f of input.redFlags) out.push(f.label, f.description ?? "");
  for (const k of input.knockouts) {
    out.push(k.label);
    const walk = (v: unknown) => {
      if (typeof v === "string") out.push(v);
      else if (Array.isArray(v)) v.forEach(walk);
    };
    Object.values(k.params ?? {}).forEach(walk);
  }
  out.push(input.evidenceRules ?? "", input.changeNote ?? "");
  return out.filter(Boolean);
}

function validateProtected(input: z.output<typeof RubricInput>) {
  const bad = rubricStrings(input).find((t) => PROTECTED_RX.test(t));
  if (bad)
    throw E.invalid(
      "A criterion cannot be about age, gender, marital status, religion, caste, nationality, disability, appearance or college prestige. Rewrite it around work evidence.",
    );
}

function normaliseInput(raw: RubricInput) {
  const r = RubricInput.safeParse(raw);
  if (!r.success)
    throw E.invalid(
      r.error.issues
        .slice(0, 3)
        .map((i) => `${i.path.join(".")}: ${i.message}`)
        .join("; "),
    );
  const input = r.data;
  validateProtected(input);
  const taken: string[] = [];
  const criteria: RubricCriterion[] = input.criteria.map((c) => {
    const key = c.key ? keyOf(c.key, taken) : keyOf(c.label, taken);
    taken.push(key);
    return {
      key,
      label: c.label,
      description: c.description,
      weight: c.weight,
      tier: c.tier ?? "core",
      keywords: c.keywords,
    };
  });
  if (criteria.every((c) => c.weight <= 0))
    throw E.invalid("At least one criterion needs a weight above 0");
  const kTaken: string[] = [];
  const knockouts: RubricKnockout[] = input.knockouts.map((k) => {
    const key = keyOf(k.key || k.label, kTaken);
    kTaken.push(key);
    return { key, type: k.type as RubricKnockout["type"], label: k.label, params: k.params };
  });
  const fTaken: string[] = [];
  const redFlags: RubricRedFlag[] = input.redFlags.map((f) => {
    const key = keyOf(f.key || f.label, fTaken);
    fTaken.push(key);
    return { key, label: f.label, description: f.description };
  });
  return {
    criteria,
    knockouts,
    redFlags,
    evidenceRules: input.evidenceRules,
    changeNote: input.changeNote,
  };
}

/** Saves a new draft version (never active until approved). A person's save over an AI draft keeps the AI origin until a session approves. */
export async function saveRubric(
  actor: Actor,
  jobId: string,
  raw: RubricInput,
  opts: { dryRun?: boolean; sourceText?: string | null; aiOrigin?: boolean; aiMeta?: unknown } = {},
) {
  const job = await loadJobFor(actor, jobId, "screening.manage");
  const n = normaliseInput(raw);
  const rows = await listVersions(actor.db, job.id);
  const last = rows[0];
  if (opts.dryRun)
    return {
      dry_run: true,
      would_create_version: (last?.version ?? 0) + 1,
      criteria: n.criteria.length,
      knockouts: n.knockouts.length,
    };
  const inheritedAi = !!opts.aiOrigin || (!!last && last.aiOrigin && !last.approvedAt);
  const [row] = await actor.db
    .insert(jobCriteria)
    .values({
      workspaceId: actor.workspaceId,
      jobId: job.id,
      version: (last?.version ?? 0) + 1,
      criteria: n.criteria,
      knockouts: n.knockouts,
      redFlags: n.redFlags,
      evidenceRules: n.evidenceRules,
      changeNote: n.changeNote ?? null,
      sourceText: opts.sourceText ?? last?.sourceText ?? null,
      aiOrigin: inheritedAi,
      aiMeta: (opts.aiMeta as object) ?? last?.aiMeta ?? null,
      createdBy: actor.userId,
    })
    .returning();
  await audit(actor, "rubric.saved", "job", job.id, undefined, {
    version: row.version,
    criteria: n.criteria.length,
    ai_origin: inheritedAi,
  });
  return describeRubric(row);
}

/** Plain words in, a draft rubric out. The draft is saved as a new version that needs a person's approval from the web app. */
export async function draftRubricFromText(
  actor: Actor,
  jobId: string,
  text: string,
  opts: { dryRun?: boolean } = {},
) {
  const job = await loadJobFor(actor, jobId, "screening.manage");
  need(actor, "ai.use");
  const t = text.trim();
  if (t.length < 5) throw E.invalid("Write a few words about who you are looking for");
  const rows = await listVersions(actor.db, job.id);
  const existing = rowToRubric(
    rows[0] ?? ({ criteria: [], knockouts: [], version: 0 } as unknown as Row),
  ).criteria.map((c) => c.label);
  if (opts.dryRun)
    return {
      dry_run: true,
      would: "Draft a rubric from your words with the rubric_draft AI task",
      words: t.length,
    };
  const { output, meta } = await runTask(
    { db: actor.db, workspaceId: actor.workspaceId, userId: actor.userId ?? undefined },
    "rubric_draft",
    { jobTitle: job.title, text: t.slice(0, 6000), existing },
  );
  const kos = output.knockouts.map((k) => {
    const params: Record<string, unknown> = {};
    if (k.type === "location") {
      params.cities = k.cities;
      params.remote_ok = !!k.remoteOk;
    }
    if (k.type === "notice_period") params.max_days = k.maxDays ?? 60;
    if (k.type === "min_experience") params.min_months = Math.round((k.minYears ?? 0) * 12);
    if (k.type === "skill") params.skill = k.skill ?? k.label;
    return { type: k.type, label: k.label, params };
  });
  // the model may not slip a protected attribute in: drop such criteria and tell the person
  const dropped: string[] = [];
  const clean = (...t: (string | null | undefined)[]) => !t.some((x) => x && PROTECTED_RX.test(x));
  const criteria = output.criteria
    .filter((c) => {
      const ok = clean(c.label, c.description);
      if (!ok) dropped.push(c.label);
      return ok;
    })
    .map((c) => ({ ...c, keywords: (c.keywords ?? []).filter((k) => clean(k)) }));
  const koClean = kos.filter((k) => {
    const ok = clean(
      k.label,
      ...Object.values(k.params)
        .flatMap((v) => (Array.isArray(v) ? v : [v]))
        .map((v) => (typeof v === "string" ? v : null)),
    );
    if (!ok) dropped.push(k.label);
    return ok;
  });
  const flagsClean = output.redFlags.filter((f) => {
    const ok = clean(f.label, f.description);
    if (!ok) dropped.push(f.label);
    return ok;
  });
  const rulesText = clean(output.evidenceRules) ? output.evidenceRules : "";
  if (output.evidenceRules && !rulesText) dropped.push("evidence rules");
  const draft = await saveRubric(
    actor,
    job.id,
    {
      criteria: criteria.length
        ? criteria.map((c) => ({ ...c, description: c.description || undefined }))
        : [{ label: job.title, weight: 5 }],
      knockouts: koClean,
      redFlags: flagsClean.map((f) => ({
        label: f.label,
        description: f.description || undefined,
      })),
      evidenceRules: rulesText,
      changeNote: "Drafted by AI from your words. Review before approving.",
    },
    {
      sourceText: t,
      aiOrigin: true,
      aiMeta: {
        model: meta.model,
        mock: meta.mock,
        prompt_version: meta.promptVersion,
        at: new Date().toISOString(),
      },
    },
  );
  await audit(actor, "rubric.ai_drafted", "job", job.id, undefined, {
    model: meta.model,
    prompt: meta.promptVersion,
  });
  return {
    draft,
    open_questions: [
      ...output.openQuestions,
      ...dropped.map((d) => `Left out "${d}": rubrics cannot use protected attributes.`),
    ],
    model: meta.model,
    mock: meta.mock,
  };
}

export { fire };
