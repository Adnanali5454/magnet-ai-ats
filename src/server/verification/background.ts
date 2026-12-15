/**
 * Background checks through one vendor adapter. Rules: the candidate's consent is recorded first; only a switched-on vendor (Connector Control
 * Center) can be used; a result is information, a person reads it and records a decision; nothing here rejects or holds a candidate.
 */
import { parseIn } from "../offers/parse";
import { and, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client";
import { applications, backgroundChecks, connectors } from "../db/schema";
import { E, audit, fire, has, need, uuidOr404, type Actor } from "../ats/ctx";
import { applicationScope } from "../ats/access";
import { candidateContact } from "../offers/common";
import { hasConsent, recordConsent } from "./consent";
import {
  allBackgroundVendors,
  getBackgroundVendor,
  type BackgroundVendor,
  type VendorStatus,
} from "./vendors/types";
import "./vendors/sandbox";

export const OrderInput = z.object({
  package: z.string().max(40).default("standard"),
  /** a person confirms the candidate agreed (for example by email). Without it the candidate must have ticked the consent in the portal. */
  consent_recorded_by_staff: z.boolean().default(false),
});

export async function activeVendor(db: Db, workspaceId: string): Promise<BackgroundVendor | null> {
  for (const v of allBackgroundVendors()) {
    if (
      v.sandbox &&
      process.env.NODE_ENV === "production" &&
      process.env.BGV_ALLOW_SANDBOX !== "on"
    )
      continue;
    const [c] = await db
      .select({ enabled: connectors.enabled })
      .from(connectors)
      .where(and(eq(connectors.workspaceId, workspaceId), eq(connectors.type, `bgv_${v.id}`)));
    if (c?.enabled) return v;
  }
  return null;
}

type Row = typeof backgroundChecks.$inferSelect;
const view = (actor: Actor, b: Row) => {
  const detail = has(actor, "magnet_admin", "recruiter", "coordinator");
  const v = getBackgroundVendor(b.vendor);
  return {
    id: b.id,
    application_id: b.applicationId,
    vendor: b.vendor,
    vendor_label: v?.label ?? b.vendor,
    sandbox: v?.sandbox ?? false,
    package: b.package,
    status: b.status,
    result: b.result,
    lines: detail ? ((b.summary as unknown[]) ?? []) : [],
    reviewed: !!b.reviewedBy,
    review_note: detail ? b.reviewNote : null,
    reviewed_at: b.reviewedAt?.toISOString() ?? null,
    error: b.error,
    created_at: b.createdAt.toISOString(),
    updated_at: b.updatedAt.toISOString(),
  };
};

async function appFor(actor: Actor, applicationId: string) {
  const [a] = await actor.db
    .select({
      id: applications.id,
      candidateId: applications.candidateId,
      jobId: applications.jobId,
    })
    .from(applications)
    .where(
      and(
        eq(applications.id, uuidOr404(applicationId, "application")),
        eq(applications.workspaceId, actor.workspaceId),
        applicationScope(actor, "applications"),
      ),
    );
  if (!a) throw E.notFound("No such application");
  return a;
}

export async function listBackgroundChecks(actor: Actor, applicationId: string) {
  need(actor, "verification.view");
  const a = await appFor(actor, applicationId);
  const rows = await actor.db
    .select()
    .from(backgroundChecks)
    .where(eq(backgroundChecks.applicationId, a.id))
    .orderBy(desc(backgroundChecks.createdAt));
  const vendor = await activeVendor(actor.db, actor.workspaceId);
  return {
    background_checks: rows.map((b) => view(actor, b)),
    vendor: vendor
      ? { id: vendor.id, label: vendor.label, sandbox: vendor.sandbox, packages: vendor.packages }
      : null,
  };
}

export async function orderBackgroundCheck(
  actor: Actor,
  applicationId: string,
  input: z.input<typeof OrderInput>,
  opts: { dryRun?: boolean; human?: boolean } = {},
) {
  need(actor, "verification.manage");
  const p = parseIn(OrderInput, input);
  const a = await appFor(actor, applicationId);
  const vendor = await activeVendor(actor.db, actor.workspaceId);
  if (!vendor)
    throw E.conflict(
      "No background check vendor is switched on. A Magnet Admin can switch one on under Integrations.",
    );
  if (!vendor.packages.some((x) => x.key === p.package))
    throw E.invalid(
      `Unknown package "${p.package}". Choose one of: ${vendor.packages.map((x) => x.key).join(", ")}`,
    );
  const consent = await hasConsent(actor.db, a.candidateId, "background_check");
  if (!consent && !p.consent_recorded_by_staff)
    throw E.conflict(
      "The candidate has not agreed to a background check yet. Ask them to tick it in their portal, or confirm you hold their written agreement.",
    );
  // "I hold their written agreement" is a person's statement: only a person in the web app makes it, an API key or agent cannot
  if (!consent && !opts.human && !opts.dryRun)
    throw E.forbidden(
      "Confirming the candidate's written agreement needs a person in the Magnet web app. Ask the candidate to tick it in their portal instead.",
    );
  const [live] = await actor.db
    .select({ id: backgroundChecks.id })
    .from(backgroundChecks)
    .where(
      and(
        eq(backgroundChecks.applicationId, a.id),
        inArray(backgroundChecks.status, ["requested", "in_progress"]),
      ),
    );
  if (live) throw E.conflict("A background check is already running for this application");
  if (opts.dryRun)
    return {
      dry_run: true,
      would: `Order the ${p.package} package from ${vendor.label}`,
      sandbox: vendor.sandbox,
      consent: consent ? "on file" : "confirmed by you",
      requires_web_session: !consent && !opts.human,
    };
  if (!consent)
    await recordConsent(actor.db, actor.workspaceId, a.candidateId, "background_check", "staff");
  const cand = await candidateContact(actor.db, a.candidateId);
  const [row] = await actor.db
    .insert(backgroundChecks)
    .values({
      workspaceId: actor.workspaceId,
      applicationId: a.id,
      candidateId: a.candidateId,
      vendor: vendor.id,
      package: p.package,
      status: "requested",
      requestedBy: actor.userId,
    })
    .returning();
  try {
    const o = await vendor.order({
      reference: row.id,
      package: p.package,
      candidate: { name: cand?.name ?? "", email: cand?.email ?? null },
    });
    const [upd] = await actor.db
      .update(backgroundChecks)
      .set({ vendorRef: o.vendorRef, status: o.status })
      .where(eq(backgroundChecks.id, row.id))
      .returning();
    await audit(actor, "background_check.ordered", "application", a.id, undefined, {
      vendor: vendor.id,
      package: p.package,
      check_id: row.id,
    });
    await fire(actor, "verification.background_updated", {
      application_id: a.id,
      candidate_id: a.candidateId,
      check_id: row.id,
      status: upd.status,
    });
    return view(actor, upd);
  } catch (e) {
    const msg = e instanceof Error ? e.message.slice(0, 300) : "failed";
    await actor.db
      .update(backgroundChecks)
      .set({ status: "failed", error: msg })
      .where(eq(backgroundChecks.id, row.id));
    throw E.conflict(`The vendor did not take the order: ${msg}`);
  }
}

/** Forward only: a late or replayed "in progress" never undoes a "complete". Failed and cancelled are final for that row. */
const RANK: Record<string, number> = {
  requested: 0,
  in_progress: 1,
  complete: 2,
  failed: 2,
  cancelled: 3,
};

/**
 * Applies a vendor answer. Safe to repeat: the same vendor event id changes nothing, and an older state never replaces a newer one.
 * When the result or the lines change, the person's earlier reading no longer applies: the review is cleared and the gate closes again
 * until a person reads the new result (a later "adverse" after "cleared" reopens the gate).
 */
export async function applyVendorStatus(
  db: Db,
  workspaceId: string,
  b: Row,
  s: VendorStatus,
  via: string,
) {
  if (s.eventId && b.lastEventId === s.eventId) return b;
  if (b.status === "cancelled" || b.status === "failed") return b;
  if ((RANK[s.status] ?? 0) < (RANK[b.status] ?? 0)) return b;
  const nextResult = s.result ?? b.result;
  const nextLines = s.lines ?? b.summary;
  const changed =
    s.status !== b.status ||
    nextResult !== b.result ||
    JSON.stringify(nextLines ?? null) !== JSON.stringify(b.summary ?? null);
  const reopen = changed && (!!b.reviewedBy || !!b.reviewedAt);
  const [upd] = await db
    .update(backgroundChecks)
    .set({
      status: s.status,
      result: nextResult,
      summary: nextLines,
      lastEventId: s.eventId ?? b.lastEventId,
      error: null,
      ...(reopen ? { reviewedBy: null, reviewedAt: null, reviewNote: null } : {}),
    })
    // compare and set: two deliveries racing on the same row cannot both write from the same old state
    .where(and(eq(backgroundChecks.id, b.id), eq(backgroundChecks.status, b.status)))
    .returning();
  if (!upd) {
    const [cur] = await db.select().from(backgroundChecks).where(eq(backgroundChecks.id, b.id));
    return cur ?? b;
  }
  if (upd.status !== b.status || upd.result !== b.result) {
    await audit(
      { db, workspaceId, userId: null, label: via } as Actor,
      "background_check.updated",
      "application",
      b.applicationId,
      { status: b.status, result: b.result },
      { status: upd.status, result: upd.result, review_reset: reopen },
    );
    await fire({ db, workspaceId } as Actor, "verification.background_updated", {
      application_id: b.applicationId,
      candidate_id: b.candidateId,
      check_id: b.id,
      status: upd.status,
      result: upd.result ?? null,
    });
  }
  return upd;
}

export async function refreshBackgroundCheck(actor: Actor, id: string) {
  need(actor, "verification.manage");
  const [b] = await actor.db
    .select()
    .from(backgroundChecks)
    .where(
      and(
        eq(backgroundChecks.id, uuidOr404(id, "check")),
        eq(backgroundChecks.workspaceId, actor.workspaceId),
      ),
    );
  if (!b) throw E.notFound("No such background check");
  await appFor(actor, b.applicationId);
  if (!b.vendorRef || ["complete", "cancelled", "failed"].includes(b.status)) return view(actor, b);
  const v = getBackgroundVendor(b.vendor);
  if (!v) throw E.conflict("The vendor of this check is no longer available");
  const s = await v.status(b.vendorRef);
  return view(actor, await applyVendorStatus(actor.db, actor.workspaceId, b, s, actor.label));
}

/** The timer: read every unfinished check once. */
export async function pollBackgroundChecks(db: Db, workspaceId: string) {
  const rows = await db
    .select()
    .from(backgroundChecks)
    .where(
      and(
        eq(backgroundChecks.workspaceId, workspaceId),
        eq(backgroundChecks.status, "in_progress"),
      ),
    );
  let updated = 0;
  for (const b of rows) {
    const v = getBackgroundVendor(b.vendor);
    if (!v || !b.vendorRef) continue;
    try {
      const s = await v.status(b.vendorRef);
      const upd = await applyVendorStatus(db, workspaceId, b, s, "timer");
      if (upd.status !== b.status) updated++;
    } catch {
      /* next round */
    }
  }
  return { checked: rows.length, updated };
}

export async function reviewBackgroundCheck(
  actor: Actor,
  id: string,
  decision: "cleared" | "concern",
  note: string,
  opts: { dryRun?: boolean; human: boolean },
) {
  need(actor, "verification.manage");
  if (!opts.human)
    throw E.forbidden(
      "A person must read the background check result and record the decision in the Magnet web app.",
    );
  const [b] = await actor.db
    .select()
    .from(backgroundChecks)
    .where(
      and(
        eq(backgroundChecks.id, uuidOr404(id, "check")),
        eq(backgroundChecks.workspaceId, actor.workspaceId),
      ),
    );
  if (!b) throw E.notFound("No such background check");
  await appFor(actor, b.applicationId);
  if (b.status !== "complete") throw E.conflict("The check is not finished yet");
  if (!note.trim()) throw E.invalid("Write a short note for the record");
  if (opts.dryRun)
    return { dry_run: true, would: `Record "${decision}" for this background check` };
  // "concern" keeps the gate closed: reviewedBy stays empty, so a person has to look again or the offer is overridden with a reason
  const set =
    decision === "cleared"
      ? { reviewedBy: actor.userId, reviewedAt: new Date(), reviewNote: note.trim() }
      : { reviewedBy: null, reviewedAt: new Date(), reviewNote: `Concern: ${note.trim()}` };
  const [upd] = await actor.db
    .update(backgroundChecks)
    .set(set)
    .where(eq(backgroundChecks.id, b.id))
    .returning();
  await audit(
    actor,
    "background_check.reviewed",
    "application",
    b.applicationId,
    { result: b.result },
    { decision },
  );
  return view(actor, upd);
}

export async function cancelBackgroundCheck(
  actor: Actor,
  id: string,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "verification.manage");
  const [b] = await actor.db
    .select()
    .from(backgroundChecks)
    .where(
      and(
        eq(backgroundChecks.id, uuidOr404(id, "check")),
        eq(backgroundChecks.workspaceId, actor.workspaceId),
      ),
    );
  if (!b) throw E.notFound("No such background check");
  await appFor(actor, b.applicationId);
  if (!["requested", "in_progress"].includes(b.status))
    throw E.conflict("Only a running check can be cancelled");
  if (opts.dryRun) return { dry_run: true, would: "Cancel this background check" };
  const v = getBackgroundVendor(b.vendor);
  if (v?.cancel && b.vendorRef) await v.cancel(b.vendorRef).catch(() => undefined);
  const [upd] = await actor.db
    .update(backgroundChecks)
    .set({ status: "cancelled" })
    .where(eq(backgroundChecks.id, b.id))
    .returning();
  await audit(actor, "background_check.cancelled", "application", b.applicationId);
  return view(actor, upd);
}

/** POST /api/hooks/bgv/:vendor (vendors that call back): the vendor adapter verifies the request itself. */
export async function receiveVendorWebhook(
  db: Db,
  workspaceId: string,
  vendorId: string,
  raw: string,
  headers: Headers,
) {
  const v = getBackgroundVendor(vendorId);
  if (!v?.parseWebhook) return { status: 404 };
  const parsed = v.parseWebhook(raw, headers);
  if (!parsed) return { status: 401 };
  const [b] = await db
    .select()
    .from(backgroundChecks)
    .where(
      and(
        eq(backgroundChecks.workspaceId, workspaceId),
        eq(backgroundChecks.vendor, vendorId),
        eq(backgroundChecks.vendorRef, parsed.vendorRef),
      ),
    );
  if (!b) return { status: 200, ignored: true };
  await applyVendorStatus(db, workspaceId, b, parsed.status, `vendor:${vendorId}`);
  return { status: 200 };
}
