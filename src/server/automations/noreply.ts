/** "No reply in N hours": looks for messages a workflow sent that nobody answered, and starts the workflows that wait for that. */
import { and, desc, eq, inArray, isNull, lte, ne } from "drizzle-orm";
import type { Db } from "../db/client";
import { applications, automationEffects, automationWorkflows } from "../db/schema";
import { dispatchEvent } from "./dispatch";

export async function scanNoReply(db: Db, now = new Date()): Promise<number> {
  const wfs = await db
    .select()
    .from(automationWorkflows)
    .where(
      and(
        eq(automationWorkflows.status, "on"),
        eq(automationWorkflows.killed, false),
        eq(automationWorkflows.triggerType, "no_reply"),
      ),
    );
  let fired = 0;
  for (const wf of wfs) {
    const hours = Number((wf.triggerConfig as { hours?: number })?.hours ?? 48);
    const cutoff = new Date(now.getTime() - hours * 3_600_000);
    const rows = await db
      .select()
      .from(automationEffects)
      .where(
        and(
          eq(automationEffects.workspaceId, wf.workspaceId),
          eq(automationEffects.kind, "send_message"),
          eq(automationEffects.status, "done"),
          isNull(automationEffects.repliedAt),
          isNull(automationEffects.noReplyFiredAt),
          lte(automationEffects.createdAt, cutoff),
          ne(automationEffects.workflowId, wf.id),
        ),
      )
      .limit(200);
    const seen = new Set<string>();
    for (const e of rows) {
      if (!e.candidateId || seen.has(e.candidateId)) continue;
      seen.add(e.candidateId);
      const [a] = await db
        .select({ id: applications.id })
        .from(applications)
        .where(and(eq(applications.candidateId, e.candidateId), eq(applications.status, "active")))
        .orderBy(desc(applications.lastActivityAt))
        .limit(1);
      const made = await dispatchEvent(
        db,
        wf.workspaceId,
        "automation.no_reply",
        {
          candidate_id: e.candidateId,
          application_id: a?.id ?? null,
          channel: e.channel,
          hours,
          workflow_id: wf.id,
        },
        { eventId: `noreply_${e.id}_${wf.id}` },
      );
      fired += made.length;
      await db
        .update(automationEffects)
        .set({ noReplyFiredAt: now })
        .where(
          and(
            eq(automationEffects.candidateId, e.candidateId),
            eq(automationEffects.kind, "send_message"),
            inArray(
              automationEffects.id,
              rows.filter((r) => r.candidateId === e.candidateId).map((r) => r.id),
            ),
          ),
        );
    }
  }
  return fired;
}
