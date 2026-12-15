/**
 * AI for Magnet Forms (plan 7.4). Three helpers, all behind the AI gateway (mock AI when no key is set):
 *   describe a form  -> a full draft that is validated against the form schema and saved as a DRAFT that a person must review before it can go live
 *   knock-out ideas   -> suggestions from the job; nothing is saved until a person adds a question
 *   summary of open answers -> themes and sentiment; answers go to the model only inside data blocks
 * The model never publishes, rejects or contacts anyone.
 */
import { and, desc, eq } from "drizzle-orm";
import { runTask } from "../ai/gateway";
import { E, audit, fire, need, uuidOr404, type Actor } from "../ats/ctx";
import { loadJob } from "../ats/jobs";
import { formResponses, formVersions } from "../db/schema";
import { activeRubricRow } from "../screening/score";
import { rowToRubric } from "../screening/rubric";
import { createForm } from "./service";
import { loadForm, readDefinition } from "./common";
import { readAnswers } from "./public";
import { allQuestions, cleanText } from "@/lib/forms/logic";
import {
  FormDefinitionSchema,
  OPEN_TEXT_TYPES,
  type FormDefinition,
  type Question,
} from "@/lib/forms/types";
import type { FormDraftOutput } from "./prompts";

const ctxOf = (a: Actor) => ({
  db: a.db,
  workspaceId: a.workspaceId,
  userId: a.userId ?? undefined,
});
const modelInfo = (meta: {
  providerLabel: string;
  model: string;
  promptVersion: string;
  mock: boolean;
}) => ({
  provider: meta.providerLabel,
  model: meta.model,
  prompt_version: meta.promptVersion,
  mock: meta.mock,
});

/** Turns the model's plain draft into a real, valid definition: ids, option ids, the consent text, an ending. Anything off is dropped. */
export function draftToDefinition(d: FormDraftOutput): FormDefinition {
  const questions: Question[] = [];
  const used = new Set<string>();
  let n = 0;
  for (const x of d.questions.slice(0, 40)) {
    const title = cleanText(x.title, 300).replace(/\s+/g, " ");
    if (!title) continue;
    const id = `q${++n}`;
    used.add(id);
    const base = { id, type: x.type, title, required: !!x.required, jumps: [] } as Question;
    if (x.description) base.description = cleanText(x.description, 500);
    if (["multiple_choice", "dropdown"].includes(x.type)) {
      const labels = x.options
        .map((o) => cleanText(o, 120))
        .filter(Boolean)
        .slice(0, 12);
      if (labels.length < 2) continue;
      base.options = labels.map((label, i) => ({ id: `o${i + 1}`, label }));
    }
    if (x.type === "legal") {
      base.consent = {
        purpose: x.consentPurpose ?? "processing",
        text:
          cleanText(x.description ?? title, 800) ||
          "I agree that my answers are kept to consider me.",
      };
      base.description = undefined;
    }
    if (x.type === "opinion_scale" || x.type === "rating") base.steps = 5;
    if (x.type === "file_upload") {
      base.maxMb = 10;
      base.maxFiles = 1;
    }
    if (x.fills) base.mapsTo = x.fills;
    questions.push(base);
  }
  if (!questions.length)
    throw E.invalid(
      "The AI draft had no usable questions. Try describing the form in more detail.",
    );
  const parsed = FormDefinitionSchema.parse({
    title: cleanText(d.title, 150) || "New form",
    welcome: {
      enabled: true,
      title: cleanText(d.title, 150) || "Welcome",
      message: cleanText(d.welcomeMessage, 500),
      buttonLabel: "Start",
    },
    questions,
    endings: [
      {
        id: "thanks",
        title: cleanText(d.endingTitle, 150) || "Thank you",
        message: cleanText(d.endingMessage, 500),
        kind: "normal",
      },
    ],
  });
  return parsed;
}

export async function aiDraftForm(
  actor: Actor,
  input: { description: string; job_id?: string; name?: string },
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "forms.manage");
  need(actor, "ai.use");
  const job = input.job_id ? await loadJob(actor, input.job_id) : null;
  if (opts.dryRun)
    return {
      dry_run: true,
      would: `ask the AI to draft a form from your description${job ? ` for "${job.title}"` : ""}; it is saved as a draft that a person must review`,
    };
  const { output, meta } = await runTask(ctxOf(actor), "form_draft", {
    description: input.description,
    jobTitle: job?.title ?? "",
  });
  const def = draftToDefinition(output);
  const created = (await createForm(
    actor,
    {
      name: (input.name ?? def.title).slice(0, 120),
      definition: def as unknown as Record<string, unknown>,
      job_id: job?.id ?? null,
    },
    { aiDrafted: true },
  )) as { id: string };
  await audit(actor, "forms.ai_drafted", "form", created.id, undefined, {
    model: meta.model,
    mock: meta.mock,
    questions: def.questions.length,
  });
  await fire(actor, "form.ai_drafted", { form_id: created.id });
  return {
    form: created,
    model: modelInfo(meta),
    note: "Drafted by AI. Read every question, then confirm the review in the web app before publishing.",
  };
}

export async function aiKnockouts(
  actor: Actor,
  input: { job_id: string; count?: number; form_id?: string },
) {
  need(actor, "forms.manage");
  need(actor, "ai.use");
  const job = await loadJob(actor, input.job_id);
  const row = await activeRubricRow(actor.db, job.id);
  const criteria = row
    ? rowToRubric(row).criteria.map((c) => ({ label: c.label, description: c.description ?? "" }))
    : [];
  const jobQs = (Array.isArray(job.screeningQuestions) ? job.screeningQuestions : []) as {
    question?: string;
  }[];
  let existing = jobQs.map((q) => String(q.question ?? "")).filter(Boolean);
  if (input.form_id) {
    const f = await loadForm(actor.db, actor.workspaceId, uuidOr404(input.form_id, "form"));
    const [d] = await actor.db
      .select()
      .from(formVersions)
      .where(
        and(
          eq(formVersions.formId, f.id),
          eq(formVersions.variant, "A"),
          eq(formVersions.status, "draft"),
        ),
      );
    if (d)
      existing = [...existing, ...allQuestions(readDefinition(d.definition)).map((q) => q.title)];
  }
  const { output, meta } = await runTask(ctxOf(actor), "form_knockouts", {
    jobTitle: job.title,
    criteria,
    existing,
    count: input.count ?? 4,
  });
  await audit(actor, "forms.ai_knockouts", "job", job.id, undefined, {
    suggestions: output.suggestions.length,
    mock: meta.mock,
  });
  return {
    suggestions: output.suggestions.map((s, i) => ({
      ...s,
      /** ready to paste into a form: the question with its knock-out rule, which only flags for a person */
      question_json: {
        id: `ko${i + 1}`,
        type:
          s.type === "multiple_choice" && s.options.length >= 2
            ? "multiple_choice"
            : s.type === "number"
              ? "number"
              : "yes_no",
        title: s.question,
        required: true,
        jumps: [],
        ...(s.type === "multiple_choice" && s.options.length >= 2
          ? { options: s.options.map((label, n) => ({ id: `o${n + 1}`, label })) }
          : {}),
        knockout:
          s.type === "number"
            ? { op: "gte", value: Number(s.passes) || 0, note: s.reason.slice(0, 200) }
            : {
                op: "equals",
                value:
                  s.type === "multiple_choice"
                    ? s.options.findIndex((o) => o.toLowerCase() === s.passes.toLowerCase()) >= 0
                      ? `o${s.options.findIndex((o) => o.toLowerCase() === s.passes.toLowerCase()) + 1}`
                      : "o1"
                    : s.passes.toLowerCase().startsWith("y")
                      ? "yes"
                      : "no",
                note: s.reason.slice(0, 200),
              },
      },
    })),
    model: modelInfo(meta),
    note: "A knock-out only flags an application for a person. Nobody is rejected.",
  };
}

export async function aiSummary(actor: Actor, formId: string, questionId: string) {
  need(actor, "forms.responses");
  need(actor, "ai.use");
  const f = await loadForm(actor.db, actor.workspaceId, uuidOr404(formId, "form"));
  const rows = await actor.db
    .select()
    .from(formResponses)
    .where(and(eq(formResponses.formId, f.id), eq(formResponses.status, "completed")))
    .orderBy(desc(formResponses.completedAt))
    .limit(300);
  let title = "";
  const answers: { id: string; text: string }[] = [];
  const defs = new Map<string, FormDefinition>();
  for (const r of rows) {
    if (!defs.has(r.versionId)) {
      const [v] = await actor.db
        .select()
        .from(formVersions)
        .where(eq(formVersions.id, r.versionId));
      defs.set(r.versionId, readDefinition(v.definition));
    }
    const q = allQuestions(defs.get(r.versionId)!).find((x) => x.id === questionId);
    if (!q) continue;
    if (!OPEN_TEXT_TYPES.includes(q.type)) throw E.invalid("Only text questions can be summarised");
    title = q.title;
    const v = readAnswers(r)[q.id];
    if (typeof v === "string" && v.trim())
      answers.push({ id: r.id.replace(/-/g, "").slice(-6), text: v });
  }
  if (!title) throw E.notFound("No such question");
  if (!answers.length)
    return {
      summary: "No answers yet.",
      themes: [],
      sentiment: { positive: 0, neutral: 0, negative: 0 },
      answers: 0,
    };
  const { output, meta } = await runTask(ctxOf(actor), "form_summary", {
    formTitle: f.name,
    question: title,
    answers,
  });
  await audit(actor, "forms.ai_summary", "form", f.id, undefined, {
    question: questionId,
    answers: answers.length,
    mock: meta.mock,
  });
  const ids = new Set(answers.map((a) => a.id));
  return {
    ...output,
    themes: output.themes.map((t) => ({
      ...t,
      exampleIds: t.exampleIds.filter((x) => ids.has(x)),
    })),
    answers: answers.length,
    model: modelInfo(meta),
  };
}
