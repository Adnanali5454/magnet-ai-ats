/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Test as a stage rule (plan 7.15). A test can be attached to one stage of its job:
 *   invite_on_enter         : when an application moves into the stage, the candidate gets the test link (once).
 *   require_before_leaving  : the application cannot move forward until the test is completed (a Magnet Admin may override with a reason,
 *                             the same way as the scorecard rule). It never rejects anyone.
 * The score never moves anyone by itself; that is the separate owner switch in setAutoAdvance.
 */
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client";
import { assessmentInvites, assessments } from "../db/schema";
import { audit, E, type Actor } from "../ats/ctx";
import { loadAssessment, view } from "./builder";
import { createInvites } from "./invites";
import { errorFields, log } from "../log";

export const StageRuleInput = z.object({
  stage_id: z.string().uuid().nullable(),
  invite_on_enter: z.boolean().default(true),
  require_before_leaving: z.boolean().default(false),
  channel: z.enum(["link", "email", "whatsapp"]).default("email"),
  expires_in_days: z.number().int().min(1).max(60).optional(),
});
export type StageRuleInput = z.input<typeof StageRuleInput>;

export interface StageRule {
  stage_id?: string;
  invite_on_enter?: boolean;
  require_before_leaving?: boolean;
  channel?: "link" | "email" | "whatsapp";
  expires_in_days?: number;
}

export async function setStageRule(
  actor: Actor,
  id: string,
  raw: StageRuleInput,
  opts: { dryRun?: boolean } = {},
) {
  const a = await loadAssessment(actor, id, "assessments.manage");
  const input = StageRuleInput.parse(raw);
  if (input.stage_id) {
    if (!a.jobId) throw E.invalid("Connect the test to a job first");
    const st = await actor.db.execute<{ id: string }>(
      sql`select id from job_stages where job_id = ${a.jobId} and id = ${input.stage_id}`,
    );
    if (![...st].length) throw E.invalid("That stage is not part of the job");
  }
  const value: StageRule = input.stage_id
    ? {
        stage_id: input.stage_id,
        invite_on_enter: input.invite_on_enter,
        require_before_leaving: input.require_before_leaving,
        channel: input.channel,
        expires_in_days: input.expires_in_days,
      }
    : {};
  if (opts.dryRun)
    return { dry_run: true, would: input.stage_id ? "attach to the stage" : "remove the rule" };
  const [row] = await actor.db
    .update(assessments)
    .set({ stageRule: value })
    .where(eq(assessments.id, a.id))
    .returning();
  await audit(actor, "assessment.stage_rule_set", "assessment", a.id, a.stageRule, value);
  return view(row);
}

async function rulesFor(db: Db, workspaceId: string, jobId: string, stageId: string) {
  const rows = await db
    .select()
    .from(assessments)
    .where(
      and(
        eq(assessments.workspaceId, workspaceId),
        eq(assessments.jobId, jobId),
        eq(assessments.status, "published"),
        sql`${assessments.stageRule}->>'stage_id' = ${stageId}`,
      ),
    );
  return rows.map((a) => ({ a, rule: a.stageRule as StageRule }));
}

/** Names of tests that must be completed before the application leaves the stage. */
export async function outstandingTests(
  db: Db,
  workspaceId: string,
  applicationId: string,
  jobId: string,
  stageId: string,
): Promise<string[]> {
  const out: string[] = [];
  for (const { a, rule } of await rulesFor(db, workspaceId, jobId, stageId)) {
    if (!rule.require_before_leaving) continue;
    const [done] = await db
      .select({ id: assessmentInvites.id })
      .from(assessmentInvites)
      .where(
        and(
          eq(assessmentInvites.assessmentId, a.id),
          eq(assessmentInvites.applicationId, applicationId),
          eq(assessmentInvites.status, "completed"),
        ),
      )
      .limit(1);
    if (!done) out.push(a.name);
  }
  return out;
}

/**
 * Called after an application entered a stage. Sends the invite of each test attached to the stage. A failure here is logged and never
 * blocks the move. The mover may be a coordinator; the rule was set by a manager, so the invite is made with recruiter rights.
 */
export async function onStageEntered(
  actor: Actor,
  applicationId: string,
  jobId: string,
  stageId: string,
) {
  try {
    const rules = await rulesFor(actor.db, actor.workspaceId, jobId, stageId);
    for (const { a, rule } of rules) {
      if (!rule.invite_on_enter) continue;
      const sys: Actor = { ...actor, roles: ["recruiter"] };
      const r: any = await createInvites(sys, a.id, {
        application_ids: [applicationId],
        channel: rule.channel ?? "email",
        expires_in_days: rule.expires_in_days,
      });
      await audit(actor, "assessment.invited_by_stage_rule", "assessment", a.id, undefined, {
        application_id: applicationId,
        invited: r.invited,
        skipped: r.skipped,
      });
    }
  } catch (e) {
    log.warn("assessment stage rule failed", errorFields(e));
  }
}
