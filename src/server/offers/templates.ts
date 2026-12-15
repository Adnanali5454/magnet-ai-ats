/** Offer letter templates. The default points at the HRIS's built-in "Offer letter" e-sign template (owner decision 11). */
import { parseIn } from "./parse";
import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import { offerTemplates } from "../db/schema";
import { E, audit, need, patchOf, uuidOr404, type Actor } from "../ats/ctx";
import { COMPONENT_KINDS, DEFAULT_COMPONENTS, DEFAULT_LETTER, MERGE_FIELDS } from "@/lib/offers";
import type { Db } from "../db/client";

export const TemplateInput = z.object({
  name: z.string().trim().min(2).max(80),
  hris_template: z.string().trim().min(1).max(120).default("Offer letter"),
  body: z.string().max(20000).default(DEFAULT_LETTER),
  component_defaults: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(60),
        kind: z.enum(COMPONENT_KINDS),
        percent_of_ctc: z.number().min(0).max(100).optional(),
      }),
    )
    .max(30)
    .default(DEFAULT_COMPONENTS),
  is_default: z.boolean().default(false),
  active: z.boolean().default(true),
});
export const TemplatePatch = patchOf(TemplateInput);

type Row = typeof offerTemplates.$inferSelect;
const view = (t: Row) => ({
  id: t.id,
  name: t.name,
  hris_template: t.hrisTemplate,
  body: t.body,
  component_defaults: t.componentDefaults as unknown[],
  is_default: t.isDefault,
  active: t.active,
  merge_fields: MERGE_FIELDS,
  created_at: t.createdAt.toISOString(),
});

/** Makes sure one default template exists (first use). */
export async function ensureDefaultTemplate(db: Db, workspaceId: string): Promise<Row> {
  const [d] = await db
    .select()
    .from(offerTemplates)
    .where(and(eq(offerTemplates.workspaceId, workspaceId), eq(offerTemplates.isDefault, true)));
  if (d) return d;
  await db
    .insert(offerTemplates)
    .values({
      workspaceId,
      name: "Standard offer letter",
      hrisTemplate: "Offer letter",
      body: DEFAULT_LETTER,
      componentDefaults: DEFAULT_COMPONENTS,
      isDefault: true,
    })
    .onConflictDoNothing();
  const [again] = await db
    .select()
    .from(offerTemplates)
    .where(
      and(
        eq(offerTemplates.workspaceId, workspaceId),
        eq(offerTemplates.name, "Standard offer letter"),
      ),
    );
  return again;
}

export async function listTemplates(actor: Actor) {
  need(actor, "offers.view");
  await ensureDefaultTemplate(actor.db, actor.workspaceId);
  const rows = await actor.db
    .select()
    .from(offerTemplates)
    .where(eq(offerTemplates.workspaceId, actor.workspaceId))
    .orderBy(asc(offerTemplates.name));
  return rows.map(view);
}

export async function createTemplate(
  actor: Actor,
  input: z.input<typeof TemplateInput>,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "offers.templates");
  const t = parseIn(TemplateInput, input);
  if (opts.dryRun) return { dry_run: true, would: `Create the template "${t.name}"`, template: t };
  const row = await actor.db.transaction(async (tx) => {
    if (t.is_default)
      await tx
        .update(offerTemplates)
        .set({ isDefault: false })
        .where(eq(offerTemplates.workspaceId, actor.workspaceId));
    const [r] = await tx
      .insert(offerTemplates)
      .values({
        workspaceId: actor.workspaceId,
        name: t.name,
        hrisTemplate: t.hris_template,
        body: t.body,
        componentDefaults: t.component_defaults,
        isDefault: t.is_default,
        active: t.active,
        createdBy: actor.userId,
      })
      .returning();
    return r;
  });
  await audit(actor, "offer_template.created", "offer_template", row.id, undefined, {
    name: row.name,
  });
  return view(row);
}

export async function updateTemplate(
  actor: Actor,
  id: string,
  patch: z.input<typeof TemplatePatch>,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "offers.templates");
  const p = parseIn(TemplatePatch, patch);
  const [cur] = await actor.db
    .select()
    .from(offerTemplates)
    .where(
      and(
        eq(offerTemplates.id, uuidOr404(id, "template")),
        eq(offerTemplates.workspaceId, actor.workspaceId),
      ),
    );
  if (!cur) throw E.notFound("No such template");
  if (opts.dryRun)
    return { dry_run: true, would: `Change the template "${cur.name}"`, changes: Object.keys(p) };
  const set: Partial<Row> = {};
  if (p.name !== undefined) set.name = p.name;
  if (p.hris_template !== undefined) set.hrisTemplate = p.hris_template;
  if (p.body !== undefined) set.body = p.body;
  if (p.component_defaults !== undefined) set.componentDefaults = p.component_defaults;
  if (p.active !== undefined) set.active = p.active;
  const row = await actor.db.transaction(async (tx) => {
    if (p.is_default === true) {
      await tx
        .update(offerTemplates)
        .set({ isDefault: false })
        .where(eq(offerTemplates.workspaceId, actor.workspaceId));
      set.isDefault = true;
    }
    const [r] = await tx
      .update(offerTemplates)
      .set(set)
      .where(eq(offerTemplates.id, cur.id))
      .returning();
    return r;
  });
  await audit(
    actor,
    "offer_template.updated",
    "offer_template",
    cur.id,
    { name: cur.name },
    { changed: Object.keys(p) },
  );
  return view(row);
}
