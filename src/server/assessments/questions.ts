/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Question bank (plan 7.15): every question type, tags, difficulty, versions, CSV import. A question has a candidate-visible `content`
 * and a private `answer_key` (correct options, accepted answers, rubric, hidden test cases) that never leaves the server.
 * Changing content or key creates a new version; attempts keep the version the candidate saw.
 */
import { and, desc, eq, ilike, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { questionBank, questionVersions } from "../db/schema";
import { audit, E, fire, need, uuidOr404, type Actor } from "../ats/ctx";
import { DIFFICULTIES, QUESTION_TYPES, type QuestionType } from "@/lib/assessments";
import { LANGUAGES } from "./judge0";

const str = (max: number, min = 1) => z.string().trim().min(min).max(max);
const Rubric = z
  .array(
    z.object({
      key: str(40).optional(),
      label: str(160),
      points: z.number().min(0).max(100),
      description: z.string().trim().max(600).default(""),
    }),
  )
  .max(12);
const Opt = z.object({ id: str(20), text: str(600) });
const Case = z.object({
  input: z.string().max(10_000).default(""),
  expected: z.string().max(10_000),
  hidden: z.boolean().default(true),
});
const langKeys = LANGUAGES.map((l) => l.key);

const CONTENT: Record<QuestionType, { content: z.ZodType; key: z.ZodType }> = {
  mcq_single: {
    content: z.object({ prompt: str(2000), options: z.array(Opt).min(2).max(8) }),
    key: z.object({
      correct: z.array(str(20)).length(1),
      explanation: z.string().max(1000).optional(),
    }),
  },
  mcq_multiple: {
    content: z.object({ prompt: str(2000), options: z.array(Opt).min(2).max(8) }),
    key: z.object({
      correct: z.array(str(20)).min(1).max(8),
      explanation: z.string().max(1000).optional(),
    }),
  },
  situational: {
    content: z.object({
      scenario: str(3000),
      prompt: str(1000).default("What would you do?"),
      options: z.array(Opt).min(2).max(8),
    }),
    key: z.object({
      /** share of the points (0 to 100) each response earns; the best one should be 100 */
      scores: z.record(z.string(), z.number().min(0).max(100)),
      explanation: z.string().max(1000).optional(),
    }),
  },
  short_answer: {
    content: z.object({
      prompt: str(2000),
      max_chars: z.number().int().min(10).max(2000).default(500),
    }),
    key: z.object({ accepted: z.array(str(300)).max(30).default([]), rubric: Rubric.default([]) }),
  },
  long_answer: {
    content: z.object({
      prompt: str(4000),
      max_words: z.number().int().min(20).max(2000).default(400),
    }),
    key: z.object({ rubric: Rubric.min(1), model_answer: z.string().max(4000).optional() }),
  },
  case_study: {
    content: z.object({
      prompt: str(4000),
      exhibit: z.string().max(12_000).default(""),
      max_words: z.number().int().min(50).max(3000).default(600),
    }),
    key: z.object({ rubric: Rubric.min(1), model_answer: z.string().max(4000).optional() }),
  },
  typing: {
    content: z.object({
      passage: str(3000, 20),
      seconds: z.number().int().min(10).max(900).default(60),
    }),
    key: z.object({
      min_wpm: z.number().min(0).max(300).default(30),
      min_accuracy: z.number().min(0).max(100).default(90),
    }),
  },
  coding: {
    content: z.object({
      prompt: str(6000),
      languages: z
        .array(z.enum(langKeys as [string, ...string[]]))
        .min(1)
        .max(15),
      starter: z.record(z.string(), z.string().max(8000)).default({}),
      samples: z
        .array(Case.omit({ hidden: true }))
        .max(5)
        .default([]),
      cpu_seconds: z.number().min(1).max(10).default(2),
      memory_mb: z.number().min(16).max(512).default(128),
    }),
    key: z.object({
      tests: z.array(Case).max(30).default([]),
      compare: z.enum(["trim", "exact", "tokens"]).default("trim"),
      rubric: Rubric.default([]),
    }),
  },
  whiteboard: {
    content: z.object({ prompt: str(4000) }),
    key: z.object({ rubric: Rubric.min(1) }),
  },
  figma_link: {
    content: z.object({ prompt: str(4000) }),
    key: z.object({ rubric: Rubric.min(1) }),
  },
  file_upload: {
    content: z.object({
      prompt: str(4000),
      accept: z.array(str(10)).max(12).default([]),
      max_mb: z.number().min(1).max(10).default(5),
    }),
    key: z.object({}).passthrough(),
  },
  video_answer: {
    content: z.object({
      prompt: str(2000),
      max_seconds: z.number().int().min(10).max(300).default(120),
    }),
    key: z.object({ rubric: Rubric.default([]) }),
  },
  audio_answer: {
    content: z.object({
      prompt: str(2000),
      max_seconds: z.number().int().min(10).max(300).default(90),
    }),
    key: z.object({ rubric: Rubric.default([]) }),
  },
  take_home: {
    content: z.object({
      prompt: str(6000),
      deliverable: z.enum(["file", "link", "both"]).default("both"),
      max_mb: z.number().min(1).max(10).default(10),
    }),
    key: z.object({ rubric: Rubric.min(1) }),
  },
};

export const QuestionInput = z.object({
  type: z.enum(QUESTION_TYPES),
  title: str(200),
  tags: z.array(str(40)).max(12).default([]),
  difficulty: z.enum(DIFFICULTIES).default("medium"),
  content: z.record(z.string(), z.unknown()),
  answer_key: z.record(z.string(), z.unknown()).default({}),
  job_id: z.string().uuid().optional(),
});
export type QuestionInput = z.input<typeof QuestionInput>;

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "")
    .slice(0, 30) || "r";

/** Validates content and key for the type, fills defaults and checks that the key matches the content. */
export function validateQuestion(type: QuestionType, rawContent: unknown, rawKey: unknown) {
  const def = CONTENT[type];
  const c = def.content.safeParse(rawContent);
  if (!c.success)
    throw E.invalid(
      `The question content is not valid: ${c.error.issues[0]?.message ?? "check the fields"}`,
      c.error.issues,
    );
  const k = def.key.safeParse(rawKey ?? {});
  if (!k.success)
    throw E.invalid(
      `The answer key is not valid: ${k.error.issues[0]?.message ?? "check the fields"}`,
      k.error.issues,
    );
  const content = c.data as Record<string, any>;
  const key = k.data as Record<string, any>;
  if (type === "mcq_single" || type === "mcq_multiple") {
    const ids = new Set<string>((content.options as { id: string }[]).map((o) => o.id));
    if (ids.size !== content.options.length) throw E.invalid("Option ids must be different");
    if (!(key.correct as string[]).every((x) => ids.has(x)))
      throw E.invalid("The correct answer must be one of the options");
  }
  if (type === "situational") {
    const ids = new Set<string>((content.options as { id: string }[]).map((o) => o.id));
    if (ids.size !== content.options.length) throw E.invalid("Option ids must be different");
    const scores = key.scores as Record<string, number>;
    if (Object.keys(scores).some((k) => !ids.has(k)) || [...ids].some((i) => !(i in scores)))
      throw E.invalid("Give every response a score from 0 to 100");
    if (!Object.values(scores).some((v) => v === 100))
      throw E.invalid("One response should earn 100 percent");
  }
  if (type === "coding") {
    const total = (content.samples?.length ?? 0) + (key.tests?.length ?? 0);
    if (total < 1) throw E.invalid("Add at least one sample or hidden test case");
    for (const l of Object.keys(content.starter ?? {}))
      if (!content.languages.includes(l))
        throw E.invalid(`Starter code for ${l} but ${l} is not allowed`);
  }
  if (Array.isArray(key.rubric))
    key.rubric = (key.rubric as { key?: string; label: string }[]).map((r, i) => ({
      ...r,
      key: r.key ?? `${slug(r.label)}_${i + 1}`,
    }));
  return { content, key };
}

/** What a candidate may see of a question version: content only, options in the candidate's order. Never the key. */
export function candidateContent(
  type: QuestionType,
  content: Record<string, unknown>,
  optionOrder?: string[],
) {
  const c = { ...content } as Record<string, any>;
  if (type === "mcq_single" || type === "mcq_multiple" || type === "situational") {
    const byId = new Map<string, { id: string; text: string }>(
      (c.options as { id: string; text: string }[]).map((o) => [o.id, o]),
    );
    const order = optionOrder?.length ? optionOrder : [...byId.keys()];
    c.options = order.map((id) => byId.get(id)).filter(Boolean);
  }
  return c;
}

function view(q: typeof questionBank.$inferSelect, withKey: boolean) {
  return {
    id: q.id,
    type: q.type as QuestionType,
    title: q.title,
    tags: q.tags as string[],
    difficulty: q.difficulty,
    version: q.version,
    status: q.status,
    ai_drafted: q.aiDrafted,
    approved_at: q.approvedAt?.toISOString() ?? null,
    job_id: q.jobId,
    content: q.content as Record<string, unknown>,
    ...(withKey ? { answer_key: q.answerKey as Record<string, unknown> } : {}),
    updated_at: q.updatedAt.toISOString(),
  };
}
export type QuestionView = ReturnType<typeof view>;

function needBank(actor: Actor, write: boolean) {
  need(actor, write ? "jobs.manage" : "assessments.view");
  if (
    !write &&
    !actor.roles.some((r) =>
      ["magnet_admin", "recruiter", "hiring_manager", "coordinator", "viewer"].includes(r),
    )
  )
    throw E.forbidden();
}

export async function createQuestion(
  actor: Actor,
  raw: QuestionInput,
  opts: { dryRun?: boolean; draft?: boolean } = {},
) {
  needBank(actor, true);
  const input = QuestionInput.parse(raw);
  const { content, key } = validateQuestion(input.type, input.content, input.answer_key);
  if (opts.dryRun)
    return {
      dry_run: true,
      valid: true,
      would_create: { type: input.type, title: input.title, tags: input.tags },
    };
  const [row] = await actor.db
    .insert(questionBank)
    .values({
      workspaceId: actor.workspaceId,
      type: input.type,
      title: input.title,
      tags: input.tags.map((t) => t.toLowerCase()),
      difficulty: input.difficulty,
      content,
      answerKey: key,
      status: opts.draft ? "draft" : "active",
      aiDrafted: !!opts.draft,
      jobId: input.job_id ?? null,
      createdBy: actor.userId,
    })
    .returning();
  await actor.db.insert(questionVersions).values({
    questionId: row.id,
    version: 1,
    title: row.title,
    type: row.type,
    content,
    answerKey: key,
    createdBy: actor.userId,
  });
  await audit(actor, "assessment.question_created", "question", row.id, undefined, {
    type: row.type,
    title: row.title,
  });
  return view(row, true);
}

export const QuestionPatch = z.object({
  title: str(200).optional(),
  tags: z.array(str(40)).max(12).optional(),
  difficulty: z.enum(DIFFICULTIES).optional(),
  content: z.record(z.string(), z.unknown()).optional(),
  answer_key: z.record(z.string(), z.unknown()).optional(),
  status: z.enum(["active", "archived"]).optional(),
});

async function load(actor: Actor, id: string) {
  const [q] = await actor.db
    .select()
    .from(questionBank)
    .where(
      and(
        eq(questionBank.id, uuidOr404(id, "question")),
        eq(questionBank.workspaceId, actor.workspaceId),
      ),
    );
  if (!q) throw E.notFound("No such question");
  return q;
}

export async function getQuestion(actor: Actor, id: string) {
  needBank(actor, false);
  const q = await load(actor, id);
  const versions = await actor.db
    .select({
      version: questionVersions.version,
      title: questionVersions.title,
      created_at: questionVersions.createdAt,
    })
    .from(questionVersions)
    .where(eq(questionVersions.questionId, q.id))
    .orderBy(desc(questionVersions.version));
  const canKey = actor.roles.some((r) =>
    ["magnet_admin", "recruiter", "hiring_manager"].includes(r),
  );
  return { ...view(q, canKey), versions };
}

export async function updateQuestion(
  actor: Actor,
  id: string,
  raw: z.input<typeof QuestionPatch>,
  opts: { dryRun?: boolean } = {},
) {
  needBank(actor, true);
  const p = QuestionPatch.parse(raw);
  const q = await load(actor, id);
  if (p.status !== undefined && q.status === "draft")
    throw E.conflict(
      "An AI drafted question is approved by a person in the Magnet web app; its status cannot be changed here",
    );
  const contentChanged = p.content !== undefined || p.answer_key !== undefined;
  const next = contentChanged
    ? validateQuestion(q.type as QuestionType, p.content ?? q.content, p.answer_key ?? q.answerKey)
    : null;
  if (opts.dryRun)
    return { dry_run: true, valid: true, new_version: contentChanged ? q.version + 1 : q.version };
  const version = contentChanged ? q.version + 1 : q.version;
  const [row] = await actor.db
    .update(questionBank)
    .set({
      ...(p.title ? { title: p.title } : {}),
      ...(p.tags ? { tags: p.tags.map((t) => t.toLowerCase()) } : {}),
      ...(p.difficulty ? { difficulty: p.difficulty } : {}),
      ...(p.status ? { status: p.status } : {}),
      ...(next ? { content: next.content, answerKey: next.key, version } : {}),
    })
    .where(eq(questionBank.id, q.id))
    .returning();
  if (next)
    await actor.db.insert(questionVersions).values({
      questionId: q.id,
      version,
      title: row.title,
      type: row.type,
      content: next.content,
      answerKey: next.key,
      createdBy: actor.userId,
    });
  await audit(
    actor,
    "assessment.question_updated",
    "question",
    q.id,
    { version: q.version },
    { version, fields: Object.keys(p) },
  );
  return view(row, true);
}

/** A person approves an AI draft (web session only, like AI rubrics); it then becomes usable in tests. */
export async function approveQuestion(
  actor: Actor,
  id: string,
  opts: { viaSession: boolean; dryRun?: boolean },
) {
  needBank(actor, true);
  const q = await load(actor, id);
  if (q.status !== "draft") throw E.conflict("Only a draft needs approval");
  if (!opts.viaSession)
    throw E.forbidden("AI drafted questions are approved in the Magnet web app by a person");
  if (opts.dryRun) return { dry_run: true, would: `approve "${q.title}"` };
  const [row] = await actor.db
    .update(questionBank)
    .set({ status: "active", approvedBy: actor.userId, approvedAt: new Date() })
    .where(eq(questionBank.id, q.id))
    .returning();
  await audit(
    actor,
    "assessment.question_approved",
    "question",
    q.id,
    { status: "draft" },
    { status: "active", ai_drafted: q.aiDrafted },
  );
  return view(row, true);
}

export interface QuestionFilter {
  q?: string;
  type?: string;
  tag?: string;
  difficulty?: string;
  status?: string;
  limit?: number;
  offset?: number;
}
export async function listQuestions(actor: Actor, f: QuestionFilter = {}) {
  needBank(actor, false);
  const conds = [eq(questionBank.workspaceId, actor.workspaceId)];
  conds.push(eq(questionBank.status, f.status ?? "active"));
  if (f.type) conds.push(eq(questionBank.type, f.type));
  if (f.difficulty) conds.push(eq(questionBank.difficulty, f.difficulty));
  if (f.tag)
    conds.push(sql`${questionBank.tags} @> ${JSON.stringify([f.tag.toLowerCase()])}::jsonb`);
  if (f.q) conds.push(ilike(questionBank.title, `%${f.q.replace(/[%_]/g, "")}%`));
  const rows = await actor.db
    .select()
    .from(questionBank)
    .where(and(...conds))
    .orderBy(desc(questionBank.updatedAt))
    .limit(Math.min(f.limit ?? 50, 200))
    .offset(f.offset ?? 0);
  const [{ n }] = await actor.db
    .select({ n: sql<number>`count(*)::int` })
    .from(questionBank)
    .where(and(...conds));
  const tagRows = await actor.db.execute<{ tag: string; n: number }>(
    sql`select t as tag, count(*)::int as n from question_bank, jsonb_array_elements_text(tags) t where workspace_id = ${actor.workspaceId} and status = 'active' group by t order by n desc limit 60`,
  );
  return { data: rows.map((r) => view(r, false)), total: n, tags: [...tagRows] };
}

// ---------- CSV import ----------
/** Small RFC 4180 reader: quotes, doubled quotes, commas and newlines inside quotes. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let q = false;
  const t = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (q) {
      if (ch === '"') {
        if (t[i + 1] === '"') {
          cell += '"';
          i++;
        } else q = false;
      } else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && t[i + 1] === "\n") i++;
      row.push(cell);
      cell = "";
      if (row.some((c) => c.trim() !== "")) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== "")) rows.push(row);
  return rows;
}

/** A spreadsheet cell that starts with = + - @ is kept as text; we never evaluate cells, and exports prefix them (see csvSafe). */
const split = (s: string) =>
  s
    .split("|")
    .map((x) => x.trim())
    .filter(Boolean);

export interface CsvRowResult {
  row: number;
  ok: boolean;
  error?: string;
  title?: string;
}
/**
 * Columns: type, title, prompt, options (a|b|c|d), correct (letters like A or A|C, or the option text), tags (a|b), difficulty,
 * accepted (short answers, a|b), rubric (label:points|label:points), passage, seconds, min_wpm, min_accuracy. Extra columns are ignored.
 */
export async function importQuestionsCsv(
  actor: Actor,
  csv: string,
  opts: { dryRun?: boolean } = {},
) {
  needBank(actor, true);
  const rows = parseCsv(csv);
  if (rows.length < 2) throw E.invalid("The file needs a header row and at least one question");
  if (rows.length > 501) throw E.invalid("Import up to 500 questions at a time");
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const col = (r: string[], name: string) => (r[head.indexOf(name)] ?? "").trim();
  if (!head.includes("type") || !head.includes("title"))
    throw E.invalid("The header needs at least the columns type and title");
  const results: CsvRowResult[] = [];
  let created = 0;
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const rowNo = i + 1;
    try {
      const type = col(r, "type") as QuestionType;
      if (!(QUESTION_TYPES as readonly string[]).includes(type))
        throw new Error(`Unknown type "${col(r, "type")}"`);
      const title = col(r, "title");
      const prompt = col(r, "prompt") || title;
      const tags = split(col(r, "tags"));
      const difficulty = (col(r, "difficulty") || "medium").toLowerCase();
      let content: Record<string, unknown> = { prompt };
      let key: Record<string, unknown> = {};
      if (type === "mcq_single" || type === "mcq_multiple") {
        const texts = split(col(r, "options"));
        const options = texts.map((text, n) => ({ id: String.fromCharCode(97 + n), text }));
        const ans = split(col(r, "correct")).map((c) => {
          const letter = c.toLowerCase();
          if (/^[a-h]$/.test(letter) && options.some((o) => o.id === letter)) return letter;
          const hit = options.find((o) => o.text.toLowerCase() === c.toLowerCase());
          if (!hit) throw new Error(`Correct answer "${c}" is not one of the options`);
          return hit.id;
        });
        content = { prompt, options };
        key = { correct: ans };
      } else if (type === "situational") {
        const texts = split(col(r, "options"));
        const options = texts.map((text, n) => ({ id: String.fromCharCode(97 + n), text }));
        const shares = split(col(r, "scores")).map(Number);
        if (shares.length !== options.length || shares.some((x) => !Number.isFinite(x)))
          throw new Error("scores needs one number from 0 to 100 for each option, like 100|50|0");
        content = { scenario: prompt, prompt: "What would you do?", options };
        key = { scores: Object.fromEntries(options.map((o, n) => [o.id, shares[n]])) };
      } else if (type === "short_answer") {
        content = { prompt };
        key = { accepted: split(col(r, "accepted")) };
      } else if (type === "typing") {
        content = {
          passage: col(r, "passage") || prompt,
          seconds: Number(col(r, "seconds")) || 60,
        };
        key = {
          min_wpm: Number(col(r, "min_wpm")) || 30,
          min_accuracy: Number(col(r, "min_accuracy")) || 90,
        };
      } else if (
        ["long_answer", "case_study", "whiteboard", "figma_link", "take_home"].includes(type)
      ) {
        content = { prompt };
        key = {
          rubric: split(col(r, "rubric")).map((x) => {
            const [label, pts] = x.split(":");
            return { label: label.trim(), points: Number(pts) || 5, description: "" };
          }),
        };
      } else
        throw new Error(
          `Import ${type} questions in the web app (they need more than a spreadsheet row)`,
        );
      const res = await createQuestion(
        actor,
        { type, title, tags, difficulty: difficulty as "easy", content, answer_key: key },
        { dryRun: true },
      );
      void res;
      if (!opts.dryRun) {
        await createQuestion(actor, {
          type,
          title,
          tags,
          difficulty: difficulty as "easy",
          content,
          answer_key: key,
        });
        created++;
      }
      results.push({ row: rowNo, ok: true, title });
    } catch (e) {
      results.push({
        row: rowNo,
        ok: false,
        error: e instanceof Error ? e.message : "Could not read this row",
      });
    }
  }
  const bad = results.filter((r) => !r.ok).length;
  if (!opts.dryRun && created)
    await fire(actor, "assessment.questions_imported", { count: created });
  return {
    dry_run: !!opts.dryRun,
    rows: results.length,
    ok: results.length - bad,
    errors: bad,
    created,
    results,
  };
}

const cell = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;

/**
 * Export the bank (the filter of listQuestions, up to 1000) as JSON (every type, round trips through importQuestionsJson) or CSV
 * (the types the spreadsheet import reads: choice, situational, short, long, typing). Needs the key permission, so it is audited.
 */
export async function exportQuestions(
  actor: Actor,
  f: Omit<QuestionFilter, "limit" | "offset"> = {},
  format: "json" | "csv" = "json",
) {
  needBank(actor, true);
  const conds = [
    eq(questionBank.workspaceId, actor.workspaceId),
    eq(questionBank.status, f.status ?? "active"),
  ];
  if (f.type) conds.push(eq(questionBank.type, f.type));
  if (f.difficulty) conds.push(eq(questionBank.difficulty, f.difficulty));
  if (f.tag)
    conds.push(sql`${questionBank.tags} @> ${JSON.stringify([f.tag.toLowerCase()])}::jsonb`);
  const rows = await actor.db
    .select()
    .from(questionBank)
    .where(and(...conds))
    .orderBy(desc(questionBank.updatedAt))
    .limit(1000);
  await audit(
    actor,
    "assessment.questions_exported",
    "question_bank",
    actor.workspaceId,
    undefined,
    {
      count: rows.length,
      format,
    },
  );
  if (format === "json")
    return {
      format,
      count: rows.length,
      questions: rows.map((q) => ({
        type: q.type,
        title: q.title,
        tags: q.tags,
        difficulty: q.difficulty,
        content: q.content,
        answer_key: q.answerKey,
      })),
    };
  const head = [
    "type",
    "title",
    "prompt",
    "options",
    "correct",
    "scores",
    "accepted",
    "rubric",
    "passage",
    "seconds",
    "min_wpm",
    "min_accuracy",
    "tags",
    "difficulty",
  ];
  const lines = [head.join(",")];
  let skipped = 0;
  for (const q of rows) {
    const c = q.content as any;
    const k = q.answerKey as any;
    const o: Record<string, string> = {
      type: q.type,
      title: q.title,
      tags: (q.tags as string[]).join("|"),
      difficulty: q.difficulty,
    };
    if (q.type === "mcq_single" || q.type === "mcq_multiple") {
      o.prompt = c.prompt;
      o.options = c.options.map((x: any) => x.text).join("|");
      o.correct = (k.correct as string[])
        .map((id) => c.options.find((x: any) => x.id === id)?.text ?? id)
        .join("|");
    } else if (q.type === "situational") {
      o.prompt = c.scenario;
      o.options = c.options.map((x: any) => x.text).join("|");
      o.scores = c.options.map((x: any) => k.scores?.[x.id] ?? 0).join("|");
    } else if (q.type === "short_answer") {
      o.prompt = c.prompt;
      o.accepted = (k.accepted ?? []).join("|");
    } else if (q.type === "typing") {
      o.passage = c.passage;
      o.seconds = String(c.seconds);
      o.min_wpm = String(k.min_wpm);
      o.min_accuracy = String(k.min_accuracy);
    } else if (
      ["long_answer", "case_study", "whiteboard", "figma_link", "take_home"].includes(q.type)
    ) {
      o.prompt = c.prompt;
      o.rubric = (k.rubric ?? []).map((r: any) => `${r.label}:${r.points}`).join("|");
    } else {
      skipped++;
      continue;
    }
    lines.push(head.map((h) => cell(o[h])).join(","));
  }
  return { format, count: lines.length - 1, skipped, csv: lines.join("\n") + "\n" };
}

export const JsonImport = z.object({
  questions: z.array(QuestionInput).min(1).max(500),
});

/** Import the JSON produced by exportQuestions (all types, including coding). Each row is validated; bad rows are reported, good ones saved. */
export async function importQuestionsJson(
  actor: Actor,
  raw: z.input<typeof JsonImport>,
  opts: { dryRun?: boolean } = {},
) {
  needBank(actor, true);
  const { questions } = JsonImport.parse(raw);
  const results: CsvRowResult[] = [];
  let created = 0;
  for (const [i, q] of questions.entries()) {
    try {
      await createQuestion(actor, q, { dryRun: true });
      if (!opts.dryRun) {
        await createQuestion(actor, q);
        created++;
      }
      results.push({ row: i + 1, ok: true, title: q.title });
    } catch (e) {
      results.push({
        row: i + 1,
        ok: false,
        error: e instanceof Error ? e.message : "Could not read this question",
      });
    }
  }
  if (created) await fire(actor, "assessment.questions_imported", { count: created });
  const bad = results.filter((r) => !r.ok).length;
  return {
    dry_run: !!opts.dryRun,
    rows: results.length,
    ok: results.length - bad,
    errors: bad,
    created,
    results,
  };
}

/** Versions the attempt needs, keyed `${questionId}:${version}`. */
export async function loadVersions(
  db: Actor["db"],
  pairs: { questionId: string; version: number }[],
) {
  const ids = [...new Set(pairs.map((p) => p.questionId))];
  if (!ids.length) return new Map<string, typeof questionVersions.$inferSelect>();
  const rows = await db
    .select()
    .from(questionVersions)
    .where(inArray(questionVersions.questionId, ids));
  return new Map(rows.map((r) => [`${r.questionId}:${r.version}`, r]));
}
