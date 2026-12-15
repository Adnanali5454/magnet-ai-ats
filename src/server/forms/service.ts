/**
 * Magnet Forms, staff side (plan 7.4): create from a template, edit the draft, validate, publish (versions), close, archive, duplicate,
 * A/B variants and links to a job, pool, drive and campaign. Docs: docs/FORMS.md. Every change is audited; publishing needs no errors
 * from validateDefinition and, for an AI draft, a person's review in the web app.
 */
import { createHash } from "node:crypto";
import { and, desc, eq, ilike, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { E, audit, fire, isUniqueViolation, need, uuidOr404, type Actor } from "../ats/ctx";
import { loadJob } from "../ats/jobs";
import {
  formResponses,
  formVersions,
  forms,
  interviewDrives,
  talentPools,
  formViews,
} from "../db/schema";
import { careersBaseUrl } from "../careers/site";
import { TEMPLATES, templateByKey } from "@/lib/forms/templates";
import { hasErrors, validateDefinition, type Issue } from "@/lib/forms/logic";
import { FormSettingsSchema, type FormSettings } from "@/lib/forms/types";
import {
  RESERVED_SLUGS,
  SLUG,
  linkedinEnabled,
  loadForm,
  parseDefinition,
  parseSettings,
  randomSuffix,
  readDefinition,
  slugify,
  versionOf,
  type FormRow,
} from "./common";

export const CreateFormInput = z.object({
  name: z.string().trim().min(2).max(120),
  template: z.string().max(40).optional(),
  slug: z.string().max(60).optional(),
  job_id: z.string().uuid().nullable().optional(),
  pool_id: z.string().uuid().nullable().optional(),
  drive_id: z.string().uuid().nullable().optional(),
  campaign: z.string().max(60).nullable().optional(),
  /** a full definition (for example from an export or an AI draft); the template is ignored when given */
  definition: z.record(z.string(), z.unknown()).optional(),
});
export type CreateFormInput = z.infer<typeof CreateFormInput>;

const SettingsPatch = z.object({
  job_id: z.string().uuid().nullable().optional(),
  pool_id: z.string().uuid().nullable().optional(),
  drive_id: z.string().uuid().nullable().optional(),
  campaign: z.string().max(60).nullable().optional(),
  wiring: z.enum(["application", "candidate", "none"]).optional(),
  dedupe: z.enum(["email", "none"]).optional(),
  response_limit: z.number().int().min(1).max(1_000_000).nullable().optional(),
  opens_at: z.string().datetime({ offset: true }).nullable().optional(),
  close_at: z.string().datetime({ offset: true }).nullable().optional(),
  closed_message: z.string().max(500).optional(),
  captcha: z.boolean().optional(),
});
export const UpdateFormInput = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  slug: z.string().max(60).optional(),
  settings: SettingsPatch.optional(),
});
export type UpdateFormInput = z.infer<typeof UpdateFormInput>;

const iso = (d: Date | null | undefined) => d?.toISOString() ?? null;

export function shapeForm(f: FormRow, extra: Record<string, unknown> = {}) {
  const s = parseSettings(f.settings);
  return {
    id: f.id,
    name: f.name,
    slug: f.slug,
    status: f.status,
    url: `${careersBaseUrl()}/f/${f.slug}`,
    template: f.templateKey,
    ai_drafted: f.aiDrafted,
    reviewed: !!f.reviewedAt,
    job_id: s.jobId,
    pool_id: s.poolId,
    drive_id: s.driveId,
    campaign: s.campaign,
    wiring: s.wiring,
    settings: s,
    published_at: iso(f.publishedAt),
    closed_at: iso(f.closedAt),
    created_at: f.createdAt.toISOString(),
    updated_at: f.updatedAt.toISOString(),
    ...extra,
  };
}

async function checkLinks(actor: Actor, s: FormSettings) {
  if (s.jobId) await loadJob(actor, s.jobId);
  if (s.poolId) {
    const [p] = await actor.db
      .select({ id: talentPools.id })
      .from(talentPools)
      .where(and(eq(talentPools.id, s.poolId), eq(talentPools.workspaceId, actor.workspaceId)));
    if (!p) throw E.invalid("That talent pool does not exist");
  }
  if (s.driveId) {
    const [d] = await actor.db
      .select({ id: interviewDrives.id })
      .from(interviewDrives)
      .where(
        and(eq(interviewDrives.id, s.driveId), eq(interviewDrives.workspaceId, actor.workspaceId)),
      );
    if (!d) throw E.invalid("That drive does not exist");
  }
  if (s.closeAt && s.opensAt && Date.parse(s.closeAt) <= Date.parse(s.opensAt))
    throw E.invalid("The close date must be after the open date");
}

function mergeSettings(
  cur: FormSettings,
  p: z.infer<typeof SettingsPatch> | undefined,
): FormSettings {
  if (!p) return cur;
  const next = { ...cur };
  if (p.job_id !== undefined) next.jobId = p.job_id;
  if (p.pool_id !== undefined) next.poolId = p.pool_id;
  if (p.drive_id !== undefined) next.driveId = p.drive_id;
  if (p.campaign !== undefined) next.campaign = p.campaign;
  if (p.wiring) next.wiring = p.wiring;
  if (p.dedupe) next.dedupe = p.dedupe;
  if (p.response_limit !== undefined) next.responseLimit = p.response_limit;
  if (p.opens_at !== undefined) next.opensAt = p.opens_at;
  if (p.close_at !== undefined) next.closeAt = p.close_at;
  if (p.closed_message !== undefined) next.closedMessage = p.closed_message;
  if (p.captcha !== undefined) next.captcha = p.captcha;
  return FormSettingsSchema.parse(next);
}

async function freeSlug(actor: Actor, base: string): Promise<string> {
  for (let i = 0; i < 6; i++) {
    const s = `${slugify(base)}-${randomSuffix()}`.slice(0, 60);
    const [hit] = await actor.db.select({ id: forms.id }).from(forms).where(eq(forms.slug, s));
    if (!hit && !RESERVED_SLUGS.has(s)) return s;
  }
  throw E.conflict("Could not make an address for this form. Try again.");
}

// ---- list and read --------------------------------------------------------------------------------------------------------------
export async function listForms(
  actor: Actor,
  f: { status?: string; q?: string; job_id?: string; limit?: number; offset?: number } = {},
) {
  need(actor, "forms.view");
  const where = [
    eq(forms.workspaceId, actor.workspaceId),
    f.status ? eq(forms.status, f.status) : ne(forms.status, "archived"),
  ];
  if (f.q) where.push(ilike(forms.name, `%${f.q.replace(/[%_]/g, "")}%`));
  if (f.job_id) where.push(sql`${forms.settings}->>'jobId' = ${f.job_id}`);
  const rows = await actor.db
    .select()
    .from(forms)
    .where(and(...where))
    .orderBy(desc(forms.updatedAt))
    .limit(Math.min(f.limit ?? 50, 200))
    .offset(f.offset ?? 0);
  const ids = rows.map((r) => r.id);
  const counts = new Map<string, { started: number; completed: number }>();
  if (ids.length) {
    const c = await actor.db
      .select({
        formId: formResponses.formId,
        started: sql<number>`count(*) filter (where ${formResponses.status} <> 'spam')::int`,
        completed: sql<number>`count(*) filter (where ${formResponses.status} = 'completed')::int`,
      })
      .from(formResponses)
      .where(sql`${formResponses.formId} in ${ids}`)
      .groupBy(formResponses.formId);
    for (const x of c) counts.set(x.formId, x);
  }
  return {
    forms: rows.map((r) =>
      shapeForm(r, { responses: counts.get(r.id) ?? { started: 0, completed: 0 } }),
    ),
  };
}

export function listTemplates(actor: Actor) {
  need(actor, "forms.view");
  return {
    templates: TEMPLATES.map((t) => ({
      key: t.key,
      name: t.name,
      description: t.description,
      wiring: t.settings.wiring ?? "none",
      questions: t.build().questions.length,
      handoff: t.handoff ?? null,
    })),
  };
}

export async function getForm(actor: Actor, id: string) {
  need(actor, "forms.view");
  const f = await loadForm(actor.db, actor.workspaceId, uuidOr404(id, "form"));
  const vs = await actor.db.select().from(formVersions).where(eq(formVersions.formId, f.id));
  const s = parseSettings(f.settings);
  const variants: Record<string, unknown> = {};
  for (const v of ["A", "B"]) {
    const draft = vs.find((x) => x.variant === v && x.status === "draft");
    const live = vs.find((x) => x.variant === v && x.status === "published");
    if (!draft && !live) continue;
    variants[v] = {
      draft: draft
        ? {
            id: draft.id,
            version: draft.version,
            updated_at: draft.updatedAt.toISOString(),
            definition: draft.definition,
          }
        : null,
      published: live
        ? { id: live.id, version: live.version, published_at: iso(live.publishedAt) }
        : null,
    };
  }
  const draftA = vs.find((x) => x.variant === "A" && x.status === "draft");
  const issues = draftA
    ? validateDefinition(readDefinition(draftA.definition), {
        wiring: s.wiring,
        linkedinEnabled: linkedinEnabled(),
      })
    : [];
  const [viewRow] = await actor.db
    .select({ n: sql<number>`coalesce(sum(${formViews.views}),0)::int` })
    .from(formViews)
    .where(eq(formViews.formId, f.id));
  const [cnt] = await actor.db
    .select({
      started: sql<number>`count(*) filter (where ${formResponses.status} <> 'spam')::int`,
      completed: sql<number>`count(*) filter (where ${formResponses.status} = 'completed')::int`,
    })
    .from(formResponses)
    .where(eq(formResponses.formId, f.id));
  return shapeForm(f, {
    variants,
    issues,
    views: viewRow?.n ?? 0,
    responses: cnt ?? { started: 0, completed: 0 },
  });
}

/** Stable text of a definition (keys sorted) so the same content always gives the same fingerprint. */
const stable = (v: unknown): string =>
  Array.isArray(v)
    ? `[${v.map(stable).join(",")}]`
    : v && typeof v === "object"
      ? `{${Object.keys(v as object)
          .sort()
          .map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`)
          .join(",")}}`
      : JSON.stringify(v ?? null);
/** Fingerprint of the drafts that would go live (A, and B while an A/B test runs). */
async function draftsHash(actor: Actor, f: FormRow): Promise<string> {
  const s = parseSettings(f.settings);
  const parts: string[] = [];
  for (const v of s.ab.enabled ? ["A", "B"] : ["A"]) {
    const d = await versionOf(actor.db, f.id, v, "draft");
    parts.push(`${v}:${d ? stable(d.definition) : "none"}`);
  }
  return createHash("sha256").update(parts.join("|")).digest("hex");
}

// ---- create and edit ------------------------------------------------------------------------------------------------------------
export async function createForm(
  actor: Actor,
  raw: z.input<typeof CreateFormInput>,
  opts: { dryRun?: boolean; aiDrafted?: boolean } = {},
) {
  need(actor, "forms.manage");
  const input = CreateFormInput.parse(raw);
  const tpl = input.template ? templateByKey(input.template) : undefined;
  if (input.template && !tpl) throw E.invalid(`No template called "${input.template}"`);
  const { def, cssRemoved } = input.definition
    ? parseDefinition(input.definition)
    : parseDefinition((tpl ?? TEMPLATES[0]).build());
  let settings = FormSettingsSchema.parse({ ...(tpl?.settings ?? {}) });
  settings = mergeSettings(settings, {
    job_id: input.job_id,
    pool_id: input.pool_id,
    drive_id: input.drive_id,
    campaign: input.campaign,
  });
  if (!tpl && !input.definition) settings.wiring = "none";
  await checkLinks(actor, settings);
  let slug: string;
  if (input.slug) {
    if (!SLUG.test(input.slug) || RESERVED_SLUGS.has(input.slug))
      throw E.invalid("Use 3 to 60 lower case letters, digits and hyphens for the address");
    slug = input.slug;
  } else slug = await freeSlug(actor, input.name);
  if (opts.dryRun)
    return {
      dry_run: true,
      would: `create the form "${input.name}" at /f/${slug} with ${def.questions.length} question(s)`,
      slug,
      wiring: settings.wiring,
      css_removed: cssRemoved,
    };
  let form: FormRow;
  try {
    [form] = await actor.db
      .insert(forms)
      .values({
        workspaceId: actor.workspaceId,
        name: input.name,
        slug,
        settings,
        templateKey: tpl?.key ?? null,
        aiDrafted: !!opts.aiDrafted,
        createdBy: actor.userId,
      })
      .returning();
  } catch (e) {
    if (isUniqueViolation(e, "forms_slug_uq"))
      throw E.conflict("That address is taken. Choose another.");
    throw e;
  }
  await actor.db.insert(formVersions).values({
    workspaceId: actor.workspaceId,
    formId: form.id,
    variant: "A",
    version: 1,
    status: "draft",
    definition: def,
    createdBy: actor.userId,
  });
  await audit(actor, "forms.created", "form", form.id, undefined, {
    name: form.name,
    slug,
    template: tpl?.key ?? null,
    ai: !!opts.aiDrafted,
  });
  return getForm(actor, form.id);
}

export async function updateForm(
  actor: Actor,
  id: string,
  raw: z.input<typeof UpdateFormInput>,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "forms.manage");
  const input = UpdateFormInput.parse(raw);
  const f = await loadForm(actor.db, actor.workspaceId, uuidOr404(id, "form"));
  const before = parseSettings(f.settings);
  const after = mergeSettings(before, input.settings);
  await checkLinks(actor, after);
  const patch: Partial<typeof forms.$inferInsert> = { settings: after };
  if (input.name) patch.name = input.name;
  if (input.slug && input.slug !== f.slug) {
    if (f.status === "published")
      throw E.conflict(
        "The address of a live form cannot change: shared links would stop working. Duplicate the form instead.",
      );
    if (!SLUG.test(input.slug) || RESERVED_SLUGS.has(input.slug))
      throw E.invalid("Use 3 to 60 lower case letters, digits and hyphens for the address");
    patch.slug = input.slug;
  }
  if (opts.dryRun) return { dry_run: true, would: "update the form", settings: after };
  try {
    await actor.db.update(forms).set(patch).where(eq(forms.id, f.id));
  } catch (e) {
    if (isUniqueViolation(e, "forms_slug_uq"))
      throw E.conflict("That address is taken. Choose another.");
    throw e;
  }
  await audit(
    actor,
    "forms.updated",
    "form",
    f.id,
    { name: f.name, slug: f.slug, settings: before },
    { name: patch.name ?? f.name, slug: patch.slug ?? f.slug, settings: after },
  );
  return getForm(actor, f.id);
}

export async function saveDraft(
  actor: Actor,
  id: string,
  rawDef: unknown,
  opts: { variant?: "A" | "B"; dryRun?: boolean } = {},
) {
  need(actor, "forms.manage");
  const f = await loadForm(actor.db, actor.workspaceId, uuidOr404(id, "form"));
  if (f.status === "archived") throw E.conflict("This form is archived");
  const variant = opts.variant ?? "A";
  const { def, cssRemoved } = parseDefinition(rawDef);
  const s = parseSettings(f.settings);
  const issues = validateDefinition(def, { wiring: s.wiring, linkedinEnabled: linkedinEnabled() });
  if (opts.dryRun)
    return {
      dry_run: true,
      would: `save the draft (${def.questions.length} question(s))`,
      issues,
      css_removed: cssRemoved,
    };
  const draft = await versionOf(actor.db, f.id, variant, "draft");
  if (!draft) throw E.notFound(`No draft for variant ${variant}`);
  await actor.db.update(formVersions).set({ definition: def }).where(eq(formVersions.id, draft.id));
  // new content on an AI draft is not what the person reviewed: the review starts again
  await actor.db
    .update(forms)
    .set({
      updatedAt: new Date(),
      ...(f.aiDrafted ? { reviewedAt: null, reviewedBy: null, reviewedHash: null } : {}),
    })
    .where(eq(forms.id, f.id));
  await audit(actor, "forms.draft_saved", "form", f.id, undefined, {
    variant,
    questions: def.questions.length,
    version: draft.version,
  });
  return { saved: true, version: draft.version, issues, css_removed: cssRemoved, definition: def };
}

export async function validateForm(actor: Actor, id: string, variant: "A" | "B" = "A") {
  need(actor, "forms.view");
  const f = await loadForm(actor.db, actor.workspaceId, uuidOr404(id, "form"));
  const d = await versionOf(actor.db, f.id, variant, "draft");
  if (!d) throw E.notFound("No draft");
  const s = parseSettings(f.settings);
  const issues = validateDefinition(readDefinition(d.definition), {
    wiring: s.wiring,
    linkedinEnabled: linkedinEnabled(),
  });
  return { ok: !hasErrors(issues), issues };
}

// ---- publish, close, archive ----------------------------------------------------------------------------------------------------
export async function publishForm(
  actor: Actor,
  id: string,
  opts: { note?: string; dryRun?: boolean } = {},
) {
  need(actor, "forms.manage");
  const f = await loadForm(actor.db, actor.workspaceId, uuidOr404(id, "form"));
  if (f.status === "archived") throw E.conflict("This form is archived. Restore it first.");
  if (f.aiDrafted && (!f.reviewedAt || f.reviewedHash !== (await draftsHash(actor, f))))
    throw E.conflict(
      "This form was drafted by AI. A person must review its current content in the Magnet web app before it can go live.",
    );
  const s = parseSettings(f.settings);
  const variants: ("A" | "B")[] = s.ab.enabled ? ["A", "B"] : ["A"];
  const all: { variant: string; issues: Issue[] }[] = [];
  const drafts: (typeof formVersions.$inferSelect)[] = [];
  for (const v of variants) {
    const d = await versionOf(actor.db, f.id, v, "draft");
    if (!d) throw E.conflict(`Variant ${v} has no draft`);
    drafts.push(d);
    const def = readDefinition(d.definition);
    const issues = validateDefinition(def, {
      wiring: s.wiring,
      linkedinEnabled: linkedinEnabled(),
    });
    if (s.wiring === "application" && !s.jobId && !def.hiddenFields.includes("job"))
      issues.push({
        level: "error",
        path: "settings.job",
        message: "Link a job, or keep the job hidden field, so applications have somewhere to go.",
      });
    all.push({ variant: v, issues });
  }
  const blocking = all.flatMap((a) => a.issues.filter((i) => i.level === "error"));
  if (opts.dryRun)
    return {
      dry_run: true,
      would: blocking.length ? "refuse: fix the errors first" : `publish ${variants.join(" and ")}`,
      can_publish: !blocking.length,
      issues: all,
    };
  if (blocking.length)
    throw E.invalid(
      `Fix ${blocking.length} problem(s) before publishing: ${blocking[0].message}`,
      all,
    );
  const now = new Date();
  await actor.db.transaction(async (tx) => {
    for (const d of drafts) {
      await tx
        .update(formVersions)
        .set({ status: "superseded" })
        .where(
          and(
            eq(formVersions.formId, f.id),
            eq(formVersions.variant, d.variant),
            eq(formVersions.status, "published"),
          ),
        );
      await tx
        .update(formVersions)
        .set({
          status: "published",
          publishedAt: now,
          publishedBy: actor.userId,
          note: opts.note ?? null,
        })
        .where(eq(formVersions.id, d.id));
      await tx.insert(formVersions).values({
        workspaceId: actor.workspaceId,
        formId: f.id,
        variant: d.variant,
        version: d.version + 1,
        status: "draft",
        definition: d.definition,
        createdBy: actor.userId,
      });
    }
    await tx
      .update(forms)
      .set({ status: "published", publishedAt: now, closedAt: null })
      .where(eq(forms.id, f.id));
  });
  await audit(
    actor,
    "forms.published",
    "form",
    f.id,
    { status: f.status },
    {
      status: "published",
      versions: drafts.map((d) => `${d.variant}${d.version}`),
      note: opts.note ?? null,
    },
  );
  await fire(actor, "form.published", {
    form_id: f.id,
    slug: f.slug,
    name: f.name,
    versions: drafts.map((d) => d.version),
  });
  return getForm(actor, f.id);
}

export async function closeForm(actor: Actor, id: string, opts: { dryRun?: boolean } = {}) {
  need(actor, "forms.manage");
  const f = await loadForm(actor.db, actor.workspaceId, uuidOr404(id, "form"));
  if (f.status !== "published") throw E.conflict("Only a live form can be closed");
  if (opts.dryRun)
    return { dry_run: true, would: "stop taking answers; the link shows the closed message" };
  await actor.db
    .update(forms)
    .set({ status: "closed", closedAt: new Date() })
    .where(eq(forms.id, f.id));
  await audit(actor, "forms.closed", "form", f.id, { status: f.status }, { status: "closed" });
  await fire(actor, "form.closed", { form_id: f.id, slug: f.slug, reason: "manual" });
  return getForm(actor, f.id);
}
export async function reopenForm(actor: Actor, id: string, opts: { dryRun?: boolean } = {}) {
  need(actor, "forms.manage");
  const f = await loadForm(actor.db, actor.workspaceId, uuidOr404(id, "form"));
  if (f.status !== "closed") throw E.conflict("Only a closed form can be opened again");
  if (!(await versionOf(actor.db, f.id, "A", "published")))
    throw E.conflict("Publish the form first");
  const s = parseSettings(f.settings);
  if (s.closeAt && Date.parse(s.closeAt) < Date.now())
    throw E.conflict("The close date has passed. Change it in the settings first.");
  if (opts.dryRun) return { dry_run: true, would: "take answers again" };
  await actor.db
    .update(forms)
    .set({ status: "published", closedAt: null })
    .where(eq(forms.id, f.id));
  await audit(actor, "forms.reopened", "form", f.id, { status: f.status }, { status: "published" });
  return getForm(actor, f.id);
}
export async function archiveForm(
  actor: Actor,
  id: string,
  opts: { dryRun?: boolean; restore?: boolean } = {},
) {
  need(actor, "forms.manage");
  const f = await loadForm(actor.db, actor.workspaceId, uuidOr404(id, "form"));
  if (opts.restore) {
    if (f.status !== "archived") throw E.conflict("This form is not archived");
    if (opts.dryRun) return { dry_run: true, would: "restore the form as closed" };
    await actor.db
      .update(forms)
      .set({ status: "closed", closedAt: new Date() })
      .where(eq(forms.id, f.id));
    await audit(
      actor,
      "forms.restored",
      "form",
      f.id,
      { status: "archived" },
      { status: "closed" },
    );
    return getForm(actor, f.id);
  }
  if (f.status === "archived") throw E.conflict("Already archived");
  if (opts.dryRun)
    return {
      dry_run: true,
      would: "archive the form; its link stops working and responses are kept",
    };
  await actor.db
    .update(forms)
    .set({ status: "archived", closedAt: new Date() })
    .where(eq(forms.id, f.id));
  await audit(actor, "forms.archived", "form", f.id, { status: f.status }, { status: "archived" });
  await fire(actor, "form.archived", { form_id: f.id, slug: f.slug });
  return getForm(actor, f.id);
}

export async function duplicateForm(
  actor: Actor,
  id: string,
  name?: string,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "forms.manage");
  const f = await loadForm(actor.db, actor.workspaceId, uuidOr404(id, "form"));
  const d =
    (await versionOf(actor.db, f.id, "A", "draft")) ??
    (await versionOf(actor.db, f.id, "A", "published"));
  if (!d) throw E.conflict("Nothing to copy");
  const s = parseSettings(f.settings);
  const copyName = (name ?? `Copy of ${f.name}`).slice(0, 120);
  if (opts.dryRun) return { dry_run: true, would: `copy the form as "${copyName}"` };
  const settings: FormSettings = {
    ...s,
    ab: { enabled: false, weightB: 50 },
    recovery: { ...s.recovery, enabled: false, approvedBy: null, approvedAt: null },
  };
  return createForm(
    actor,
    {
      name: copyName,
      definition: d.definition as Record<string, unknown>,
      job_id: s.jobId,
      pool_id: s.poolId,
      drive_id: s.driveId,
      campaign: s.campaign,
    },
    {},
  ).then(async (out) => {
    await actor.db
      .update(forms)
      .set({ settings, templateKey: f.templateKey })
      .where(eq(forms.id, (out as { id: string }).id));
    // the copy of an AI draft is still an AI draft; the review carries over only while the content is the one that was reviewed
    if (f.aiDrafted) {
      const reviewed = !!f.reviewedAt && f.reviewedHash === (await draftsHash(actor, f));
      const copy = await loadForm(actor.db, actor.workspaceId, (out as { id: string }).id);
      await actor.db
        .update(forms)
        .set({
          aiDrafted: true,
          ...(reviewed
            ? {
                reviewedBy: f.reviewedBy,
                reviewedAt: f.reviewedAt,
                reviewedHash: await draftsHash(actor, copy),
              }
            : {}),
        })
        .where(eq(forms.id, copy.id));
    }
    return getForm(actor, (out as { id: string }).id);
  });
}

// ---- versions, A/B, review ------------------------------------------------------------------------------------------------------
export async function listVersions(actor: Actor, id: string) {
  need(actor, "forms.view");
  const f = await loadForm(actor.db, actor.workspaceId, uuidOr404(id, "form"));
  const vs = await actor.db
    .select()
    .from(formVersions)
    .where(eq(formVersions.formId, f.id))
    .orderBy(desc(formVersions.version));
  return {
    versions: vs.map((v) => ({
      id: v.id,
      variant: v.variant,
      version: v.version,
      status: v.status,
      note: v.note,
      published_at: iso(v.publishedAt),
      created_at: v.createdAt.toISOString(),
    })),
  };
}
export async function getVersion(actor: Actor, id: string, versionId: string) {
  need(actor, "forms.view");
  const f = await loadForm(actor.db, actor.workspaceId, uuidOr404(id, "form"));
  const [v] = await actor.db
    .select()
    .from(formVersions)
    .where(
      and(eq(formVersions.id, uuidOr404(versionId, "version")), eq(formVersions.formId, f.id)),
    );
  if (!v) throw E.notFound("No such version");
  return {
    id: v.id,
    variant: v.variant,
    version: v.version,
    status: v.status,
    definition: v.definition,
  };
}
export async function restoreVersion(
  actor: Actor,
  id: string,
  versionId: string,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "forms.manage");
  const v = await getVersion(actor, id, versionId);
  if (opts.dryRun)
    return { dry_run: true, would: `copy version ${v.version} into the ${v.variant} draft` };
  return saveDraft(actor, id, v.definition, { variant: v.variant as "A" | "B" });
}

export async function setAbTest(
  actor: Actor,
  id: string,
  input: { enabled: boolean; weight_b?: number },
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "forms.manage");
  const f = await loadForm(actor.db, actor.workspaceId, uuidOr404(id, "form"));
  const s = parseSettings(f.settings);
  const weight = input.weight_b ?? s.ab.weightB;
  if (opts.dryRun)
    return {
      dry_run: true,
      would: input.enabled
        ? `split visitors ${100 - weight} to ${weight} between A and B`
        : "stop the A/B test; everyone sees A",
    };
  if (input.enabled && !(await versionOf(actor.db, f.id, "B", "draft"))) {
    const a = await versionOf(actor.db, f.id, "A", "draft");
    if (!a) throw E.conflict("No draft to copy");
    await actor.db.insert(formVersions).values({
      workspaceId: actor.workspaceId,
      formId: f.id,
      variant: "B",
      version: 1,
      status: "draft",
      definition: a.definition,
      createdBy: actor.userId,
    });
  }
  const next = FormSettingsSchema.parse({ ...s, ab: { enabled: input.enabled, weightB: weight } });
  await actor.db.update(forms).set({ settings: next }).where(eq(forms.id, f.id));
  await audit(actor, "forms.ab_changed", "form", f.id, { ab: s.ab }, { ab: next.ab });
  return getForm(actor, f.id);
}

/** A person confirms they read an AI drafted form. Web session only (REST and MCP refuse). */
export async function reviewAiDraft(actor: Actor, id: string) {
  need(actor, "forms.manage");
  const f = await loadForm(actor.db, actor.workspaceId, uuidOr404(id, "form"));
  if (!f.aiDrafted) return getForm(actor, f.id);
  if (!actor.userId) throw E.forbidden("A person must review this form");
  await actor.db
    .update(forms)
    .set({
      reviewedBy: actor.userId,
      reviewedAt: new Date(),
      reviewedHash: await draftsHash(actor, f),
    })
    .where(eq(forms.id, f.id));
  await audit(actor, "forms.ai_draft_reviewed", "form", f.id);
  return getForm(actor, f.id);
}

/** Drop-off recovery text: a person approves the exact words. Changing the text removes the approval. Web session only. */
export async function setRecovery(
  actor: Actor,
  id: string,
  input: {
    enabled: boolean;
    after_hours?: number;
    subject?: string;
    body?: string;
    approve?: boolean;
  },
) {
  need(actor, "forms.manage");
  const f = await loadForm(actor.db, actor.workspaceId, uuidOr404(id, "form"));
  const s = parseSettings(f.settings);
  const r = { ...s.recovery };
  const changedText =
    (input.subject !== undefined && input.subject !== r.subject) ||
    (input.body !== undefined && input.body !== r.body);
  if (input.after_hours !== undefined) r.afterHours = input.after_hours;
  if (input.subject !== undefined) r.subject = input.subject;
  if (input.body !== undefined) r.body = input.body;
  if (changedText) {
    r.approvedBy = null;
    r.approvedAt = null;
  }
  if (input.approve) {
    if (!actor.userId) throw E.forbidden("A person must approve the message");
    r.approvedBy = actor.userId;
    r.approvedAt = new Date().toISOString();
  }
  if (input.enabled && !r.approvedBy)
    throw E.conflict(
      "Approve the message text before turning recovery on. Nothing is sent without a person's approval.",
    );
  r.enabled = input.enabled;
  const next = FormSettingsSchema.parse({ ...s, recovery: r });
  await actor.db.update(forms).set({ settings: next }).where(eq(forms.id, f.id));
  await audit(
    actor,
    "forms.recovery_changed",
    "form",
    f.id,
    { enabled: s.recovery.enabled },
    { enabled: r.enabled, approved: !!r.approvedBy, after_hours: r.afterHours },
  );
  return getForm(actor, f.id);
}
