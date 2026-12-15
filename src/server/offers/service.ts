/**
 * Offers: build, approve, send, withdraw. Rules (plan 7.10, owner decisions 1A #11):
 *   - HR approves every offer; approving, sending and handing off need a person in the web app (`human`), never an API key or an agent.
 *   - Pay is encrypted and only roles with the compensation privilege ever see it.
 *   - Sending creates the Job Applicant, Job Offer and Signature Request in HRIS through the bridge (idempotent).
 *   - Nothing here moves a candidate to Hired.
 */
import { parseIn } from "./parse";
import { and, desc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { applications, offerApprovals, offerTemplates, offers } from "../db/schema";
import {
  E,
  audit,
  fire,
  has,
  need,
  patchOf,
  uuidOr404,
  isUniqueViolation,
  type Actor,
} from "../ats/ctx";
import { applicationScope, canComp } from "../ats/access";
import { blindedApplications } from "../screening/blind";
import { appUrl } from "../env";
import { sayToCandidate } from "../portal/messages";
import { verificationGate, hiringSettingsFor } from "../verification/gate";
import { OPEN_OFFER_STATUSES, compProblem, type Compensation } from "@/lib/offers";
import {
  CompInput,
  decryptComp,
  encryptComp,
  encryptLetter,
  letterDigest,
  readCounters,
  writeCounters,
} from "./comp";
import {
  addOfferEvent,
  approvalsOf,
  candidateContact,
  loadApplicationForOffer,
  loadOffer,
  nextOfferCode,
  offerRows,
  offerView,
  systemActor,
  type OfferRow,
} from "./common";
import { renderLetter } from "./letter";
import { getOfferSettings } from "./settings";
import { ensureDefaultTemplate } from "./templates";
import { closeLinksFor, createApprovalLinks } from "./links";
import { approvalCard, postTeamsCard, resultCard } from "./teams";
import { pushApplicant, pushOffer, pushVoid } from "./bridge-sync";

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use the format yyyy-mm-dd");

export const OfferInput = z.object({
  application_id: z.string().uuid(),
  template_id: z.string().uuid().nullable().optional(),
  designation: z.string().trim().min(1).max(120).optional(),
  department: z.string().trim().max(120).nullable().optional(),
  grade: z.string().trim().max(60).nullable().optional(),
  location: z.string().trim().max(120).nullable().optional(),
  employment_type: z.enum(["full_time", "intern", "contract"]).optional(),
  reports_to: z.string().trim().max(120).nullable().optional(),
  joining_date: dateStr.nullable().optional(),
  probation_months: z.number().int().min(0).max(12).default(3),
  notice_period_days: z.number().int().min(0).max(180).nullable().optional(),
  valid_until: z.string().datetime().nullable().optional(),
  compensation: CompInput,
});
export type OfferInputT = z.input<typeof OfferInput>;
export const OfferPatch = patchOf(OfferInput.omit({ application_id: true }));

const LIVE = ["draft", "pending_approval", "approved", "rejected", "sent", "viewed"] as const;

// ---- build ----------------------------------------------------------------------------------------------------------------------------

async function buildLetter(
  actor: Actor,
  o: Pick<
    OfferRow,
    | "designation"
    | "department"
    | "grade"
    | "location"
    | "joiningDate"
    | "probationMonths"
    | "validUntil"
    | "reportsTo"
  >,
  comp: Compensation,
  templateId: string | null,
  candidateName: string,
) {
  const settings = await getOfferSettings(actor.db, actor.workspaceId);
  let body = "";
  if (templateId) {
    const [t] = await actor.db
      .select()
      .from(offerTemplates)
      .where(eq(offerTemplates.id, templateId));
    body = t?.body ?? "";
  }
  return renderLetter(body, {
    candidate_name: candidateName,
    designation: o.designation,
    department: o.department ?? "",
    grade: o.grade ?? "",
    location: o.location ?? "",
    company: settings.company_name,
    joining_date: o.joiningDate ?? "",
    probation_months: String(o.probationMonths),
    valid_until: o.validUntil ? o.validUntil.toISOString().slice(0, 10) : "",
    reports_to: o.reportsTo ?? "",
    comp,
  });
}

async function resolveTemplate(actor: Actor, jobId: string, templateId?: string | null) {
  if (templateId) {
    const [t] = await actor.db
      .select()
      .from(offerTemplates)
      .where(
        and(eq(offerTemplates.id, templateId), eq(offerTemplates.workspaceId, actor.workspaceId)),
      );
    if (!t || !t.active) throw E.invalid("That letter template does not exist or is switched off");
    return t;
  }
  const hs = await hiringSettingsFor(actor.db, jobId);
  if (hs?.offerTemplateId) {
    const [t] = await actor.db
      .select()
      .from(offerTemplates)
      .where(eq(offerTemplates.id, hs.offerTemplateId));
    if (t?.active) return t;
  }
  return ensureDefaultTemplate(actor.db, actor.workspaceId);
}

export async function createOffer(
  actor: Actor,
  input: OfferInputT,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "offers.manage");
  const p = parseIn(OfferInput, input);
  const { a, job } = await loadApplicationForOffer(actor, p.application_id);
  if (a.status !== "active")
    throw E.conflict(`This application is ${a.status}. Reopen it before making an offer.`);
  if (["closed", "archived"].includes(job.status)) throw E.conflict("This job is closed");
  if ((await blindedApplications(actor.db, actor, [a.id])).has(a.id))
    throw E.conflict(
      "This application is blinded for you. Un-blind it first: an offer names the person.",
    );
  const [open] = await actor.db
    .select({ code: offers.code, status: offers.status })
    .from(offers)
    .where(
      and(
        eq(offers.applicationId, a.id),
        inArray(offers.status, OPEN_OFFER_STATUSES as unknown as string[]),
      ),
    );
  if (open)
    throw E.conflict(
      `Offer ${open.code} is still open (${open.status.replace("_", " ")}). Withdraw it first.`,
    );
  const comp = parseIn(CompInput, p.compensation) as Compensation;
  const why = compProblem(comp);
  if (why) throw E.invalid(why);
  const tpl = await resolveTemplate(actor, job.id, p.template_id);
  const settings = await getOfferSettings(actor.db, actor.workspaceId);
  const cand = await candidateContact(actor.db, a.candidateId);
  if (!cand) throw E.notFound("No such candidate");
  const validUntil = p.valid_until ? new Date(p.valid_until) : null;
  const draft = {
    designation: p.designation ?? job.designation ?? job.title,
    department: p.department ?? job.team ?? null,
    grade: p.grade ?? null,
    location: p.location ?? (job.locations as string[])[0] ?? null,
    joiningDate: p.joining_date ?? null,
    probationMonths: p.probation_months,
    reportsTo: p.reports_to ?? null,
    validUntil,
  };
  const letter = await buildLetter(actor, draft as never, comp, tpl.id, cand.name);
  if (opts.dryRun)
    return {
      dry_run: true,
      would: `Create a draft offer for ${job.title}`,
      template: tpl.name,
      missing_letter_fields: letter.missing,
      letter_preview: canComp(actor) ? letter.text : null,
      expires_in_days: settings.expiry_days,
    };
  const id = (await import("../db/id")).uuidv7();
  let row: OfferRow | undefined;
  for (let i = 0; i < 5 && !row; i++) {
    try {
      const code = await nextOfferCode(actor.db, actor.workspaceId);
      [row] = await actor.db
        .insert(offers)
        .values({
          id,
          workspaceId: actor.workspaceId,
          code,
          applicationId: a.id,
          candidateId: a.candidateId,
          jobId: a.jobId,
          templateId: tpl.id,
          status: "draft",
          designation: draft.designation,
          department: draft.department,
          grade: draft.grade,
          location: draft.location,
          employmentType: p.employment_type ?? job.employmentType,
          reportsTo: draft.reportsTo,
          joiningDate: draft.joiningDate,
          probationMonths: draft.probationMonths,
          noticePeriodDays: p.notice_period_days ?? null,
          validUntil,
          compEnc: encryptComp(id, comp),
          letterEnc: encryptLetter(id, letter.text),
          letterHash: letterDigest(id, letter.text),
          createdBy: actor.userId,
        })
        .returning();
    } catch (e) {
      if (!isUniqueViolation(e, "offers_code_uq")) throw e;
    }
  }
  if (!row) throw E.conflict("Could not allocate an offer code, try again");
  await addOfferEvent(actor.db, actor.workspaceId, row.id, "created", actor.label, { version: 1 });
  await audit(actor, "offer.created", "offer", row.id, undefined, {
    code: row.code,
    application_id: a.id,
    job_id: a.jobId,
  });
  await fire(actor, "offer.created", {
    offer_id: row.id,
    application_id: a.id,
    job_id: a.jobId,
    candidate_id: a.candidateId,
  });
  return offerView(actor, row);
}

export async function updateOffer(
  actor: Actor,
  id: string,
  patch: z.input<typeof OfferPatch>,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "offers.manage");
  const p = parseIn(OfferPatch, patch);
  const o = await loadOffer(actor, id);
  if (!["draft", "rejected"].includes(o.status))
    throw E.conflict(
      `An offer that is ${o.status.replace("_", " ")} cannot be edited. Withdraw it and make a new one.`,
    );
  const set: Partial<typeof offers.$inferInsert> = {};
  if (p.designation !== undefined) set.designation = p.designation;
  if (p.department !== undefined) set.department = p.department;
  if (p.grade !== undefined) set.grade = p.grade;
  if (p.location !== undefined) set.location = p.location;
  if (p.employment_type !== undefined) set.employmentType = p.employment_type;
  if (p.reports_to !== undefined) set.reportsTo = p.reports_to;
  if (p.joining_date !== undefined) set.joiningDate = p.joining_date;
  if (p.probation_months !== undefined) set.probationMonths = p.probation_months;
  if (p.notice_period_days !== undefined) set.noticePeriodDays = p.notice_period_days;
  if (p.valid_until !== undefined) set.validUntil = p.valid_until ? new Date(p.valid_until) : null;
  if (p.template_id !== undefined) set.templateId = p.template_id;
  let comp = decryptComp(o.id, o.compEnc) as Compensation;
  if (p.compensation !== undefined) {
    comp = parseIn(CompInput, p.compensation) as Compensation;
    const why = compProblem(comp);
    if (why) throw E.invalid(why);
  }
  if (opts.dryRun)
    return { dry_run: true, would: `Change offer ${o.code}`, changes: Object.keys(p) };
  const next = { ...o, ...set } as OfferRow;
  const cand = await candidateContact(actor.db, o.candidateId);
  const letter = await buildLetter(actor, next, comp, next.templateId, cand?.name ?? "");
  if (p.compensation !== undefined) set.compEnc = encryptComp(o.id, comp);
  set.letterEnc = encryptLetter(o.id, letter.text);
  set.letterHash = letterDigest(o.id, letter.text);
  if (o.status === "rejected") {
    set.status = "draft";
    set.version = o.version + 1;
    set.currentStep = 0;
  }
  const [row] = await actor.db
    .update(offers)
    .set(set)
    .where(and(eq(offers.id, o.id), eq(offers.status, o.status)))
    .returning();
  if (!row) throw E.conflict("Someone else changed this offer: refresh and try again");
  await addOfferEvent(actor.db, actor.workspaceId, o.id, "edited", actor.label, {
    fields: Object.keys(p).map((k) => (k === "compensation" ? "compensation" : k)),
    version: row.version,
  });
  // the audit entry names the fields, never the amounts
  await audit(
    actor,
    "offer.updated",
    "offer",
    o.id,
    { status: o.status },
    { fields: Object.keys(p), version: row.version },
  );
  return offerView(actor, row);
}

// ---- reading --------------------------------------------------------------------------------------------------------------------------

export const OfferFilters = z.object({
  status: z.string().max(30).optional(),
  job_id: z.string().uuid().optional(),
  application_id: z.string().uuid().optional(),
  q: z.string().max(80).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export async function listOffers(actor: Actor, f: z.input<typeof OfferFilters>) {
  need(actor, "offers.view");
  const q = parseIn(OfferFilters, f);
  const scope = applicationScope(actor, "applications");
  const rows = await actor.db
    .select()
    .from(offers)
    .where(
      and(
        eq(offers.workspaceId, actor.workspaceId),
        q.status ? eq(offers.status, q.status) : undefined,
        q.job_id ? eq(offers.jobId, q.job_id) : undefined,
        q.application_id ? eq(offers.applicationId, q.application_id) : undefined,
        q.q ? or(ilike(offers.code, `%${q.q}%`), ilike(offers.designation, `%${q.q}%`)) : undefined,
        scope
          ? sql`exists (select 1 from applications where applications.id = ${offers.applicationId} and ${scope})`
          : undefined,
      ),
    )
    .orderBy(desc(offers.createdAt))
    .limit(q.limit)
    .offset(q.offset);
  return { offers: await offerRows(actor, rows) };
}

export async function getOffer(actor: Actor, id: string) {
  const o = await loadOffer(actor, id);
  // reading the pay of an offer leaves a trace
  if (canComp(actor)) await audit(actor, "offer.pay_viewed", "offer", o.id);
  return offerView(actor, o);
}

export async function offersOfApplication(actor: Actor, applicationId: string) {
  return listOffers(actor, { application_id: applicationId, limit: 20 });
}

// ---- approval -------------------------------------------------------------------------------------------------------------------------

function readyProblems(o: OfferRow, comp: Compensation | null): string[] {
  const out: string[] = [];
  if (!comp) out.push("Add the pay");
  else {
    const why = compProblem(comp);
    if (why) out.push(why);
  }
  if (!o.joiningDate) out.push("Set the joining date");
  else if (o.joiningDate < new Date().toISOString().slice(0, 10))
    out.push("The joining date is in the past");
  if (!o.designation) out.push("Set the designation");
  if (!o.location) out.push("Set the location");
  return out;
}

export async function notifyApprovers(
  actor: Actor,
  o: OfferRow,
  approval: typeof offerApprovals.$inferSelect,
  kind: "request" | "reminder" = "request",
) {
  const settings = await getOfferSettings(actor.db, actor.workspaceId);
  const links = await createApprovalLinks(
    actor.db,
    actor.workspaceId,
    o.id,
    approval.id,
    settings.decision_link_hours,
  );
  const [rows] = await offerRows(actor, [o]);
  const [req] = await actor.db.execute<{ name: string }>(
    sql`select name from users where id = ${o.submittedBy}`,
  );
  const card = approvalCard({
    offerCode: o.code,
    role: o.designation,
    jobTitle: rows.job_title,
    candidateName: rows.candidate_name,
    joiningDate: o.joiningDate,
    stepLabel: approval.label,
    requestedBy: req?.name ?? "Recruiter",
    approveUrl: links.approveUrl,
    rejectUrl: links.rejectUrl,
    openUrl: `${appUrl()}/offers/${o.id}`,
    kind,
  });
  const r = await postTeamsCard(actor.db, actor.workspaceId, card);
  await actor.db
    .update(offerApprovals)
    .set(kind === "reminder" ? { reminderAt: new Date() } : { notifiedAt: new Date() })
    .where(eq(offerApprovals.id, approval.id));
  await addOfferEvent(
    actor.db,
    actor.workspaceId,
    o.id,
    kind === "reminder" ? "approval_reminder" : "approval_requested",
    "Magnet",
    {
      step: approval.label,
      teams: r.delivered ? "sent" : `not sent (${r.reason})`,
    },
  );
  return { teams: r, links };
}

export async function submitOffer(actor: Actor, id: string, opts: { dryRun?: boolean } = {}) {
  need(actor, "offers.manage");
  const o = await loadOffer(actor, id);
  if (!["draft", "rejected"].includes(o.status))
    throw E.conflict(`A ${o.status.replace("_", " ")} offer cannot be submitted`);
  const problems = readyProblems(o, decryptComp(o.id, o.compEnc));
  if (opts.dryRun)
    return {
      dry_run: true,
      ok: problems.length === 0,
      problems,
      would: "Ask HR to approve this offer",
    };
  if (problems.length) throw Object.assign(E.invalid(problems[0]), { details: { problems } });
  const settings = await getOfferSettings(actor.db, actor.workspaceId);
  const round = o.status === "rejected" ? o.version : o.version;
  const row = await actor.db.transaction(async (tx) => {
    await tx
      .delete(offerApprovals)
      .where(and(eq(offerApprovals.offerId, o.id), eq(offerApprovals.round, round)));
    await tx.insert(offerApprovals).values(
      settings.chain.map((s, i) => ({
        workspaceId: actor.workspaceId,
        offerId: o.id,
        round,
        step: i,
        stepKey: s.key,
        label: s.label,
        approverRole: s.role,
      })),
    );
    const [r] = await tx
      .update(offers)
      .set({
        status: "pending_approval",
        currentStep: 0,
        chain: { steps: settings.chain },
        submittedBy: actor.userId,
        submittedAt: new Date(),
      })
      .where(and(eq(offers.id, o.id), inArray(offers.status, ["draft", "rejected"])))
      .returning();
    return r;
  });
  if (!row) throw E.conflict("Someone else just changed this offer");
  await addOfferEvent(actor.db, actor.workspaceId, o.id, "submitted", actor.label, {
    version: row.version,
  });
  await audit(
    actor,
    "offer.submitted",
    "offer",
    o.id,
    { status: o.status },
    { status: "pending_approval" },
  );
  await fire(actor, "offer.submitted", {
    offer_id: o.id,
    application_id: o.applicationId,
    job_id: o.jobId,
  });
  const first = (await approvalsOf(actor.db, row))[0];
  await notifyApprovers({ ...actor, userId: actor.userId }, row, first);
  return offerView(actor, row);
}

export async function decideOffer(
  actor: Actor,
  id: string,
  decision: "approve" | "reject",
  comment: string | undefined,
  ctx: { human: boolean; via: "web" | "decision_link" },
) {
  need(actor, "offers.approve");
  if (!ctx.human)
    throw E.forbidden(
      "Approving an offer needs a person in the Magnet web app. An API key or agent cannot do it.",
    );
  const o = await loadOffer(actor, id);
  if (o.status !== "pending_approval") throw E.conflict("This offer is not waiting for approval");
  if (o.submittedBy && o.submittedBy === actor.userId)
    throw E.forbidden("You asked for this approval, so someone else must decide it.");
  const approvals = await approvalsOf(actor.db, o);
  const step = approvals.find((x) => x.step === o.currentStep);
  if (!step) throw E.conflict("No pending approval step");
  if (!(has(actor, step.approverRole as never) || has(actor, "magnet_admin")))
    throw E.forbidden(`This step (${step.label}) is waiting for someone else`);
  if (decision === "reject" && !comment?.trim()) throw E.invalid("Say why you are sending it back");
  if (approvals.some((x) => x.step < step.step && x.decidedBy === actor.userId))
    throw E.forbidden("You already approved an earlier step of this offer");
  const now = new Date();
  let status = o.status;
  let currentStep = o.currentStep;
  if (decision === "reject") status = "rejected";
  else if (o.currentStep + 1 >= approvals.length) status = "approved";
  else currentStep = o.currentStep + 1;
  await actor.db.transaction(async (tx) => {
    const a1 = await tx
      .update(offerApprovals)
      .set({
        status: decision === "approve" ? "approved" : "rejected",
        decidedBy: actor.userId,
        decidedAt: now,
        decidedVia: ctx.via,
        comment: comment?.trim() || null,
      })
      .where(and(eq(offerApprovals.id, step.id), eq(offerApprovals.status, "pending")))
      .returning({ id: offerApprovals.id });
    const a2 = a1.length
      ? await tx
          .update(offers)
          .set({ status, currentStep, approvedAt: status === "approved" ? now : null })
          .where(
            and(
              eq(offers.id, o.id),
              eq(offers.status, "pending_approval"),
              eq(offers.currentStep, o.currentStep),
            ),
          )
          .returning({ id: offers.id })
      : [];
    if (!a1.length || !a2.length)
      throw E.conflict("Someone else just decided this step: refresh and check again");
  });
  await closeLinksFor(actor.db, step.id, actor.userId);
  await addOfferEvent(
    actor.db,
    actor.workspaceId,
    o.id,
    decision === "approve" ? "step_approved" : "rejected",
    actor.label,
    {
      step: step.label,
      via: ctx.via,
      comment: comment?.trim() || undefined,
    },
  );
  await audit(
    actor,
    `offer.${decision === "approve" ? "step_approved" : "rejected"}`,
    "offer",
    o.id,
    { status: o.status, step: step.stepKey },
    { status, via: ctx.via, comment },
  );
  const fresh = await loadOffer(actor, o.id);
  if (status === "approved")
    await fire(actor, "offer.approved", {
      offer_id: o.id,
      application_id: o.applicationId,
      job_id: o.jobId,
    });
  else if (status === "rejected")
    await fire(actor, "offer.rejected", {
      offer_id: o.id,
      application_id: o.applicationId,
      job_id: o.jobId,
    });
  else {
    const next = (await approvalsOf(actor.db, fresh)).find((x) => x.step === fresh.currentStep);
    if (next) await notifyApprovers(actor, fresh, next);
  }
  if (status !== "pending_approval")
    await postTeamsCard(
      actor.db,
      actor.workspaceId,
      resultCard({
        offerCode: o.code,
        text:
          status === "approved"
            ? "Approved. A recruiter can now send it to the candidate."
            : `Sent back: ${comment?.trim() ?? ""}`,
        openUrl: `${appUrl()}/offers/${o.id}`,
      }),
    );
  return offerView(actor, fresh);
}

// ---- send, withdraw -------------------------------------------------------------------------------------------------------------------

export async function sendOffer(
  actor: Actor,
  id: string,
  opts: { human: boolean; dryRun?: boolean; overrideVerification?: string },
) {
  need(actor, "offers.send");
  if (!opts.human)
    throw E.forbidden(
      "Sending an offer needs a person in the Magnet web app. An API key or agent cannot do it.",
    );
  const o = await loadOffer(actor, id);
  if (o.status !== "approved")
    throw E.conflict(
      o.status === "sent" || o.status === "viewed"
        ? "This offer was already sent"
        : "Only an approved offer can be sent",
    );
  if (o.validUntil && o.validUntil.getTime() < Date.now())
    throw E.conflict(
      "The validity date of this offer has passed. Edit it and ask for approval again.",
    );
  const gate = await verificationGate(actor.db, o.applicationId, o.jobId);
  const override = opts.overrideVerification?.trim();
  const mayOverride = !!override && has(actor, "magnet_admin");
  if (opts.dryRun)
    return {
      dry_run: true,
      ok: gate.ready || mayOverride,
      blockers: gate.blockers,
      verification_override: !gate.ready && mayOverride ? override : undefined,
      would: "Create the applicant, offer and signature request in HRIS and tell the candidate",
    };
  if (!gate.ready && !mayOverride)
    throw Object.assign(E.conflict(`Verification is not finished: ${gate.blockers[0]}`), {
      details: { blockers: gate.blockers },
    });
  const { a, job } = await loadApplicationForOffer(actor, o.applicationId);
  const cand = await candidateContact(actor.db, o.candidateId);
  if (!cand?.email)
    throw E.invalid("This candidate has no email address, so the signing link cannot be sent");
  const people = {
    jobTitle: job.title,
    jobCode: job.code,
    jobId: job.id,
    department: job.team,
    candidate: { id: cand.id, name: cand.name, email: cand.email, phone: cand.phone },
    applicationId: a.id,
  };
  const ap = await pushApplicant(actor.db, o, people);
  const sent = await pushOffer(actor.db, o, people, ap.result.job_applicant);
  const now = new Date();
  const [row] = await actor.db
    .update(offers)
    .set({
      status: "sent",
      sentAt: now,
      sentBy: actor.userId,
      hrisJobOpening: ap.result.job_opening,
      hrisApplicant: ap.result.job_applicant,
      hrisOffer: sent.result.job_offer,
      hrisSignatureRequest: sent.result.signature_request ?? null,
      hrisSigningUrl: sent.result.signing_url ?? null,
      verificationOverride: !gate.ready ? override! : null,
      validUntil:
        o.validUntil ??
        new Date(
          now.getTime() +
            (await getOfferSettings(actor.db, actor.workspaceId)).expiry_days * 86_400_000,
        ),
    })
    .where(and(eq(offers.id, o.id), eq(offers.status, "approved")))
    .returning();
  if (!row) throw E.conflict("This offer was just sent by someone else");
  await addOfferEvent(actor.db, actor.workspaceId, o.id, "sent", actor.label, {
    job_offer: row.hrisOffer,
    signature_request: row.hrisSignatureRequest,
    replayed: sent.replayed,
    verification_override: !gate.ready ? override : undefined,
  });
  await audit(
    actor,
    "offer.sent",
    "offer",
    o.id,
    { status: "approved" },
    { status: "sent", job_offer: row.hrisOffer, override: !gate.ready ? override : undefined },
  );
  await fire(actor, "offer.sent", {
    offer_id: o.id,
    application_id: o.applicationId,
    job_id: o.jobId,
    candidate_id: o.candidateId,
  });
  await notifyCandidateOffer(actor, row);
  return offerView(actor, row);
}

async function notifyCandidateOffer(actor: Actor, o: OfferRow) {
  const [app] = await actor.db
    .select({ id: applications.id, candidateId: applications.candidateId })
    .from(applications)
    .where(eq(applications.id, o.applicationId));
  await sayToCandidate(
    actor.db,
    actor.workspaceId,
    app,
    "Good news: your offer letter is ready. Open the Offer tab to read it, then sign it to accept. If you have a question, write to us here.",
    { userId: actor.userId, label: "Hiring team" },
    { email: { subject: "Your offer letter is ready", template: "offer_sent" } },
  );
}

export async function withdrawOffer(
  actor: Actor,
  id: string,
  reason: string,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "offers.manage");
  const o = await loadOffer(actor, id);
  if (!(LIVE as readonly string[]).includes(o.status))
    throw E.conflict(
      o.status === "signed"
        ? "A signed offer cannot be withdrawn here. Talk to HR."
        : `This offer is already ${o.status}`,
    );
  if (!reason.trim()) throw E.invalid("Say why you are withdrawing the offer");
  if (opts.dryRun)
    return {
      dry_run: true,
      would: `Withdraw ${o.code}${o.hrisSignatureRequest ? " and cancel the signature request in HRIS" : ""}`,
    };
  if (o.hrisOffer) await pushVoid(actor.db, o, reason);
  const [row] = await actor.db
    .update(offers)
    .set({ status: "withdrawn", withdrawnAt: new Date() })
    .where(and(eq(offers.id, o.id), inArray(offers.status, LIVE as unknown as string[])))
    .returning();
  if (!row) throw E.conflict("The offer changed while you withdrew it: refresh");
  await closeOpenLinks(actor, o.id);
  await addOfferEvent(actor.db, actor.workspaceId, o.id, "withdrawn", actor.label, {
    reason: reason.slice(0, 300),
  });
  await audit(
    actor,
    "offer.withdrawn",
    "offer",
    o.id,
    { status: o.status },
    { status: "withdrawn", reason: reason.slice(0, 300) },
  );
  await fire(actor, "offer.withdrawn", {
    offer_id: o.id,
    application_id: o.applicationId,
    job_id: o.jobId,
  });
  return offerView(actor, row);
}

async function closeOpenLinks(actor: Actor, offerId: string) {
  const aps = await actor.db
    .select({ id: offerApprovals.id })
    .from(offerApprovals)
    .where(eq(offerApprovals.offerId, offerId));
  for (const a of aps) await closeLinksFor(actor.db, a.id, actor.userId);
}

// ---- candidate answers (portal) -------------------------------------------------------------------------------------------------------

/** Most change requests a candidate can send on one offer; after that the recruiter makes a new offer. */
export const MAX_CANDIDATE_COUNTERS = 5;

/** The candidate's own response. Accept records the intent only: signing in HRIS is what makes an offer signed. */
export async function candidateRespond(
  db: import("../db/client").Db,
  workspaceId: string,
  offerId: string,
  action: "accept" | "decline" | "counter",
  note: string,
) {
  const sys = systemActor(db, workspaceId, "candidate (portal)");
  const [o] = await db
    .select()
    .from(offers)
    .where(and(eq(offers.id, uuidOr404(offerId, "offer")), eq(offers.workspaceId, workspaceId)));
  if (!o) throw E.notFound("No such offer");
  if (!["sent", "viewed"].includes(o.status))
    throw E.conflict("This offer is not open for an answer");
  if (o.validUntil && o.validUntil.getTime() < Date.now())
    throw E.conflict("This offer has expired");
  const text = note.trim().slice(0, 1500);
  if (action !== "accept" && !text)
    throw E.invalid(
      action === "decline" ? "Tell us why (a few words)" : "Write what you would like to change",
    );
  const now = new Date();
  if (action === "decline") {
    // the guard is in the UPDATE: an offer that was signed, withdrawn or answered a moment ago is never turned into "declined"
    const closed = await db
      .update(offers)
      .set({
        status: "declined",
        declinedAt: now,
        declineReason: text,
        candidateResponse: "declined",
        candidateRespondedAt: now,
      })
      .where(and(eq(offers.id, o.id), inArray(offers.status, ["sent", "viewed"])))
      .returning({ id: offers.id });
    if (!closed.length) throw E.conflict("This offer is not open for an answer");
    if (o.hrisOffer) await pushVoid(db, o, "declined by candidate").catch(() => undefined);
    await addOfferEvent(db, workspaceId, o.id, "declined", "candidate (portal)", {
      reason_given: true,
    });
    await audit(
      sys,
      "offer.declined",
      "offer",
      o.id,
      { status: o.status },
      { status: "declined", via: "portal" },
    );
    await fire(sys, "offer.declined", {
      offer_id: o.id,
      application_id: o.applicationId,
      job_id: o.jobId,
    });
  } else if (action === "counter") {
    const list = readCounters(o.id, o.countersEnc);
    if (list.filter((c) => c.by === "candidate").length >= MAX_CANDIDATE_COUNTERS)
      throw E.conflict(
        `You have already sent ${MAX_CANDIDATE_COUNTERS} change requests for this offer. Please talk to your recruiter, who can send you a new offer.`,
      );
    list.push({ at: now.toISOString(), by: "candidate", note: text });
    const saved = await db
      .update(offers)
      .set({
        countersEnc: writeCounters(o.id, list),
        candidateResponse: "countered",
        candidateRespondedAt: now,
      })
      .where(
        and(
          eq(offers.id, o.id),
          inArray(offers.status, ["sent", "viewed"]),
          o.countersEnc ? eq(offers.countersEnc, o.countersEnc) : isNull(offers.countersEnc),
        ),
      )
      .returning({ id: offers.id });
    if (!saved.length) throw E.conflict("This offer changed a moment ago. Please try again.");
    await addOfferEvent(db, workspaceId, o.id, "counter_received", "candidate (portal)", {});
    await audit(sys, "offer.counter_received", "offer", o.id, undefined, { via: "portal" });
    await fire(sys, "offer.counter_received", {
      offer_id: o.id,
      application_id: o.applicationId,
      job_id: o.jobId,
    });
  } else {
    await db
      .update(offers)
      .set({ candidateResponse: "accepted", candidateRespondedAt: now })
      .where(eq(offers.id, o.id));
    await addOfferEvent(db, workspaceId, o.id, "candidate_accepted", "candidate (portal)", {});
    await audit(sys, "offer.candidate_responded", "offer", o.id, undefined, {
      response: "accepted",
    });
    await fire(sys, "offer.candidate_responded", {
      offer_id: o.id,
      application_id: o.applicationId,
      job_id: o.jobId,
      response: "accepted",
    });
  }
  const [fresh] = await db.select().from(offers).where(eq(offers.id, o.id));
  return fresh;
}

/** Marks the offer as opened (portal or webhook). */
export async function markViewed(
  db: import("../db/client").Db,
  workspaceId: string,
  o: OfferRow,
  via: string,
) {
  if (o.status !== "sent") return false;
  const r = await db
    .update(offers)
    .set({ status: "viewed", viewedAt: new Date() })
    .where(and(eq(offers.id, o.id), eq(offers.status, "sent")))
    .returning({ id: offers.id });
  if (!r.length) return false;
  await addOfferEvent(db, workspaceId, o.id, "viewed", via, {});
  await fire(systemActor(db, workspaceId, via), "offer.viewed", {
    offer_id: o.id,
    application_id: o.applicationId,
    job_id: o.jobId,
  });
  return true;
}
