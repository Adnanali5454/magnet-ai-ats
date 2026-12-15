/** Shared helpers for offers: loading with the data scope, the view (pay hidden from roles without the privilege), events, system actor. */
import { and, asc, desc, eq, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { applications, candidates, jobs, offerApprovals, offerEvents, offers } from "../db/schema";
import { E, need, uuidOr404, type Actor } from "../ats/ctx";
import { applicationScope, canComp } from "../ats/access";
import { aadCandidate, decField } from "../ats/pii";
import { aliasOf, blindedApplications } from "../screening/blind";
import { decryptComp, decryptLetter, readCounters } from "./comp";

export type OfferRow = typeof offers.$inferSelect;

/** The actor used for things nobody clicked: a webhook from HRIS, a timer, an owner-approved automation rule. */
export function systemActor(db: Db, workspaceId: string, label: string): Actor {
  return {
    db,
    workspaceId,
    userId: null,
    email: "system@magnet.invalid",
    name: label,
    roles: ["magnet_admin"],
    label,
  };
}

export async function nextOfferCode(db: Db, workspaceId: string): Promise<string> {
  const [r] = await db.execute<{ n: number }>(
    sql`select count(*)::int n from offers where workspace_id = ${workspaceId}`,
  );
  return `OFR-${String((r?.n ?? 0) + 1).padStart(4, "0")}`;
}

export async function addOfferEvent(
  db: Db,
  workspaceId: string,
  offerId: string,
  type: string,
  actorLabel: string | null,
  data: Record<string, unknown> = {},
) {
  await db.insert(offerEvents).values({ workspaceId, offerId, type, actorLabel, data });
}

/** Name and e-mail of the person behind a candidate row (decrypted). Used to message the candidate and to sign. */
export async function candidateContact(db: Db, candidateId: string) {
  const [c] = await db
    .select({
      id: candidates.id,
      name: candidates.fullName,
      emailEnc: candidates.emailEnc,
      phoneEnc: candidates.phoneEnc,
    })
    .from(candidates)
    .where(eq(candidates.id, candidateId));
  if (!c) return null;
  return {
    id: c.id,
    name: c.name,
    email: decField(c.emailEnc, aadCandidate(c.id, "email")),
    phone: decField(c.phoneEnc, aadCandidate(c.id, "phone")),
  };
}

/** One offer the actor may see. Throws 404 when the application is outside their scope (same answer as "no such offer"). */
export async function loadOffer(actor: Actor, id: string): Promise<OfferRow> {
  need(actor, "offers.view");
  const scope = applicationScope(actor, "applications");
  const [o] = await actor.db
    .select()
    .from(offers)
    .where(
      and(
        eq(offers.id, uuidOr404(id, "offer")),
        eq(offers.workspaceId, actor.workspaceId),
        scope
          ? sql`exists (select 1 from applications where applications.id = ${offers.applicationId} and ${scope})`
          : undefined,
      ),
    );
  if (!o) throw E.notFound("No such offer");
  return o;
}

export async function approvalsOf(db: Db, o: OfferRow) {
  return db
    .select()
    .from(offerApprovals)
    .where(and(eq(offerApprovals.offerId, o.id), eq(offerApprovals.round, o.version)))
    .orderBy(asc(offerApprovals.step));
}

/** Compact line for lists: never any pay. */
export async function offerRows(actor: Actor, rows: OfferRow[]) {
  const appIds = rows.map((r) => r.applicationId);
  const blinded = await blindedApplications(actor.db, actor, appIds);
  const jobRows = rows.length
    ? await actor.db
        .select({ id: jobs.id, title: jobs.title, code: jobs.code })
        .from(jobs)
        .where(
          sql`${jobs.id} in (${sql.join(
            rows.map((r) => sql`${r.jobId}::uuid`),
            sql`, `,
          )})`,
        )
    : [];
  const candRows = rows.length
    ? await actor.db
        .select({ id: candidates.id, name: candidates.fullName })
        .from(candidates)
        .where(
          sql`${candidates.id} in (${sql.join(
            rows.map((r) => sql`${r.candidateId}::uuid`),
            sql`, `,
          )})`,
        )
    : [];
  const jobById = new Map(jobRows.map((j) => [j.id, j]));
  const nameById = new Map(candRows.map((c) => [c.id, c.name]));
  return rows.map((o) => ({
    id: o.id,
    code: o.code,
    status: o.status,
    version: o.version,
    application_id: o.applicationId,
    candidate_id: o.candidateId,
    candidate_name: blinded.has(o.applicationId)
      ? aliasOf(o.applicationId)
      : (nameById.get(o.candidateId) ?? ""),
    job_id: o.jobId,
    job_title: jobById.get(o.jobId)?.title ?? "",
    designation: o.designation,
    department: o.department,
    joining_date: o.joiningDate,
    valid_until: o.validUntil?.toISOString() ?? null,
    sent_at: o.sentAt?.toISOString() ?? null,
    signed_at: o.signedAt?.toISOString() ?? null,
    handoff_status: o.handoffStatus,
    candidate_response: o.candidateResponse,
    created_at: o.createdAt.toISOString(),
  }));
}

/**
 * Full offer for the detail page and API. Pay (compensation, the letter text and the counter offer messages) only appears for roles with
 * the compensation privilege; everyone else gets `compensation: null` and `pay_hidden: true`.
 */
export async function offerView(actor: Actor, o: OfferRow) {
  const [base] = await offerRows(actor, [o]);
  const approvals = await approvalsOf(actor.db, o);
  const showPay = canComp(actor);
  const events = await actor.db
    .select()
    .from(offerEvents)
    .where(eq(offerEvents.offerId, o.id))
    .orderBy(desc(offerEvents.createdAt))
    .limit(100);
  return {
    ...base,
    template_id: o.templateId,
    grade: o.grade,
    location: o.location,
    employment_type: o.employmentType,
    reports_to: o.reportsTo,
    probation_months: o.probationMonths,
    notice_period_days: o.noticePeriodDays,
    current_step: o.currentStep,
    approvals: approvals.map((a) => ({
      id: a.id,
      step: a.step,
      key: a.stepKey,
      label: a.label,
      role: a.approverRole,
      status: a.status,
      decided_by: a.decidedBy,
      decided_at: a.decidedAt?.toISOString() ?? null,
      decided_via: a.decidedVia,
      comment: a.comment,
    })),
    submitted_at: o.submittedAt?.toISOString() ?? null,
    approved_at: o.approvedAt?.toISOString() ?? null,
    viewed_at: o.viewedAt?.toISOString() ?? null,
    declined_at: o.declinedAt?.toISOString() ?? null,
    decline_reason: o.declineReason,
    candidate_responded_at: o.candidateRespondedAt?.toISOString() ?? null,
    verification_override: o.verificationOverride,
    handoff: {
      status: o.handoffStatus,
      error: o.handoffError,
      at: o.handoffAt?.toISOString() ?? null,
    },
    hris: {
      job_opening: o.hrisJobOpening,
      applicant: o.hrisApplicant,
      offer: o.hrisOffer,
      signature_request: o.hrisSignatureRequest,
      onboarding: o.hrisOnboarding,
      employee: o.hrisEmployee,
    },
    pay_hidden: !showPay,
    compensation: showPay ? decryptComp(o.id, o.compEnc) : null,
    letter: showPay ? decryptLetter(o.id, o.letterEnc) : null,
    counters: showPay ? readCounters(o.id, o.countersEnc) : [],
    events: events.map((e) => ({
      id: e.id,
      type: e.type,
      actor: e.actorLabel,
      data: e.data,
      at: e.createdAt.toISOString(),
    })),
  };
}

export async function loadApplicationForOffer(actor: Actor, applicationId: string) {
  const [a] = await actor.db
    .select()
    .from(applications)
    .where(
      and(
        eq(applications.id, uuidOr404(applicationId, "application")),
        eq(applications.workspaceId, actor.workspaceId),
        applicationScope(actor, "applications"),
      ),
    );
  if (!a) throw E.notFound("No such application");
  const [job] = await actor.db.select().from(jobs).where(eq(jobs.id, a.jobId));
  return { a, job };
}
