/**
 * Message templates: merge fields, languages, an approval state, AI rewrite and translate (suggestions only, a person saves). Only an approved
 * template can be used by a sequence or a bulk send. Editing an approved template sends it back to draft, so what was approved is what goes out.
 */
import { and, asc, eq, ilike, or } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client";
import { applications, candidates, commsTemplates, jobs, users } from "../db/schema";
import { runTask } from "../ai/gateway";
import { E, audit, fire, need, uuidOr404, type Actor } from "../ats/ctx";
import { getDefinition } from "../connectors/registry";
import "../connectors/definitions";
import { CHANNELS, type Channel } from "./common";
import { COMMS_LANGUAGES } from "./prompts";
import { appUrl } from "../env";

const ROOTS = [
  "candidate",
  "job",
  "company",
  "recruiter",
  "application",
  "interview",
  "link",
  "custom",
] as const;
const VAR = /\{\{\s*([a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+)\s*(?:\|\s*default:\s*"([^"]*)")?\s*\}\}/g;

export interface MergeField {
  name: string;
  default?: string;
}
/** Merge fields in order of first appearance. */
export function extractFields(...texts: (string | null | undefined)[]): MergeField[] {
  const out: MergeField[] = [];
  const seen = new Set<string>();
  for (const t of texts)
    for (const m of (t ?? "").matchAll(VAR)) {
      if (seen.has(m[1])) continue;
      seen.add(m[1]);
      out.push({ name: m[1], default: m[2] });
    }
  return out;
}
export function unknownFields(fields: MergeField[]): string[] {
  return fields
    .filter((f) => !(ROOTS as readonly string[]).includes(f.name.split(".")[0]))
    .map((f) => f.name);
}

export function renderText(
  text: string,
  vars: Record<string, string | undefined>,
): { text: string; missing: string[] } {
  const missing: string[] = [];
  const out = text.replace(VAR, (_m, name: string, dflt?: string) => {
    const v = vars[name];
    if (v != null && v !== "") return v;
    if (dflt != null) return dflt;
    missing.push(name);
    return "";
  });
  return { text: out, missing: [...new Set(missing)] };
}

export interface RenderContext {
  candidateId: string;
  applicationId?: string | null;
  userId?: string | null;
  extra?: Record<string, string>;
}
/** The values a template can use, from the candidate, the job and the person sending. Nothing sensitive (no pay, no scores). */
export async function buildVars(
  db: Db,
  workspaceId: string,
  c: RenderContext,
): Promise<Record<string, string>> {
  const [cand] = await db
    .select({ id: candidates.id, fullName: candidates.fullName })
    .from(candidates)
    .where(and(eq(candidates.id, c.candidateId), eq(candidates.workspaceId, workspaceId)));
  const vars: Record<string, string> = {
    "company.name": "the company",
    "link.careers": `${appUrl()}/careers`,
  };
  if (cand) {
    vars["candidate.full_name"] = cand.fullName;
    vars["candidate.first_name"] = cand.fullName.split(" ")[0] ?? cand.fullName;
  }
  if (c.applicationId) {
    const [row] = await db
      .select({ title: jobs.title, stageId: applications.stageId })
      .from(applications)
      .innerJoin(jobs, eq(jobs.id, applications.jobId))
      .where(and(eq(applications.id, c.applicationId), eq(applications.workspaceId, workspaceId)));
    if (row) vars["job.title"] = row.title;
  }
  if (c.userId) {
    const [u] = await db
      .select({ name: users.name, email: users.email })
      .from(users)
      .where(eq(users.id, c.userId));
    if (u) {
      vars["recruiter.name"] = u.name;
      vars["recruiter.email"] = u.email;
    }
  }
  for (const [k, v] of Object.entries(c.extra ?? {}))
    vars[k.startsWith("custom.") ? k : `custom.${k}`] = v;
  return vars;
}

const Key = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]{1,59}$/, "Use lower case letters, digits, dash or underscore");
export const TemplateInput = z.object({
  key: Key,
  name: z.string().trim().min(2).max(120),
  channel: z.enum(CHANNELS),
  language: z.string().min(2).max(12).default("en"),
  category: z.enum(["utility", "marketing", "authentication"]).default("utility"),
  subject: z.string().trim().max(300).nullish(),
  body: z.string().trim().min(1).max(4000),
  ai_drafted: z.boolean().optional(),
});
export type TemplateInput = z.infer<typeof TemplateInput>;
export const TemplatePatch = TemplateInput.omit({ key: true, channel: true }).partial();

type Row = typeof commsTemplates.$inferSelect;
export const templateView = (t: Row) => ({
  id: t.id,
  key: t.key,
  name: t.name,
  channel: t.channel,
  language: t.language,
  category: t.category,
  subject: t.subject,
  body: t.body,
  variables: t.variables,
  status: t.status,
  provider: t.provider,
  provider_template_id: t.providerTemplateId,
  rejection_reason: t.rejectionReason,
  version: t.version,
  ai_drafted: t.aiDrafted,
  approved_at: t.approvedAt?.toISOString() ?? null,
  updated_at: t.updatedAt.toISOString(),
});

function check(
  channel: Channel,
  language: string,
  subject: string | null | undefined,
  body: string,
) {
  if (!(COMMS_LANGUAGES as readonly string[]).includes(language))
    throw E.invalid(`Language "${language}" is not supported`);
  const fields = extractFields(subject, body);
  const bad = unknownFields(fields);
  if (bad.length)
    throw E.invalid(
      `Unknown merge field: ${bad.join(", ")}. Start with candidate, job, company, recruiter, application, interview, link or custom.`,
    );
  if (channel === "email" && !subject?.trim()) throw E.invalid("An email template needs a subject");
  if (channel === "sms" && body.length > 640)
    throw E.invalid("An SMS template is at most 640 characters");
  if (channel === "whatsapp" && body.length > 1024)
    throw E.invalid("A WhatsApp template is at most 1024 characters");
  return fields;
}

export async function loadTemplate(db: Db, workspaceId: string, id: string): Promise<Row> {
  uuidOr404(id, "template");
  const [t] = await db
    .select()
    .from(commsTemplates)
    .where(and(eq(commsTemplates.id, id), eq(commsTemplates.workspaceId, workspaceId)));
  if (!t) throw E.notFound("No such template");
  return t;
}

export async function listTemplates(
  actor: Actor,
  q: { channel?: string; status?: string; language?: string; search?: string } = {},
) {
  need(actor, "comms.view");
  const where = [eq(commsTemplates.workspaceId, actor.workspaceId)];
  if (q.channel) where.push(eq(commsTemplates.channel, q.channel));
  if (q.status) where.push(eq(commsTemplates.status, q.status));
  if (q.language) where.push(eq(commsTemplates.language, q.language));
  if (q.search)
    where.push(
      or(ilike(commsTemplates.name, `%${q.search}%`), ilike(commsTemplates.key, `%${q.search}%`))!,
    );
  const rows = await actor.db
    .select()
    .from(commsTemplates)
    .where(and(...where))
    .orderBy(asc(commsTemplates.name));
  return { templates: rows.map(templateView) };
}

export async function getTemplate(actor: Actor, id: string) {
  need(actor, "comms.view");
  return templateView(await loadTemplate(actor.db, actor.workspaceId, id));
}

export async function createTemplate(
  actor: Actor,
  input: TemplateInput,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "comms.manage");
  const fields = check(input.channel, input.language, input.subject, input.body);
  const view = { ...input, variables: fields.map((f) => f.name), status: "draft" };
  if (opts.dryRun) return { dry_run: true, would_create: view };
  try {
    const [row] = await actor.db
      .insert(commsTemplates)
      .values({
        workspaceId: actor.workspaceId,
        key: input.key,
        name: input.name,
        channel: input.channel,
        language: input.language,
        category: input.category,
        subject: input.channel === "email" ? (input.subject ?? null) : null,
        body: input.body,
        variables: fields.map((f) => f.name),
        aiDrafted: !!input.ai_drafted,
        createdBy: actor.userId,
      })
      .returning();
    await audit(actor, "comms.template_created", "comms_template", row.id, undefined, {
      key: row.key,
      channel: row.channel,
    });
    return templateView(row);
  } catch (e) {
    if (
      (e as { cause?: { code?: string } }).cause?.code === "23505" ||
      (e as { code?: string }).code === "23505"
    )
      throw E.conflict("A template with this key, channel and language already exists");
    throw e;
  }
}

export async function updateTemplate(
  actor: Actor,
  id: string,
  patch: z.infer<typeof TemplatePatch>,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "comms.manage");
  const cur = await loadTemplate(actor.db, actor.workspaceId, id);
  const body = patch.body ?? cur.body;
  const subject = patch.subject === undefined ? cur.subject : patch.subject;
  const language = patch.language ?? cur.language;
  const fields = check(cur.channel as Channel, language, subject, body);
  const changedText = body !== cur.body || (subject ?? null) !== (cur.subject ?? null);
  const resets = changedText && cur.status !== "draft";
  if (opts.dryRun)
    return {
      dry_run: true,
      status_after: resets ? "draft" : cur.status,
      note: resets
        ? "Editing the text sends it back to draft: it must be approved again"
        : undefined,
    };
  const [row] = await actor.db
    .update(commsTemplates)
    .set({
      name: patch.name ?? cur.name,
      language,
      category: patch.category ?? cur.category,
      subject: cur.channel === "email" ? subject : null,
      body,
      variables: fields.map((f) => f.name),
      version: changedText ? cur.version + 1 : cur.version,
      ...(resets
        ? { status: "draft", approvedBy: null, approvedAt: null, rejectionReason: null }
        : {}),
      ...(patch.ai_drafted !== undefined ? { aiDrafted: patch.ai_drafted } : {}),
    })
    .where(eq(commsTemplates.id, cur.id))
    .returning();
  await audit(
    actor,
    "comms.template_updated",
    "comms_template",
    row.id,
    { status: cur.status, version: cur.version },
    { status: row.status, version: row.version },
  );
  return templateView(row);
}

/** Ids the providers hand out: Meta numbers, Gupshup uuids, DLT numbers, template names. Letters, digits and . _ : - only, 3 to 100 characters. */
export const PROVIDER_TEMPLATE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{2,99}$/;
export const SubmitInput = z.object({
  provider: z
    .string()
    .regex(/^[a-z0-9_]{2,40}$/, "Use the provider's id, for example gupshup")
    .optional(),
  provider_template_id: z
    .string()
    .regex(PROVIDER_TEMPLATE_ID, "That does not look like a provider template id")
    .optional(),
});
/** draft -> pending. For WhatsApp and SMS the provider's template id (Meta template id, DLT template id) is recorded here or by the provider's status callback. */
export async function submitTemplate(
  actor: Actor,
  id: string,
  input: z.infer<typeof SubmitInput> = {},
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "comms.manage");
  const t = await loadTemplate(actor.db, actor.workspaceId, id);
  if (!["draft", "rejected", "paused"].includes(t.status))
    throw E.conflict(`This template is ${t.status}`);
  input = SubmitInput.parse(input);
  if (input.provider) {
    const def = getDefinition(input.provider);
    if (!def?.channels?.[t.channel as Channel])
      throw E.invalid(`${input.provider} is not a provider for ${t.channel}`);
  }
  if (opts.dryRun) return { dry_run: true, status_after: "pending" };
  const [row] = await actor.db
    .update(commsTemplates)
    .set({
      status: "pending",
      submittedBy: actor.userId,
      rejectionReason: null,
      provider: input.provider ?? t.provider,
      providerTemplateId: input.provider_template_id ?? t.providerTemplateId,
    })
    .where(eq(commsTemplates.id, t.id))
    .returning();
  await audit(actor, "comms.template_submitted", "comms_template", t.id, undefined, {
    provider: row.provider,
  });
  return templateView(row);
}

export async function approveTemplate(actor: Actor, id: string, opts: { dryRun?: boolean } = {}) {
  need(actor, "comms.manage");
  const t = await loadTemplate(actor.db, actor.workspaceId, id);
  if (t.status !== "pending") throw E.conflict("Submit the template for approval first");
  // four eyes: whoever wrote the template or sent it for approval cannot approve it
  if (actor.userId && (t.createdBy === actor.userId || t.submittedBy === actor.userId))
    throw E.forbidden(
      "A template is approved by someone other than the person who wrote or submitted it",
    );
  if (t.channel === "sms" && !t.providerTemplateId)
    throw E.conflict("An SMS template needs its DLT template id before it can be approved");
  if (t.channel === "whatsapp" && !t.providerTemplateId)
    throw E.conflict(
      "A WhatsApp template needs the provider's template id (from the provider's approval) before it can be approved",
    );
  if (opts.dryRun) return { dry_run: true, status_after: "approved" };
  const [row] = await actor.db
    .update(commsTemplates)
    .set({
      status: "approved",
      approvedBy: actor.userId,
      approvedAt: new Date(),
      rejectionReason: null,
    })
    .where(eq(commsTemplates.id, t.id))
    .returning();
  await audit(actor, "comms.template_approved", "comms_template", t.id);
  await fire(actor, "comms.template_approved", { template_id: t.id, channel: t.channel });
  return templateView(row);
}

export async function rejectTemplate(
  actor: Actor,
  id: string,
  reason: string,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "comms.manage");
  const t = await loadTemplate(actor.db, actor.workspaceId, id);
  if (!["pending", "approved"].includes(t.status)) throw E.conflict(`This template is ${t.status}`);
  if (opts.dryRun) return { dry_run: true, status_after: "rejected" };
  const [row] = await actor.db
    .update(commsTemplates)
    .set({
      status: "rejected",
      rejectionReason: reason.slice(0, 300),
      approvedBy: null,
      approvedAt: null,
    })
    .where(eq(commsTemplates.id, t.id))
    .returning();
  await audit(actor, "comms.template_rejected", "comms_template", t.id, undefined, { reason });
  return templateView(row);
}

/** The provider told us (webhook or sync) what happened to a template it reviewed. */
export async function applyProviderTemplateStatus(
  db: Db,
  workspaceId: string,
  provider: string,
  s: {
    providerTemplateId: string;
    status: "approved" | "rejected" | "pending" | "paused";
    reason?: string | null;
  },
) {
  const rows = await db
    .update(commsTemplates)
    .set({
      status: s.status,
      rejectionReason:
        s.status === "rejected" ? (s.reason ?? "Rejected by the provider").slice(0, 300) : null,
      provider,
      ...(s.status === "approved" ? { approvedAt: new Date() } : {}),
    })
    .where(
      and(
        eq(commsTemplates.workspaceId, workspaceId),
        eq(commsTemplates.providerTemplateId, s.providerTemplateId),
      ),
    )
    .returning({ id: commsTemplates.id });
  return rows.length;
}

export const RewriteRequest = z.object({
  text: z.string().min(1).max(4000),
  subject: z.string().max(300).nullish(),
  channel: z.enum(CHANNELS),
  tone: z.enum(["friendly", "formal", "warm", "direct"]).default("friendly"),
  length: z.enum(["shorter", "same", "longer"]).default("same"),
  language: z.string().min(2).max(12).default("en"),
});
const fieldSet = (...t: (string | null | undefined)[]) =>
  extractFields(...t)
    .map((f) => f.name)
    .sort()
    .join("|");

/** AI rewrite: returns a suggestion and what produced it; nothing is saved. Merge fields must survive or the suggestion is refused. */
export async function rewrite(actor: Actor, input: z.infer<typeof RewriteRequest>) {
  need(actor, "comms.manage");
  const { output, meta } = await runTask(
    { db: actor.db, workspaceId: actor.workspaceId, userId: actor.userId ?? undefined },
    "comms_rewrite",
    input,
  );
  if (fieldSet(input.text, input.subject) !== fieldSet(output.body, output.subject))
    throw E.conflict("The rewrite changed the merge fields, so it was not used. Try again.");
  return {
    suggestion: { subject: output.subject, body: output.body },
    ai: {
      provider: meta.providerLabel,
      model: meta.model,
      prompt_version: meta.promptVersion,
      mock: meta.mock,
    },
    note: "A suggestion only. Read it, then save it as a template yourself.",
  };
}

export const TranslateRequest = z.object({
  text: z.string().min(1).max(4000),
  target: z.string().min(2).max(12),
  source: z.string().max(12).optional(),
});
export async function translate(actor: Actor, input: z.infer<typeof TranslateRequest>) {
  need(actor, "comms.view");
  const { output, meta } = await runTask(
    { db: actor.db, workspaceId: actor.workspaceId, userId: actor.userId ?? undefined },
    "comms_translate",
    input,
  );
  return {
    text: output.text,
    language: output.language,
    ai: {
      provider: meta.providerLabel,
      model: meta.model,
      prompt_version: meta.promptVersion,
      mock: meta.mock,
    },
  };
}
