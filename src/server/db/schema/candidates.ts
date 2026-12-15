/**
 * Phase 1 part A: candidate side of the ATS. Designed so intake (parsing, bulk upload, dedupe, careers site) can write into it
 * without schema changes: identities carry blind indexes for exact match, files carry hash + parsed text, profiles are versioned.
 *
 * Personal fields are encrypted with the field encryption (security/crypto.ts, `*_enc` columns). Exact-match lookup uses a blind
 * index: HMAC-SHA256 of the normalised value with a key derived from APP_ENCRYPTION_KEY (`*_idx` columns, see ats/pii.ts).
 */
import { sql } from "drizzle-orm";
import {
  boolean,
  customType,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { idColumn, timestamps } from "./common";
import { users, workspaces } from "./core";
import { jobStages, jobs } from "./ats";

const bytea = customType<{ data: Buffer }>({ dataType: () => "bytea" });
const ws = () =>
  uuid("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" });
const userRef = (name: string) => uuid(name).references(() => users.id, { onDelete: "set null" });

export const sources = pgTable(
  "sources",
  {
    id: idColumn(),
    workspaceId: ws(),
    key: text("key").notNull(),
    name: text("name").notNull(),
    kind: text("kind").notNull().default("other"), // careers_site | referral | agency | job_board | social | campus | import | manual | other
    active: boolean("active").notNull().default(true),
    ...timestamps(),
  },
  (t) => [uniqueIndex("sources_key_uq").on(t.workspaceId, t.key)],
);

export const candidates = pgTable(
  "candidates",
  {
    id: idColumn(),
    workspaceId: ws(),
    fullName: text("full_name").notNull(),
    headline: text("headline"),
    currentCompany: text("current_company"),
    currentTitle: text("current_title"),
    city: text("city"),
    totalExperienceMonths: integer("total_experience_months"),
    noticePeriodDays: integer("notice_period_days"),
    skills: jsonb("skills")
      .notNull()
      .default(sql`'[]'::jsonb`),
    currentCtcEnc: text("current_ctc_enc"), // encrypted decimal text
    expectedCtcEnc: text("expected_ctc_enc"),
    // primary contact, mirrored from candidate_identities for fast display; encrypted, with blind indexes for exact match
    emailEnc: text("email_enc"),
    emailIdx: text("email_idx"),
    phoneEnc: text("phone_enc"),
    phoneIdx: text("phone_idx"),
    sourceId: uuid("source_id").references(() => sources.id, { onDelete: "set null" }),
    ownerId: userRef("owner_id"), // recruiter looking after the person
    submittedBy: userRef("submitted_by"), // agency user who submitted the candidate (Agency sees only these)
    status: text("status").notNull().default("active"), // active | archived | do_not_contact | anonymised
    searchText: text("search_text").notNull().default(""), // name, headline, company, title, skills, city: full text search
    lastActivityAt: timestamp("last_activity_at", { withTimezone: true }),
    createdBy: userRef("created_by"),
    ...timestamps(),
  },
  (t) => [
    index("candidates_ws_idx").on(t.workspaceId, t.status),
    index("candidates_email_idx").on(t.workspaceId, t.emailIdx),
    index("candidates_phone_idx").on(t.workspaceId, t.phoneIdx),
    index("candidates_search_idx").using("gin", sql`to_tsvector('simple', ${t.searchText})`),
    index("candidates_submitted_idx").on(t.submittedBy),
  ],
);

/** Every email, phone and link a person has used. valueEnc is encrypted for email and phone; valueIdx is the blind index. */
export const candidateIdentities = pgTable(
  "candidate_identities",
  {
    id: idColumn(),
    workspaceId: ws(),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(), // email | phone | link
    label: text("label"), // work | personal | linkedin | github | portfolio ...
    valueEnc: text("value_enc").notNull(),
    valueIdx: text("value_idx").notNull(),
    isPrimary: boolean("is_primary").notNull().default(false),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("candidate_identities_uq").on(t.candidateId, t.kind, t.valueIdx),
    index("candidate_identities_lookup_idx").on(t.workspaceId, t.kind, t.valueIdx),
  ],
);

export const candidateFiles = pgTable(
  "candidate_files",
  {
    id: idColumn(),
    workspaceId: ws(),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    kind: text("kind").notNull().default("resume"), // resume | cover_letter | certificate | other
    originalName: text("original_name").notNull(),
    mime: text("mime"),
    sizeBytes: integer("size_bytes"),
    sha256: text("sha256"), // hash of the original bytes: exact duplicate file detection
    storage: text("storage").notNull().default("db"), // db | s3 (set by the intake storage layer)
    storageKey: text("storage_key"),
    content: bytea("content"), // original bytes when storage = db
    parsedText: text("parsed_text"),
    parseStatus: text("parse_status").notNull().default("pending"), // pending | parsed | failed | skipped
    parserVersion: text("parser_version"),
    isCurrent: boolean("is_current").notNull().default(true),
    uploadedBy: userRef("uploaded_by"),
    ...timestamps(),
  },
  (t) => [
    index("candidate_files_candidate_idx").on(t.candidateId),
    index("candidate_files_hash_idx").on(t.workspaceId, t.sha256),
  ],
);

/** Parsed profile JSON, one row per version. data follows the ParsedResume shape plus manual edits. */
export const candidateProfiles = pgTable(
  "candidate_profiles",
  {
    id: idColumn(),
    workspaceId: ws(),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    origin: text("origin").notNull().default("manual"), // parser | manual | ai
    fileId: uuid("file_id").references(() => candidateFiles.id, { onDelete: "set null" }),
    data: jsonb("data")
      .notNull()
      .default(sql`'{}'::jsonb`),
    confidence: real("confidence"),
    fieldConfidence: jsonb("field_confidence")
      .notNull()
      .default(sql`'{}'::jsonb`),
    isCurrent: boolean("is_current").notNull().default(true),
    createdBy: userRef("created_by"),
    ...timestamps(),
  },
  (t) => [uniqueIndex("candidate_profiles_version_uq").on(t.candidateId, t.version)],
);

export const consents = pgTable(
  "consents",
  {
    id: idColumn(),
    workspaceId: ws(),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    purpose: text("purpose").notNull(), // processing | talent_pool | marketing | whatsapp | email
    channel: text("channel"), // careers_site | form | email | import | manual
    given: boolean("given").notNull().default(true),
    givenAt: timestamp("given_at", { withTimezone: true }),
    withdrawnAt: timestamp("withdrawn_at", { withTimezone: true }),
    textVersion: text("text_version"),
    source: text("source"),
    ...timestamps(),
  },
  (t) => [index("consents_candidate_idx").on(t.candidateId, t.purpose)],
);

export const rejectionReasons = pgTable(
  "rejection_reasons",
  {
    id: idColumn(),
    workspaceId: ws(),
    key: text("key").notNull(),
    label: text("label").notNull(),
    kind: text("kind").notNull().default("reject"), // reject | withdraw
    position: integer("position").notNull().default(0),
    active: boolean("active").notNull().default(true),
    ...timestamps(),
  },
  (t) => [uniqueIndex("rejection_reasons_key_uq").on(t.workspaceId, t.kind, t.key)],
);

export const applications = pgTable(
  "applications",
  {
    id: idColumn(),
    workspaceId: ws(),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    stageId: uuid("stage_id").references(() => jobStages.id, { onDelete: "set null" }),
    status: text("status").notNull().default("active"), // active | rejected | withdrawn | hired
    sourceId: uuid("source_id").references(() => sources.id, { onDelete: "set null" }),
    trackedLinkId: uuid("tracked_link_id"),
    ownerId: userRef("owner_id"),
    submittedBy: userRef("submitted_by"),
    answers: jsonb("answers")
      .notNull()
      .default(sql`'[]'::jsonb`), // screening answers (untrusted data)
    matchScore: numeric("match_score", { precision: 5, scale: 2 }), // latest match score, denormalised for sorting
    knockedOut: boolean("knocked_out").notNull().default(false),
    appliedAt: timestamp("applied_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
    stageEnteredAt: timestamp("stage_entered_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
    slaDueAt: timestamp("sla_due_at", { withTimezone: true }),
    lastActivityAt: timestamp("last_activity_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("applications_candidate_job_uq").on(t.candidateId, t.jobId),
    index("applications_job_stage_idx").on(t.jobId, t.stageId, t.status),
    index("applications_ws_status_idx").on(t.workspaceId, t.status),
    index("applications_submitted_idx").on(t.submittedBy),
  ],
);

/** Who is assigned to look at an application (Interviewer sees only these). */
export const applicationAssignments = pgTable(
  "application_assignments",
  {
    id: idColumn(),
    workspaceId: ws(),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: text("role").notNull().default("interviewer"),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("application_assignments_uq").on(t.applicationId, t.userId),
    index("application_assignments_user_idx").on(t.userId),
  ],
);

/** The timeline: every touch. type examples: created, stage_changed, rejected, withdrawn, reopened, note_added, tag_added, scored. */
export const applicationEvents = pgTable(
  "application_events",
  {
    id: idColumn(),
    workspaceId: ws(),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    applicationId: uuid("application_id").references(() => applications.id, {
      onDelete: "cascade",
    }),
    jobId: uuid("job_id").references(() => jobs.id, { onDelete: "set null" }),
    type: text("type").notNull(),
    fromStageId: uuid("from_stage_id"),
    toStageId: uuid("to_stage_id"),
    actorId: userRef("actor_id"),
    actorLabel: text("actor_label"),
    data: jsonb("data")
      .notNull()
      .default(sql`'{}'::jsonb`),
    ...timestamps(),
  },
  (t) => [
    index("application_events_application_idx").on(t.applicationId, t.createdAt),
    index("application_events_candidate_idx").on(t.candidateId, t.createdAt),
  ],
);

/** AI or rule scores. Every score keeps criteria, evidence, model and prompt version (plan rule 6). */
export const applicationScores = pgTable(
  "application_scores",
  {
    id: idColumn(),
    workspaceId: ws(),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(), // match | knockout | fit
    score: numeric("score", { precision: 5, scale: 2 }),
    passed: boolean("passed"),
    modelVersion: text("model_version").notNull(),
    promptVersion: text("prompt_version"),
    rubricVersion: integer("rubric_version"),
    criteria: jsonb("criteria")
      .notNull()
      .default(sql`'[]'::jsonb`),
    evidence: jsonb("evidence")
      .notNull()
      .default(sql`'[]'::jsonb`),
    summary: text("summary"),
    /** Phase 2 part A: sha256 of the redacted text the model saw (cache key with rubric and prompt version), cost, and the rest of the result
     * (knock-outs, risks, questions, to verify, range, confidence, redaction counts). */
    resumeHash: text("resume_hash"),
    costUsd: numeric("cost_usd", { precision: 10, scale: 6 }),
    details: jsonb("details")
      .notNull()
      .default(sql`'{}'::jsonb`),
    isCurrent: boolean("is_current").notNull().default(true),
    createdBy: userRef("created_by"),
    ...timestamps(),
  },
  (t) => [
    index("application_scores_application_idx").on(t.applicationId, t.kind),
    index("application_scores_current_idx").on(t.applicationId, t.isCurrent),
    // at most one current score per application and kind, whatever races
    uniqueIndex("application_scores_one_current_uq")
      .on(t.applicationId, t.kind)
      .where(sql`${t.isCurrent}`),
    index("application_scores_hash_idx").on(t.resumeHash),
  ],
);

export const rejections = pgTable(
  "rejections",
  {
    id: idColumn(),
    workspaceId: ws(),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    reasonId: uuid("reason_id").references(() => rejectionReasons.id, { onDelete: "set null" }),
    kind: text("kind").notNull().default("reject"), // reject | withdraw
    fromStageId: uuid("from_stage_id"),
    note: text("note"),
    message: jsonb("message"), // template message stub { template, subject, body, sent: false }
    actorId: userRef("actor_id"),
    reopenedAt: timestamp("reopened_at", { withTimezone: true }),
    reopenedBy: userRef("reopened_by"),
    ...timestamps(),
  },
  (t) => [index("rejections_application_idx").on(t.applicationId)],
);

export const trackedLinks = pgTable(
  "tracked_links",
  {
    id: idColumn(),
    workspaceId: ws(),
    code: text("code").notNull(),
    jobId: uuid("job_id").references(() => jobs.id, { onDelete: "cascade" }),
    sourceId: uuid("source_id").references(() => sources.id, { onDelete: "set null" }),
    campaign: text("campaign"),
    destination: text("destination").notNull().default(""),
    clicks: integer("clicks").notNull().default(0),
    applies: integer("applies").notNull().default(0),
    active: boolean("active").notNull().default(true),
    createdBy: userRef("created_by"),
    ...timestamps(),
  },
  (t) => [uniqueIndex("tracked_links_code_uq").on(t.code)],
);

export const talentPools = pgTable(
  "talent_pools",
  {
    id: idColumn(),
    workspaceId: ws(),
    name: text("name").notNull(),
    description: text("description"),
    kind: text("kind").notNull().default("manual"), // manual | skill | city | college | batch | silver_medalist
    ownerId: userRef("owner_id"),
    archived: boolean("archived").notNull().default(false),
    ...timestamps(),
  },
  (t) => [uniqueIndex("talent_pools_name_uq").on(t.workspaceId, t.name)],
);

export const poolMembers = pgTable(
  "pool_members",
  {
    id: idColumn(),
    workspaceId: ws(),
    poolId: uuid("pool_id")
      .notNull()
      .references(() => talentPools.id, { onDelete: "cascade" }),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    note: text("note"),
    addedBy: userRef("added_by"),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("pool_members_uq").on(t.poolId, t.candidateId),
    index("pool_members_candidate_idx").on(t.candidateId),
  ],
);

export const tags = pgTable(
  "tags",
  {
    id: idColumn(),
    workspaceId: ws(),
    name: text("name").notNull(), // stored lower case
    color: text("color").notNull().default("teal"),
    ...timestamps(),
  },
  (t) => [uniqueIndex("tags_name_uq").on(t.workspaceId, t.name)],
);

export const candidateTags = pgTable(
  "candidate_tags",
  {
    id: idColumn(),
    workspaceId: ws(),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    tagId: uuid("tag_id")
      .notNull()
      .references(() => tags.id, { onDelete: "cascade" }),
    addedBy: userRef("added_by"),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("candidate_tags_uq").on(t.candidateId, t.tagId),
    index("candidate_tags_tag_idx").on(t.tagId),
  ],
);

/** Notes. bodyEnc is encrypted. Private notes are only for the author and Magnet Admin. mentions = user ids. */
export const notes = pgTable(
  "notes",
  {
    id: idColumn(),
    workspaceId: ws(),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    applicationId: uuid("application_id").references(() => applications.id, {
      onDelete: "set null",
    }),
    authorId: userRef("author_id"),
    bodyEnc: text("body_enc").notNull(),
    isPrivate: boolean("is_private").notNull().default(false),
    mentions: jsonb("mentions")
      .notNull()
      .default(sql`'[]'::jsonb`),
    ...timestamps(),
  },
  (t) => [index("notes_candidate_idx").on(t.candidateId, t.createdAt)],
);

export const tasks = pgTable(
  "tasks",
  {
    id: idColumn(),
    workspaceId: ws(),
    title: text("title").notNull(),
    kind: text("kind").notNull().default("todo"), // todo | sla_nudge | follow_up
    candidateId: uuid("candidate_id").references(() => candidates.id, { onDelete: "cascade" }),
    applicationId: uuid("application_id").references(() => applications.id, {
      onDelete: "cascade",
    }),
    jobId: uuid("job_id").references(() => jobs.id, { onDelete: "set null" }),
    assigneeId: userRef("assignee_id"),
    dueAt: timestamp("due_at", { withTimezone: true }),
    status: text("status").notNull().default("open"), // open | done
    doneAt: timestamp("done_at", { withTimezone: true }),
    dedupeKey: text("dedupe_key"), // one SLA nudge per application and stage
    createdBy: userRef("created_by"),
    ...timestamps(),
  },
  (t) => [
    index("tasks_assignee_idx").on(t.workspaceId, t.assigneeId, t.status),
    uniqueIndex("tasks_dedupe_uq")
      .on(t.workspaceId, t.dedupeKey)
      .where(sql`${t.dedupeKey} is not null`),
  ],
);
