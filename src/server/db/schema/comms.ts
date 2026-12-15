/**
 * Phase 6 part A: the Communication hub (plan 7.11). Threads and messages per candidate on email, WhatsApp and SMS, templates with an
 * approval state, sequences, bulk sends, the opt-out ledger with the suppression list, and delivery events from the providers.
 * Message text, subjects and addresses are personal data: encrypted (`*_enc`, aad = row id); exact lookup uses blind indexes (`*_idx`).
 * The messages table doubles as the send queue (status queued, claimed with a lease) so nothing depends on process memory.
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
import { applications, candidates } from "./candidates";

const ws = () =>
  uuid("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" });
const userRef = (name: string) => uuid(name).references(() => users.id, { onDelete: "set null" });
const tstz = (name: string) => timestamp(name, { withTimezone: true });
const obj = (name: string) =>
  jsonb(name)
    .notNull()
    .default(sql`'{}'::jsonb`);
const arr = (name: string) =>
  jsonb(name)
    .notNull()
    .default(sql`'[]'::jsonb`);

/** One row per workspace: failover order per channel, quiet hours, rate caps per provider, price table for estimates. */
export const commsSettings = pgTable(
  "comms_settings",
  {
    id: idColumn(),
    workspaceId: ws(),
    /** { whatsapp: ["gupshup","msg91"], sms: ["msg91"], email: ["microsoft_365"] } first provider is tried first */
    failover: obj("failover"),
    /** { enabled, start: "21:00", end: "09:00", timezone: "Asia/Kolkata" } outreach waits until the window ends */
    quietHours: obj("quiet_hours"),
    /** { gupshup: { perMinute: 60, perDay: 5000 } } */
    rateCaps: obj("rate_caps"),
    /** { whatsapp: 0.8, sms: 0.2, email: 0.01 } rupees per message, for the bulk estimate only */
    prices: obj("prices"),
    updatedBy: userRef("updated_by"),
    ...timestamps(),
  },
  (t) => [uniqueIndex("comms_settings_ws_uq").on(t.workspaceId)],
);

export const commsTemplates = pgTable(
  "comms_templates",
  {
    id: idColumn(),
    workspaceId: ws(),
    key: text("key").notNull(),
    name: text("name").notNull(),
    channel: text("channel").notNull(), // email | whatsapp | sms
    language: text("language").notNull().default("en"),
    /** utility (about their application) | marketing | authentication: the WhatsApp categories */
    category: text("category").notNull().default("utility"),
    subject: text("subject"),
    body: text("body").notNull(),
    variables: arr("variables"),
    /** draft | pending (submitted to the provider) | approved | rejected | paused */
    status: text("status").notNull().default("draft"),
    provider: text("provider"),
    providerTemplateId: text("provider_template_id"),
    rejectionReason: text("rejection_reason"),
    version: integer("version").notNull().default(1),
    aiDrafted: boolean("ai_drafted").notNull().default(false),
    approvedBy: userRef("approved_by"),
    approvedAt: tstz("approved_at"),
    /** who sent it for approval: neither the author nor the submitter can approve it */
    submittedBy: userRef("submitted_by"),
    createdBy: userRef("created_by"),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("comms_templates_key_uq").on(t.workspaceId, t.channel, t.key, t.language),
    index("comms_templates_status_idx").on(t.workspaceId, t.status),
  ],
);

export const commsThreads = pgTable(
  "comms_threads",
  {
    id: idColumn(),
    workspaceId: ws(),
    candidateId: uuid("candidate_id").references(() => candidates.id, { onDelete: "cascade" }),
    applicationId: uuid("application_id").references(() => applications.id, {
      onDelete: "set null",
    }),
    channel: text("channel").notNull(),
    addressIdx: text("address_idx").notNull(),
    addressEnc: text("address_enc").notNull(),
    /** open | pending (waiting for the candidate) | closed */
    status: text("status").notNull().default("open"),
    assigneeId: userRef("assignee_id"),
    subjectEnc: text("subject_enc"),
    unread: integer("unread").notNull().default(0),
    lastMessageAt: tstz("last_message_at"),
    lastInboundAt: tstz("last_inbound_at"),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("comms_threads_addr_uq").on(t.workspaceId, t.channel, t.addressIdx),
    index("comms_threads_candidate_idx").on(t.candidateId),
    index("comms_threads_list_idx").on(t.workspaceId, t.status, t.lastMessageAt),
    index("comms_threads_assignee_idx").on(t.workspaceId, t.assigneeId),
  ],
);

export const commsMessages = pgTable(
  "comms_messages",
  {
    id: idColumn(),
    workspaceId: ws(),
    threadId: uuid("thread_id")
      .notNull()
      .references(() => commsThreads.id, { onDelete: "cascade" }),
    candidateId: uuid("candidate_id").references(() => candidates.id, { onDelete: "cascade" }),
    applicationId: uuid("application_id").references(() => applications.id, {
      onDelete: "set null",
    }),
    channel: text("channel").notNull(),
    direction: text("direction").notNull(), // out | in
    /** draft | queued | sending | sent | delivered | read | failed | dead | cancelled | blocked | received */
    status: text("status").notNull(),
    /** transactional (about their application) | outreach | marketing */
    purpose: text("purpose").notNull().default("outreach"),
    /** what lets us send: consent | service_window | application | legitimate_interest */
    legalBasis: text("legal_basis"),
    subjectEnc: text("subject_enc"),
    bodyEnc: text("body_enc").notNull(),
    toEnc: text("to_enc"),
    toIdx: text("to_idx"),
    language: text("language"),
    /** encrypted JSON array: the values of the template variables in order, for providers that fill their own approved template */
    varsEnc: text("vars_enc"),
    translationEnc: text("translation_enc"),
    translationLang: text("translation_lang"),
    templateId: uuid("template_id").references(() => commsTemplates.id, { onDelete: "set null" }),
    sequenceEnrollmentId: uuid("sequence_enrollment_id"),
    bulkSendId: uuid("bulk_send_id"),
    /** the provider that carried (or is trying to carry) the message */
    provider: text("provider"),
    providerMessageId: text("provider_message_id"),
    providerCode: text("provider_code"),
    error: text("error"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: tstz("next_attempt_at"),
    /** a worker that claimed the row holds it until this time; a crashed worker's rows come back after it */
    lockedUntil: tstz("locked_until"),
    /** set when a worker claims the row; every status update of that worker is fenced on it, so a worker that lost its lease changes nothing */
    leaseToken: text("lease_token"),
    idempotencyKey: text("idempotency_key"),
    /** written by AI and not yet looked at by a person: it can never be sent while this is true */
    aiDrafted: boolean("ai_drafted").notNull().default(false),
    /** an inbound text that the security layer flagged: shown with a warning, never sent to a model unfiltered */
    flagged: boolean("flagged").notNull().default(false),
    createdBy: userRef("created_by"),
    approvedBy: userRef("approved_by"),
    approvedAt: tstz("approved_at"),
    cancelledReason: text("cancelled_reason"),
    sentAt: tstz("sent_at"),
    deliveredAt: tstz("delivered_at"),
    readAt: tstz("read_at"),
    failedAt: tstz("failed_at"),
    ...timestamps(),
  },
  (t) => [
    index("comms_messages_thread_idx").on(t.threadId, t.createdAt),
    index("comms_messages_queue_idx").on(t.status, t.nextAttemptAt),
    index("comms_messages_candidate_idx").on(t.candidateId, t.status),
    index("comms_messages_provider_msg_idx").on(t.provider, t.providerMessageId),
    index("comms_messages_bulk_idx").on(t.bulkSendId),
    index("comms_messages_enrollment_idx").on(t.sequenceEnrollmentId),
    index("comms_messages_sent_idx").on(t.provider, t.sentAt),
    uniqueIndex("comms_messages_idem_uq")
      .on(t.workspaceId, t.idempotencyKey)
      .where(sql`${t.idempotencyKey} is not null`),
  ],
);

/** Every delivery status the providers told us about, one row each. A repeated delivery of the same event is ignored (unique key). */
export const commsEvents = pgTable(
  "comms_events",
  {
    id: idColumn(),
    workspaceId: ws(),
    messageId: uuid("message_id").references(() => commsMessages.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    providerEventId: text("provider_event_id").notNull(),
    providerMessageId: text("provider_message_id"),
    status: text("status").notNull(), // queued | sent | delivered | read | failed | received | ignored
    providerCode: text("provider_code"),
    /** false when the event arrived out of order and did not change the message */
    applied: boolean("applied").notNull().default(true),
    detail: obj("detail"),
    at: tstz("at")
      .notNull()
      .default(sql`now()`),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("comms_events_dedupe_uq").on(t.workspaceId, t.provider, t.providerEventId),
    index("comms_events_message_idx").on(t.messageId, t.at),
    // events that arrived before the send was written: found by the provider's id when the send lands
    index("comms_events_orphan_idx")
      .on(t.provider, t.providerMessageId)
      .where(sql`${t.messageId} is null`),
  ],
);

export const commsNotes = pgTable(
  "comms_notes",
  {
    id: idColumn(),
    workspaceId: ws(),
    threadId: uuid("thread_id")
      .notNull()
      .references(() => commsThreads.id, { onDelete: "cascade" }),
    authorId: userRef("author_id"),
    bodyEnc: text("body_enc").notNull(),
    ...timestamps(),
  },
  (t) => [index("comms_notes_thread_idx").on(t.threadId, t.createdAt)],
);

export const commsSequences = pgTable(
  "comms_sequences",
  {
    id: idColumn(),
    workspaceId: ws(),
    name: text("name").notNull(),
    /** draft | active | paused | archived. Only a person switches one to active. */
    status: text("status").notNull().default("draft"),
    /** [{ channel, template_id, delay_hours }] step 0 runs `delay_hours` after enrolment */
    steps: arr("steps"),
    stopOnReply: boolean("stop_on_reply").notNull().default(true),
    stopOnStageChange: boolean("stop_on_stage_change").notNull().default(true),
    /** { stage_kind?: string, stage_id?: string, job_id?: string }: enrol automatically when an application enters that stage */
    trigger: obj("trigger"),
    activatedBy: userRef("activated_by"),
    activatedAt: tstz("activated_at"),
    createdBy: userRef("created_by"),
    ...timestamps(),
  },
  (t) => [index("comms_sequences_ws_idx").on(t.workspaceId, t.status)],
);

export const commsEnrollments = pgTable(
  "comms_enrollments",
  {
    id: idColumn(),
    workspaceId: ws(),
    sequenceId: uuid("sequence_id")
      .notNull()
      .references(() => commsSequences.id, { onDelete: "cascade" }),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    applicationId: uuid("application_id").references(() => applications.id, {
      onDelete: "set null",
    }),
    /** the stage the application was in when enrolled: leaving it stops the sequence */
    stageId: uuid("stage_id"),
    stepIndex: integer("step_index").notNull().default(0),
    nextRunAt: tstz("next_run_at"),
    status: text("status").notNull().default("active"), // active | completed | stopped
    stopReason: text("stop_reason"),
    enrolledBy: userRef("enrolled_by"),
    ...timestamps(),
  },
  (t) => [
    index("comms_enrollments_due_idx").on(t.status, t.nextRunAt),
    index("comms_enrollments_candidate_idx").on(t.candidateId, t.status),
    uniqueIndex("comms_enrollments_active_uq")
      .on(t.sequenceId, t.candidateId)
      .where(sql`${t.status} = 'active'`),
  ],
);

export const commsBulkSends = pgTable(
  "comms_bulk_sends",
  {
    id: idColumn(),
    workspaceId: ws(),
    name: text("name").notNull(),
    channel: text("channel").notNull(),
    templateId: uuid("template_id")
      .notNull()
      .references(() => commsTemplates.id, { onDelete: "restrict" }),
    /** { job_id?, stage_id?, pool_id?, source_id?, status?, candidate_ids?: string[] } */
    audience: obj("audience"),
    /** draft | previewed | confirmed | sending | done | cancelled */
    status: text("status").notNull().default("draft"),
    preview: obj("preview"),
    /** hash of the preview; confirming needs the same value, so a person confirms exactly what they saw */
    previewHash: text("preview_hash"),
    estimate: obj("estimate"),
    counts: obj("counts"),
    confirmedBy: userRef("confirmed_by"),
    confirmedAt: tstz("confirmed_at"),
    testSentAt: tstz("test_sent_at"),
    createdBy: userRef("created_by"),
    ...timestamps(),
  },
  (t) => [index("comms_bulk_ws_idx").on(t.workspaceId, t.status)],
);

/** Append only: every opt out and opt in with the keyword, the channel, the legal basis and who or what recorded it. */
export const commsConsentLedger = pgTable(
  "comms_consent_ledger",
  {
    id: idColumn(),
    workspaceId: ws(),
    candidateId: uuid("candidate_id").references(() => candidates.id, { onDelete: "set null" }),
    /** all | email | whatsapp | sms */
    channel: text("channel").notNull(),
    addressIdx: text("address_idx"),
    kind: text("kind").notNull(), // opt_out | opt_in
    keyword: text("keyword"),
    /** consent | withdrawal | request_of_the_person | legitimate_interest | contract */
    legalBasis: text("legal_basis").notNull(),
    /** inbound_keyword | recruiter | candidate_link | import | provider */
    source: text("source").notNull(),
    messageId: uuid("message_id"),
    recordedBy: userRef("recorded_by"),
    note: text("note"),
    ...timestamps(),
  },
  (t) => [
    index("comms_ledger_candidate_idx").on(t.workspaceId, t.candidateId, t.createdAt),
    index("comms_ledger_addr_idx").on(t.workspaceId, t.addressIdx),
  ],
);

/** The current suppression list: nothing is sent to an address or candidate listed here on the channel (or on all channels). */
export const commsSuppressions = pgTable(
  "comms_suppressions",
  {
    id: idColumn(),
    workspaceId: ws(),
    candidateId: uuid("candidate_id").references(() => candidates.id, { onDelete: "cascade" }),
    /** all | email | whatsapp | sms | marketing (marketing only: transactional messages still go) */
    channel: text("channel").notNull(),
    addressIdx: text("address_idx"),
    /** rows adopted from the old capture list, which kept only a hash of the address */
    legacyHash: text("legacy_hash"),
    reason: text("reason").notNull().default("opt_out"),
    since: tstz("since")
      .notNull()
      .default(sql`now()`),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("comms_supp_addr_uq")
      .on(t.workspaceId, t.channel, t.addressIdx)
      .where(sql`${t.addressIdx} is not null`),
    uniqueIndex("comms_supp_cand_uq")
      .on(t.workspaceId, t.channel, t.candidateId)
      .where(sql`${t.candidateId} is not null`),
    uniqueIndex("comms_supp_legacy_uq")
      .on(t.workspaceId, t.channel, t.legacyHash)
      .where(sql`${t.legacyHash} is not null`),
  ],
);

/**
 * Provider rate caps, counted atomically before the provider is called: one row per workspace, provider and clock window (a minute or a day).
 * The sender raises the count with one conditional upsert, so several workers can never go over a cap together.
 */
export const commsRateCounters = pgTable(
  "comms_rate_counters",
  {
    id: idColumn(),
    workspaceId: ws(),
    provider: text("provider").notNull(),
    /** m (minute) | d (day) */
    windowKind: text("window_kind").notNull(),
    windowStart: tstz("window_start").notNull(),
    n: integer("n").notNull().default(0),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("comms_rate_window_uq").on(t.workspaceId, t.provider, t.windowKind, t.windowStart),
  ],
);
