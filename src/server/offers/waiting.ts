/** The Home number "offers waiting for you": steps you can approve plus approved offers you can send. */
import { and, eq, inArray, sql } from "drizzle-orm";
import { offerApprovals, offers } from "../db/schema";
import { has, type Actor } from "../ats/ctx";
import { applicationScope } from "../ats/access";
import { can } from "@/lib/roles";

export async function offersWaiting(actor: Actor): Promise<number> {
  const scope = applicationScope(actor, "applications");
  const visible = scope
    ? sql`exists (select 1 from applications where applications.id = ${offers.applicationId} and ${scope})`
    : undefined;
  let n = 0;
  if (can(actor.roles, "offers.approve")) {
    const rows = await actor.db
      .select({ role: offerApprovals.approverRole, submittedBy: offers.submittedBy })
      .from(offers)
      .innerJoin(
        offerApprovals,
        and(
          eq(offerApprovals.offerId, offers.id),
          eq(offerApprovals.round, offers.version),
          eq(offerApprovals.step, offers.currentStep),
          eq(offerApprovals.status, "pending"),
        ),
      )
      .where(
        and(
          eq(offers.workspaceId, actor.workspaceId),
          eq(offers.status, "pending_approval"),
          visible,
        ),
      );
    n += rows.filter(
      (r) =>
        r.submittedBy !== actor.userId &&
        (has(actor, r.role as never) || has(actor, "magnet_admin")),
    ).length;
  }
  if (can(actor.roles, "offers.send")) {
    const rows = await actor.db
      .select({ id: offers.id })
      .from(offers)
      .where(
        and(
          eq(offers.workspaceId, actor.workspaceId),
          inArray(offers.status, ["approved"]),
          visible,
        ),
      );
    n += rows.length;
  }
  return n;
}
