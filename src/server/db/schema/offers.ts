/**
 * Phase 4: offers, approvals, hand-off to HRIS, verification, candidate portal, referrals. Docs: docs/OFFERS.md, docs/PORTAL.md,
 * docs/VERIFICATION.md. Pay lives only in the *_enc columns (AES-256-GCM, aad = table:id:field); nothing else in these tables holds a salary.
 */
import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { idColumn, timestamps } from "./common";
import { users, workspaces } from "./core";
import { applications, candidateFiles, candidates } from "./candidates";
import { jobs } from "./ats";

const ws = () =>
  uuid("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" });
const userRef = (name: string) => uuid(name).references(() => users.id, { onDelete: "set null" });
const tstz = (name: string) => timestamp(name, { withTimezone: true });
const json = (name: string) =>
  jsonb(name)
    .notNull()
    .default(sql`'{}'::jsonb`);
const jsonList = (name: string) =>
  jsonb(name)
    .notNull()
    .default(sql`'[]'::jsonb`);

/** Letter templates. `hrisTemplate` is the Document Template name in HRIS ("Offer letter" by default); `body` is Magnet's own preview text. */
export const offerTemplates = pgTable(
  "offer_templates",
  {
    id: idColumn(),
    workspaceId: ws(),
    name: text("name").notNull(),
    hrisTemplate: text("hris_template").notNull().default("Offer letter"),
    body: text("body").notNull().default(""),
    /** default components shown in the builder: [{name, kind: "earning"|"variable"|"benefit", percent_of_ctc?}] (no amounts) */
    componentDefaults: jsonList("component_defaults"),
    isDefault: boolean("is_default").notNull().default(false),
    active: boolean("active").notNull().default(true),
    createdBy: userRef("created_by"),
    ...timestamps(),
  },
  (t) => [uniqueIndex("offer_templates_name_uq").on(t.workspaceId, t.name)],
);

/**
 * draft -> pending_approval -> approved | rejected -> sent -> viewed -> signed | declined | expired; withdrawn and cancelled end it.
 * A rejected offer goes back to draft when edited (version + 1).
 */
export const offers = pgTable(
  "offers",
  {
    id: idColumn(),
    workspaceId: ws(),
    code: text("code").notNull(), // OFR-0001
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    templateId: uuid("template_id").references(() => offerTemplates.id, { onDelete: "set null" }),
    status: text("status").notNull().default("draft"),
    version: integer("version").notNull().default(1),
    designation: text("designation").notNull(),
    department: text("department"),
    grade: text("grade"),
    location: text("location"),
    employmentType: text("employment_type").notNull().default("full_time"),
    reportsTo: text("reports_to"),
    joiningDate: text("joining_date"), // yyyy-mm-dd
    probationMonths: integer("probation_months").notNull().default(3),
    noticePeriodDays: integer("notice_period_days"),
    validUntil: tstz("valid_until"),
    /** encrypted JSON: {currency, annual_ctc, components:[{name, kind, annual}], variable, joining_bonus, notes} */
    compEnc: text("comp_enc"),
    /** encrypted rendered letter (it contains pay) */
    letterEnc: text("letter_enc"),
    letterHash: text("letter_hash"),
    extraFields: json("extra_fields"), // free merge fields without pay
    currentStep: integer("current_step").notNull().default(0),
    chain: json("chain"),
    submittedBy: userRef("submitted_by"),
    submittedAt: tstz("submitted_at"),
    approvedAt: tstz("approved_at"),
    sentBy: userRef("sent_by"),
    sentAt: tstz("sent_at"),
    viewedAt: tstz("viewed_at"),
    signedAt: tstz("signed_at"),
    declinedAt: tstz("declined_at"),
    declineReason: text("decline_reason"),
    withdrawnAt: tstz("withdrawn_at"),
    /** what the candidate said in the portal: accepted | declined | countered (signing in HRIS is what makes it signed) */
    candidateResponse: text("candidate_response"),
    candidateRespondedAt: tstz("candidate_responded_at"),
    /** encrypted JSON list [{at, by, note}] of counter offer messages (they usually name numbers) */
    countersEnc: text("counters_enc"),
    verificationOverride: text("verification_override"),
    // ---- HRIS (bridge) references
    hrisJobOpening: text("hris_job_opening"),
    hrisApplicant: text("hris_applicant"),
    hrisOffer: text("hris_offer"),
    hrisSignatureRequest: text("hris_signature_request"),
    hrisSigningUrl: text("hris_signing_url"),
    hrisOnboarding: text("hris_onboarding"),
    hrisEmployee: text("hris_employee"),
    handoffStatus: text("handoff_status").notNull().default("none"), // none | pending | created | approved | rejected | failed
    handoffError: text("handoff_error"),
    handoffBy: userRef("handoff_by"),
    handoffAt: tstz("handoff_at"),
    createdBy: userRef("created_by"),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("offers_code_uq").on(t.workspaceId, t.code),
    index("offers_app_idx").on(t.applicationId),
    index("offers_status_idx").on(t.workspaceId, t.status),
    index("offers_sigreq_idx").on(t.hrisSignatureRequest),
  ],
);

export const offerApprovals = pgTable(
  "offer_approvals",
  {
    id: idColumn(),
    workspaceId: ws(),
    offerId: uuid("offer_id")
      .notNull()
      .references(() => offers.id, { onDelete: "cascade" }),
    round: integer("round").notNull().default(1), // = offer version when submitted
    step: integer("step").notNull(),
    stepKey: text("step_key").notNull(),
    label: text("label").notNull(),
    approverRole: text("approver_role").notNull(),
    approverUserId: userRef("approver_user_id"),
    status: text("status").notNull().default("pending"), // pending | approved | rejected | skipped
    decidedBy: userRef("decided_by"),
    decidedAt: tstz("decided_at"),
    decidedVia: text("decided_via"), // web | decision_link | api
    comment: text("comment"),
    notifiedAt: tstz("notified_at"),
    reminderAt: tstz("reminder_at"),
    ...timestamps(),
  },
  (t) => [uniqueIndex("offer_approvals_step_uq").on(t.offerId, t.round, t.step)],
);

/** Timeline of one offer. `data` never holds pay. */
export const offerEvents = pgTable(
  "offer_events",
  {
    id: idColumn(),
    workspaceId: ws(),
    offerId: uuid("offer_id")
      .notNull()
      .references(() => offers.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    actorLabel: text("actor_label"),
    data: json("data"),
    ...timestamps(),
  },
  (t) => [index("offer_events_offer_idx").on(t.offerId, t.createdAt)],
);

/**
 * One-time links for Teams approve / reject buttons. Only the hash is stored. Using one link (or a decision made in the app) closes the
 * whole `groupId`, so the other button stops working. A link alone never decides: the person must also be signed in and allowed.
 */
export const decisionLinks = pgTable(
  "decision_links",
  {
    id: idColumn(),
    workspaceId: ws(),
    kind: text("kind").notNull().default("offer_approval"),
    approvalId: uuid("approval_id")
      .notNull()
      .references(() => offerApprovals.id, { onDelete: "cascade" }),
    offerId: uuid("offer_id")
      .notNull()
      .references(() => offers.id, { onDelete: "cascade" }),
    action: text("action").notNull(), // approve | reject
    groupId: text("group_id").notNull(),
    tokenHash: text("token_hash").notNull(),
    expiresAt: tstz("expires_at").notNull(),
    usedAt: tstz("used_at"),
    usedBy: userRef("used_by"),
    usedIp: text("used_ip"),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("decision_links_token_uq").on(t.tokenHash),
    index("decision_links_group_idx").on(t.groupId),
  ],
);

/**
 * Ledger of calls to the HRIS bridge. The idempotency key is derived from what the call is about (offer id, version, kind), so a retry,
 * a double click or a second worker sends the same key and HRIS answers from its own ledger. A finished call is never sent again.
 */
export const bridgeOperations = pgTable(
  "bridge_operations",
  {
    id: idColumn(),
    workspaceId: ws(),
    idempotencyKey: text("idempotency_key").notNull(),
    kind: text("kind").notNull(), // applicants | offers | offers_void | onboarding
    offerId: uuid("offer_id").references(() => offers.id, { onDelete: "cascade" }),
    status: text("status").notNull().default("pending"), // pending | done | failed
    attempts: integer("attempts").notNull().default(0),
    response: jsonb("response"),
    error: text("error"),
    ...timestamps(),
  },
  (t) => [uniqueIndex("bridge_ops_key_uq").on(t.workspaceId, t.idempotencyKey)],
);

/** Events received from HRIS. `eventId` (the webhook-id header) is unique, so a redelivery is recognised and ignored. */
export const hrisWebhookEvents = pgTable(
  "hris_webhook_events",
  {
    id: idColumn(),
    workspaceId: ws(),
    eventId: text("event_id").notNull(),
    type: text("type").notNull(),
    offerId: uuid("offer_id").references(() => offers.id, { onDelete: "set null" }),
    outcome: text("outcome").notNull().default("received"), // received | applied | ignored | failed
    detail: text("detail"),
    receivedAt: tstz("received_at")
      .notNull()
      .default(sql`now()`),
    processedAt: tstz("processed_at"),
    ...timestamps(),
  },
  (t) => [uniqueIndex("hris_webhook_event_uq").on(t.workspaceId, t.eventId)],
);

/** Per job: which checklist applies, whether verification gates the offer, the offer template and referral bonus text. */
export const jobHiringSettings = pgTable("job_hiring_settings", {
  id: idColumn(),
  jobId: uuid("job_id")
    .notNull()
    .unique()
    .references(() => jobs.id, { onDelete: "cascade" }),
  workspaceId: ws(),
  verificationRequired: boolean("verification_required").notNull().default(false),
  requireBackgroundCheck: boolean("require_background_check").notNull().default(false),
  checklistTemplateId: uuid("checklist_template_id"),
  offerTemplateId: uuid("offer_template_id"),
  referralBonusLabel: text("referral_bonus_label"),
  ...timestamps(),
});

/** Document checklists: items = [{key, label, kind, required, stage: "pre_offer"|"pre_joining", accept: ["pdf","image"], max_mb}] */
export const checklistTemplates = pgTable(
  "checklist_templates",
  {
    id: idColumn(),
    workspaceId: ws(),
    name: text("name").notNull(),
    /** which jobs use it: employment types and/or exact job ids; empty = the default checklist */
    employmentTypes: jsonList("employment_types"),
    jobIds: jsonList("job_ids"),
    items: jsonList("items"),
    isDefault: boolean("is_default").notNull().default(false),
    active: boolean("active").notNull().default(true),
    ...timestamps(),
  },
  (t) => [uniqueIndex("checklist_templates_name_uq").on(t.workspaceId, t.name)],
);

/** One requested document of one application. The file itself is in the storage adapter (never public). */
export const candidateDocuments = pgTable(
  "candidate_documents",
  {
    id: idColumn(),
    workspaceId: ws(),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    itemKey: text("item_key").notNull(),
    label: text("label").notNull(),
    kind: text("kind").notNull().default("other"),
    required: boolean("required").notNull().default(true),
    stage: text("stage").notNull().default("pre_offer"),
    accept: jsonList("accept"),
    maxMb: integer("max_mb").notNull().default(10),
    status: text("status").notNull().default("requested"), // requested | uploaded | accepted | rejected
    fileId: uuid("file_id").references(() => candidateFiles.id, { onDelete: "set null" }),
    storageKey: text("storage_key"),
    originalName: text("original_name"),
    mime: text("mime"),
    sizeBytes: integer("size_bytes"),
    sha256: text("sha256"),
    scanStatus: text("scan_status"),
    source: text("source"), // candidate | staff | digilocker
    uploadedAt: tstz("uploaded_at"),
    reviewedBy: userRef("reviewed_by"),
    reviewedAt: tstz("reviewed_at"),
    reviewNote: text("review_note"),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("candidate_documents_item_uq").on(t.applicationId, t.itemKey),
    index("candidate_documents_candidate_idx").on(t.candidateId),
  ],
);

/** Employer verification: an email to a past employer's HR with a secure reply form. The token is kept as a hash; the link is sent once. */
export const verificationRequests = pgTable(
  "verification_requests",
  {
    id: idColumn(),
    workspaceId: ws(),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    employerName: text("employer_name").notNull(),
    contactName: text("contact_name"),
    contactEmailEnc: text("contact_email_enc").notNull(),
    claim: json("claim"), // what the candidate says: {title, from, to, ...} (no pay)
    status: text("status").notNull().default("draft"), // draft | sent | replied | expired | cancelled
    tokenHash: text("token_hash"),
    tokenExpiresAt: tstz("token_expires_at"),
    sentAt: tstz("sent_at"),
    lastReminderAt: tstz("last_reminder_at"),
    reminders: integer("reminders").notNull().default(0),
    repliedAt: tstz("replied_at"),
    replyVia: text("reply_via"), // form | email | phone (a person recorded it)
    reply: jsonb("reply"), // {confirms, title, from, to, reason_for_leaving, rehire, note, replied_by}
    discrepancies: jsonList("discrepancies"),
    consentId: uuid("consent_id"),
    createdBy: userRef("created_by"),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("verification_token_uq").on(t.tokenHash),
    index("verification_app_idx").on(t.applicationId),
    index("verification_status_idx").on(t.workspaceId, t.status),
  ],
);

export const backgroundChecks = pgTable(
  "background_checks",
  {
    id: idColumn(),
    workspaceId: ws(),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    vendor: text("vendor").notNull(),
    vendorRef: text("vendor_ref"),
    package: text("package").notNull().default("standard"),
    status: text("status").notNull().default("requested"), // requested | in_progress | complete | failed | cancelled
    result: text("result"), // clear | review | adverse
    summary: jsonb("summary"), // vendor answer per check: [{check, status, note}] (no raw documents)
    reportKey: text("report_key"),
    reviewedBy: userRef("reviewed_by"),
    reviewedAt: tstz("reviewed_at"),
    reviewNote: text("review_note"),
    requestedBy: userRef("requested_by"),
    lastEventId: text("last_event_id"),
    error: text("error"),
    ...timestamps(),
  },
  (t) => [
    index("background_checks_app_idx").on(t.applicationId),
    uniqueIndex("background_checks_vendor_ref_uq").on(t.vendor, t.vendorRef),
  ],
);

/** The candidate portal message thread (one per application). Staff and candidate rows; not email. */
export const portalMessages = pgTable(
  "portal_messages",
  {
    id: idColumn(),
    workspaceId: ws(),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    direction: text("direction").notNull(), // to_candidate | from_candidate
    body: text("body").notNull(),
    authorUserId: userRef("author_user_id"),
    authorLabel: text("author_label"),
    readAt: tstz("read_at"),
    ...timestamps(),
  },
  (t) => [index("portal_messages_app_idx").on(t.applicationId, t.createdAt)],
);

/** "My data" requests from the portal. HR handles them (queue with a due date). Nothing is deleted automatically. */
export const dataRequests = pgTable(
  "data_requests",
  {
    id: idColumn(),
    workspaceId: ws(),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(), // access | correct | erase
    note: text("note"),
    status: text("status").notNull().default("open"), // open | done | declined
    dueAt: tstz("due_at").notNull(),
    handledBy: userRef("handled_by"),
    handledAt: tstz("handled_at"),
    ...timestamps(),
  },
  (t) => [index("data_requests_status_idx").on(t.workspaceId, t.status, t.dueAt)],
);

export const referrals = pgTable(
  "referrals",
  {
    id: idColumn(),
    workspaceId: ws(),
    referrerId: uuid("referrer_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    candidateId: uuid("candidate_id").references(() => candidates.id, { onDelete: "set null" }),
    applicationId: uuid("application_id").references(() => applications.id, {
      onDelete: "set null",
    }),
    jobId: uuid("job_id").references(() => jobs.id, { onDelete: "set null" }),
    /** the name the referrer typed; the candidate row is the real record */
    referredName: text("referred_name").notNull(),
    relationship: text("relationship"),
    note: text("note"),
    consentConfirmed: boolean("consent_confirmed").notNull().default(false),
    consentTextVersion: text("consent_text_version"),
    /** true for a parked referral: the person was already known (applied, or referred by someone else). It has no application and no bonus. */
    isDuplicate: boolean("is_duplicate").notNull().default(false),
    /** blind index of the referred person's canonical e-mail (plus tags and gmail dots removed), for duplicate and self-referral checks */
    referredEmailIdx: text("referred_email_idx"),
    bonusStatus: text("bonus_status").notNull().default("pending"), // pending | eligible | paid | not_eligible
    bonusNote: text("bonus_note"),
    bonusUpdatedBy: userRef("bonus_updated_by"),
    ...timestamps(),
  },
  (t) => [
    index("referrals_referrer_idx").on(t.referrerId),
    index("referrals_app_idx").on(t.applicationId),
    // one bonus-bearing referral per application and per (job, person): a second claim is parked as a duplicate instead
    uniqueIndex("referrals_app_bonus_uq")
      .on(t.applicationId)
      .where(sql`${t.applicationId} is not null and ${t.isDuplicate} = false`),
    uniqueIndex("referrals_job_email_uq")
      .on(t.jobId, t.referredEmailIdx)
      .where(sql`${t.referredEmailIdx} is not null and ${t.isDuplicate} = false`),
  ],
);
