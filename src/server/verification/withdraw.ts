/** A candidate withdrew a verification consent: whatever still runs on the strength of it stops. */
import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "../db/client";
import { backgroundChecks } from "../db/schema";
import { writeAudit } from "../services/audit";
import { cancelOpenVerifications } from "./employer";
import { getBackgroundVendor } from "./vendors/types";
import type { VerificationPurpose } from "./consent";

export async function onConsentWithdrawn(
  db: Db,
  workspaceId: string,
  candidateId: string,
  purpose: VerificationPurpose,
) {
  const out = { employer_checks_cancelled: 0, background_checks_cancelled: 0 };
  if (purpose === "verification")
    out.employer_checks_cancelled = await cancelOpenVerifications(db, workspaceId, candidateId);
  if (purpose === "background_check") {
    const running = await db
      .select()
      .from(backgroundChecks)
      .where(
        and(
          eq(backgroundChecks.workspaceId, workspaceId),
          eq(backgroundChecks.candidateId, candidateId),
          inArray(backgroundChecks.status, ["requested", "in_progress"]),
        ),
      );
    for (const b of running) {
      const v = getBackgroundVendor(b.vendor);
      if (v?.cancel && b.vendorRef) await v.cancel(b.vendorRef).catch(() => undefined);
      await db
        .update(backgroundChecks)
        .set({ status: "cancelled" })
        .where(eq(backgroundChecks.id, b.id));
      await writeAudit(db, {
        workspaceId,
        actorLabel: "consent withdrawn",
        action: "background_check.cancelled_no_consent",
        entityType: "application",
        entityId: b.applicationId,
        after: { check_id: b.id },
      });
      out.background_checks_cancelled++;
    }
  }
  return out;
}
