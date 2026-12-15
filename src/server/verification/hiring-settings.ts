/** Per job hiring settings: does verification gate the offer, which checklist and letter template, what the referral bonus text says. */
import { parseIn } from "../offers/parse";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { jobHiringSettings, jobs } from "../db/schema";
import { E, audit, need, uuidOr404, type Actor } from "../ats/ctx";
import { jobScope } from "../ats/access";

export const HiringSettingsInput = z.object({
  verification_required: z.boolean().optional(),
  require_background_check: z.boolean().optional(),
  checklist_template_id: z.string().uuid().nullable().optional(),
  offer_template_id: z.string().uuid().nullable().optional(),
  referral_bonus_label: z.string().trim().max(120).nullable().optional(),
});

async function jobFor(actor: Actor, jobId: string) {
  const scope = jobScope(actor, "j");
  const rows = await actor.db.execute<{ id: string }>(
    sql`select j.id from jobs j where j.id = ${uuidOr404(jobId, "job")} and j.workspace_id = ${actor.workspaceId} ${scope ? sql`and ${scope}` : sql``}`,
  );
  if (![...rows].length) throw E.notFound("No such job");
}

const view = (jobId: string, s: typeof jobHiringSettings.$inferSelect | undefined) => ({
  job_id: jobId,
  verification_required: s?.verificationRequired ?? false,
  require_background_check: s?.requireBackgroundCheck ?? false,
  checklist_template_id: s?.checklistTemplateId ?? null,
  offer_template_id: s?.offerTemplateId ?? null,
  referral_bonus_label: s?.referralBonusLabel ?? null,
});

export async function getHiringSettings(actor: Actor, jobId: string) {
  need(actor, "jobs.view");
  await jobFor(actor, jobId);
  const [s] = await actor.db
    .select()
    .from(jobHiringSettings)
    .where(eq(jobHiringSettings.jobId, jobId));
  return view(jobId, s);
}

export async function setHiringSettings(
  actor: Actor,
  jobId: string,
  input: z.input<typeof HiringSettingsInput>,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "jobs.manage");
  const p = parseIn(HiringSettingsInput, input);
  await jobFor(actor, jobId);
  const [job] = await actor.db
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.id, jobId), eq(jobs.workspaceId, actor.workspaceId)));
  if (!job) throw E.notFound("No such job");
  const [cur] = await actor.db
    .select()
    .from(jobHiringSettings)
    .where(eq(jobHiringSettings.jobId, jobId));
  if (opts.dryRun)
    return {
      dry_run: true,
      would: "Change the hiring settings of this job",
      changes: Object.keys(p),
    };
  const set = {
    verificationRequired: p.verification_required ?? cur?.verificationRequired ?? false,
    requireBackgroundCheck: p.require_background_check ?? cur?.requireBackgroundCheck ?? false,
    checklistTemplateId:
      p.checklist_template_id !== undefined
        ? p.checklist_template_id
        : (cur?.checklistTemplateId ?? null),
    offerTemplateId:
      p.offer_template_id !== undefined ? p.offer_template_id : (cur?.offerTemplateId ?? null),
    referralBonusLabel:
      p.referral_bonus_label !== undefined
        ? p.referral_bonus_label
        : (cur?.referralBonusLabel ?? null),
  };
  const [row] = await actor.db
    .insert(jobHiringSettings)
    .values({ jobId, workspaceId: actor.workspaceId, ...set })
    .onConflictDoUpdate({ target: jobHiringSettings.jobId, set })
    .returning();
  await audit(
    actor,
    "job.hiring_settings_changed",
    "job",
    jobId,
    view(jobId, cur),
    view(jobId, row),
  );
  return view(jobId, row);
}
