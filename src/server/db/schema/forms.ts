/**
 * Phase 5 part A: Magnet Forms (plan 7.4). A form has settings, versions (one draft and one published per variant), responses (partial until
 * submitted), uploaded files and daily view counts. Answers are personal data: they are stored encrypted (answers_enc) and never copied
 * into logs. Candidate typed text is untrusted data everywhere.
 */
import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  numeric,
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
const obj = (name: string) =>
  jsonb(name)
    .notNull()
    .default(sql`'{}'::jsonb`);
const arr = (name: string) =>
  jsonb(name)
    .notNull()
    .default(sql`'[]'::jsonb`);

export const forms = pgTable(
  "forms",
  {
    id: idColumn(),
    workspaceId: ws(),
    name: text("name").notNull(),
    /** public address /f/<slug>; unique across the server */
    slug: text("slug").notNull(),
    /** draft (never published) | published | closed (stopped by a person, date or limit) | archived */
    status: text("status").notNull().default("draft"),
    /** FormSettings JSON (src/lib/forms/types.ts): links to job, pool, drive, campaign, wiring, limits, A/B, recovery */
    settings: obj("settings"),
    templateKey: text("template_key"),
    /** drafted by AI: a person must review it before it can be published */
    aiDrafted: boolean("ai_drafted").notNull().default(false),
    reviewedBy: userRef("reviewed_by"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    /** fingerprint of the draft content the person reviewed; publishing an AI draft needs it to match the current content */
    reviewedHash: text("reviewed_hash"),
    createdBy: userRef("created_by"),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("forms_slug_uq").on(t.slug),
    index("forms_ws_idx").on(t.workspaceId, t.status),
  ],
);

export const formVersions = pgTable(
  "form_versions",
  {
    id: idColumn(),
    workspaceId: ws(),
    formId: uuid("form_id")
      .notNull()
      .references(() => forms.id, { onDelete: "cascade" }),
    /** A is the main form; B exists only while an A/B test runs */
    variant: text("variant").notNull().default("A"),
    version: integer("version").notNull(),
    /** draft (the working copy) | published (live) | superseded (older published copy, kept for the responses made on it) */
    status: text("status").notNull().default("draft"),
    definition: obj("definition"),
    note: text("note"),
    createdBy: userRef("created_by"),
    publishedBy: userRef("published_by"),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("form_versions_uq").on(t.formId, t.variant, t.version),
    uniqueIndex("form_versions_one_draft_uq")
      .on(t.formId, t.variant)
      .where(sql`${t.status} = 'draft'`),
    uniqueIndex("form_versions_one_live_uq")
      .on(t.formId, t.variant)
      .where(sql`${t.status} = 'published'`),
  ],
);

export const formResponses = pgTable(
  "form_responses",
  {
    id: idColumn(),
    workspaceId: ws(),
    formId: uuid("form_id")
      .notNull()
      .references(() => forms.id, { onDelete: "cascade" }),
    versionId: uuid("version_id")
      .notNull()
      .references(() => formVersions.id, { onDelete: "restrict" }),
    variant: text("variant").notNull().default("A"),
    /** partial (saved as the person types) | completed | spam (honeypot or impossible speed: kept for review, never wired) | review (a second response for an email the form already has: parked for a person, never wired) */
    status: text("status").notNull().default("partial"),
    /** sha256 of the resume secret; the secret itself lives only in the person's link and browser */
    tokenHash: text("token_hash").notNull(),
    /** encrypted JSON of the answers (field encryption, AAD form_response:<id>:answers) */
    answersEnc: text("answers_enc"),
    hidden: obj("hidden"),
    locale: text("locale"),
    device: text("device").notNull().default("desktop"),
    currentQuestion: text("current_question"),
    /** question ids the person got to see, in order (drop-off analytics) */
    visited: arr("visited"),
    answeredCount: integer("answered_count").notNull().default(0),
    saveCount: integer("save_count").notNull().default(0),
    score: numeric("score", { precision: 12, scale: 2 }),
    maxScore: numeric("max_score", { precision: 12, scale: 2 }),
    endingId: text("ending_id"),
    /** question ids whose answer did not meet the knock-out rule: a flag for a person, never a decision */
    knockedOut: arr("knocked_out"),
    emailIdx: text("email_idx"),
    /** set to the email index while the form dedupes by email and the response is completed: one finished response per email, enforced by the database */
    dedupeKey: text("dedupe_key"),
    source: text("source"),
    campaign: text("campaign"),
    candidateId: uuid("candidate_id").references(() => candidates.id, { onDelete: "set null" }),
    applicationId: uuid("application_id").references(() => applications.id, {
      onDelete: "set null",
    }),
    /** hash of the network address, for rate limits and counting; never the address itself */
    ipHash: text("ip_hash"),
    /** how the wiring step went: ok | none | error text for a person to read */
    wiring: text("wiring"),
    /** blind index of the phone a WhatsApp recovery message went to (per number limit) */
    recoveryPhoneIdx: text("recovery_phone_idx"),
    /** drop-off recovery: null | sent | skipped */
    recoveryState: text("recovery_state"),
    recoverySentAt: timestamp("recovery_sent_at", { withTimezone: true }),
    startedAt: timestamp("started_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
    lastSavedAt: timestamp("last_saved_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    durationMs: integer("duration_ms"),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("form_responses_token_uq").on(t.tokenHash),
    index("form_responses_form_idx").on(t.formId, t.status, t.startedAt),
    index("form_responses_email_idx").on(t.formId, t.emailIdx),
    index("form_responses_recovery_idx").on(t.status, t.recoveryState, t.lastSavedAt),
    uniqueIndex("form_responses_dedupe_uq")
      .on(t.formId, t.dedupeKey)
      .where(sql`${t.status} = 'completed' and ${t.dedupeKey} is not null`),
    index("form_responses_recovery_sent_idx").on(t.emailIdx, t.recoverySentAt),
  ],
);

/** Files uploaded into a form (resume, portfolio, video, audio, signature). Bytes live in the intake storage; scanned for viruses before use. */
export const formFiles = pgTable(
  "form_files",
  {
    id: idColumn(),
    workspaceId: ws(),
    formId: uuid("form_id")
      .notNull()
      .references(() => forms.id, { onDelete: "cascade" }),
    responseId: uuid("response_id")
      .notNull()
      .references(() => formResponses.id, { onDelete: "cascade" }),
    questionId: text("question_id").notNull(),
    name: text("name").notNull(),
    mime: text("mime").notNull(),
    kind: text("kind").notNull().default("file"), // file | video | audio | signature
    sizeBytes: integer("size_bytes").notNull(),
    sha256: text("sha256").notNull(),
    storageKey: text("storage_key").notNull(),
    scan: text("scan").notNull().default("skipped"), // clean | skipped | infected
    candidateFileId: uuid("candidate_file_id"),
    ...timestamps(),
  },
  (t) => [index("form_files_response_idx").on(t.responseId, t.questionId)],
);

/** Page views per form, variant, day and device. Counted once per page load of a person (bots excluded). */
export const formViews = pgTable(
  "form_views",
  {
    id: idColumn(),
    workspaceId: ws(),
    formId: uuid("form_id")
      .notNull()
      .references(() => forms.id, { onDelete: "cascade" }),
    variant: text("variant").notNull().default("A"),
    day: text("day").notNull(), // YYYY-MM-DD
    device: text("device").notNull().default("desktop"),
    views: integer("views").notNull().default(0),
    ...timestamps(),
  },
  (t) => [uniqueIndex("form_views_uq").on(t.formId, t.variant, t.day, t.device)],
);
