/** Offer analytics (plan 7.10): acceptance rate, time to accept, decline reasons, counter offers. Counts only, no pay. */
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { offerEvents, offers } from "../db/schema";
import { need, type Actor } from "../ats/ctx";
import { applicationScope } from "../ats/access";

export async function offerAnalytics(actor: Actor, f: { since?: string; job_id?: string } = {}) {
  need(actor, "offers.view");
  need(actor, "reports.view");
  const scope = applicationScope(actor, "applications");
  const since = f.since ? new Date(f.since) : new Date(Date.now() - 180 * 86_400_000);
  const rows = await actor.db
    .select()
    .from(offers)
    .where(
      and(
        eq(offers.workspaceId, actor.workspaceId),
        inArray(offers.status, ["sent", "viewed", "signed", "declined", "expired", "withdrawn"]),
        gte(offers.sentAt, since),
        f.job_id ? eq(offers.jobId, f.job_id) : undefined,
        scope
          ? sql`exists (select 1 from applications where applications.id = ${offers.applicationId} and ${scope})`
          : undefined,
      ),
    );
  const by = (s: string) => rows.filter((r) => r.status === s).length;
  const signed = rows.filter((r) => r.status === "signed" && r.sentAt && r.signedAt);
  const hours = signed.map((r) => (r.signedAt!.getTime() - r.sentAt!.getTime()) / 3_600_000);
  const decided = by("signed") + by("declined") + by("expired");
  const reasons = new Map<string, number>();
  for (const r of rows.filter((x) => x.status === "declined" && x.declineReason)) {
    const k = r.declineReason!.trim().toLowerCase().slice(0, 80);
    reasons.set(k, (reasons.get(k) ?? 0) + 1);
  }
  const ids = rows.map((r) => r.id);
  const counters = ids.length
    ? await actor.db
        .select({ offerId: offerEvents.offerId })
        .from(offerEvents)
        .where(and(inArray(offerEvents.offerId, ids), eq(offerEvents.type, "counter_received")))
    : [];
  return {
    since: since.toISOString(),
    sent: rows.length,
    signed: by("signed"),
    declined: by("declined"),
    expired: by("expired"),
    withdrawn: by("withdrawn"),
    open: by("sent") + by("viewed"),
    acceptance_rate: decided ? Math.round((by("signed") / decided) * 1000) / 10 : null,
    avg_hours_to_sign: hours.length
      ? Math.round((hours.reduce((a, b) => a + b, 0) / hours.length) * 10) / 10
      : null,
    decline_reasons: [...reasons.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([reason, count]) => ({ reason, count })),
    offers_with_counter: new Set(counters.map((c) => c.offerId)).size,
  };
}
