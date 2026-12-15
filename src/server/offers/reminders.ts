/** Nudges for approvers: a Teams reminder when an approval step has waited a day (and again after another day). */
import { and, eq, lt, or, isNull } from "drizzle-orm";
import type { Db } from "../db/client";
import { offerApprovals, offers } from "../db/schema";
import { systemActor } from "./common";
import { notifyApprovers } from "./service";

export async function remindApprovers(db: Db, workspaceId: string, now = new Date()) {
  const dayAgo = new Date(now.getTime() - 24 * 3_600_000);
  const rows = await db
    .select({ o: offers, a: offerApprovals })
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
        eq(offers.workspaceId, workspaceId),
        eq(offers.status, "pending_approval"),
        lt(offerApprovals.notifiedAt, dayAgo),
        or(isNull(offerApprovals.reminderAt), lt(offerApprovals.reminderAt, dayAgo)),
      ),
    );
  const sys = systemActor(db, workspaceId, "timer");
  let reminded = 0;
  for (const { o, a } of rows) {
    await notifyApprovers(sys, o, a, "reminder");
    reminded++;
  }
  return { reminded };
}
