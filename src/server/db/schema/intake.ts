/**
 * Phase 1 part B: intake. Batches and items (bulk upload, ZIP, spreadsheet rows, API, careers site), injection flags (plan 9.6),
 * saved spreadsheet column mappings, duplicate reviews and the merge audit with undo data.
 */
import { sql } from "drizzle-orm";
import {
  index,
  integer,
  jsonb,
  pgTable,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { idColumn, timestamps } from "./common";
import { users, workspaces } from "./core";
import { jobs } from "./ats";
import { applications, candidateFiles, candidates, talentPools } from "./candidates";
import { interviews } from "./interviews";

const ws = () =>
  uuid("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" });
const userRef = (name: string) => uuid(name).references(() => users.id, { onDelete: "set null" });
const jsonb0 = (name: string, empty: "{}" | "[]" = "{}") =>
  jsonb(name)
    .notNull()
    .default(empty === "{}" ? sql`'{}'::jsonb` : sql`'[]'::jsonb`);

export const intakeBatches = pgTable(
  "intake_batches",
  {
    id: idColumn(),
    workspaceId: ws(),
    name: text("name").notNull(),
    kind: text("kind").notNull().default("files"), // files | zip | spreadsheet | api | careers | email | other
    status: text("status").notNull().default("open"), // open | cancelled
    jobId: uuid("job_id").references(() => jobs.id, { onDelete: "set null" }),
    poolId: uuid("pool_id").references(() => talentPools.id, { onDelete: "set null" }),
    sourceKey: text("source_key"),
    options: jsonb0("options"), // { dryRun, mappingId, consent, ... }
    createdBy: userRef("created_by"),
    ...timestamps(),
  },
  (t) => [index("intake_batches_ws_idx").on(t.workspaceId, t.createdAt)],
);

export const intakeItems = pgTable(
  "intake_items",
  {
    id: idColumn(),
    workspaceId: ws(),
    batchId: uuid("batch_id")
      .notNull()
      .references(() => intakeBatches.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull().default(0),
    kind: text("kind").notNull().default("file"), // file | row
    filename: text("filename").notNull(),
    mime: text("mime"), // by content, not by name
    sizeBytes: integer("size_bytes"),
    sha256: text("sha256"),
    storageKey: text("storage_key"),
    // queued | scanning | parsing | extracting | processed | needs_review | duplicate | failed | blocked
    status: text("status").notNull().default("queued"),
    reason: text("reason"), // plain sentence when failed, blocked, duplicate or needs review
    attempts: integer("attempts").notNull().default(0),
    candidateId: uuid("candidate_id").references(() => candidates.id, { onDelete: "set null" }),
    applicationId: uuid("application_id").references(() => applications.id, {
      onDelete: "set null",
    }),
    fileId: uuid("file_id").references(() => candidateFiles.id, { onDelete: "set null" }),
    duplicateOfId: uuid("duplicate_of_id").references(() => candidates.id, {
      onDelete: "set null",
    }),
    profile: jsonb("profile"), // the extracted profile (IntakeProfile) before and after review edits
    fieldConfidence: jsonb0("field_confidence"),
    quality: real("quality"), // 0..1 overall parse confidence
    parseInfo: jsonb0("parse_info"), // parser, ocr, pages, ms, model, prompt version
    securityFlags: integer("security_flags").notNull().default(0),
    rowData: jsonb("row_data"), // spreadsheet rows: the mapped input row
    reviewedBy: userRef("reviewed_by"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    index("intake_items_batch_idx").on(t.batchId, t.status),
    index("intake_items_ws_status_idx").on(t.workspaceId, t.status),
    uniqueIndex("intake_items_batch_file_uq").on(t.batchId, t.kind, t.sha256, t.filename),
  ],
);

/** A manipulation attempt found in a resume or answer: the exact text, where it hid, and the recruiter's decision. */
export const injectionFlags = pgTable(
  "injection_flags",
  {
    id: idColumn(),
    workspaceId: ws(),
    candidateId: uuid("candidate_id").references(() => candidates.id, { onDelete: "cascade" }),
    itemId: uuid("item_id").references(() => intakeItems.id, { onDelete: "cascade" }),
    fileId: uuid("file_id").references(() => candidateFiles.id, { onDelete: "set null" }),
    /** transcript flags: the interview they came from, so withdrawal, "no" in the room and retention can delete them */
    interviewId: uuid("interview_id").references(() => interviews.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(), // injection_pattern | hidden_text | metadata | base64 | invisible_unicode | llm_guard | docx_field | ...
    channel: text("channel").notNull().default("text"), // text | white_on_white | tiny_text | off_page | metadata | docx_hidden | html_hidden | base64 | ...
    severity: text("severity").notNull().default("medium"), // high | medium | low
    patternId: text("pattern_id"),
    excerpt: text("excerpt").notNull(), // the exact text, capped
    page: integer("page"),
    score: real("score"),
    detector: text("detector").notNull().default("magnet"), // magnet | llm_guard | magnet-ml
    status: text("status").notNull().default("open"), // open | dismissed | confirmed
    decidedBy: userRef("decided_by"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    note: text("note"),
    ...timestamps(),
  },
  (t) => [
    index("injection_flags_candidate_idx").on(t.candidateId, t.status),
    index("injection_flags_item_idx").on(t.itemId),
    index("injection_flags_interview_idx").on(t.interviewId),
    index("injection_flags_ws_status_idx").on(t.workspaceId, t.status),
  ],
);

export const importMappings = pgTable(
  "import_mappings",
  {
    id: idColumn(),
    workspaceId: ws(),
    name: text("name").notNull(),
    mapping: jsonb0("mapping"), // { "<our field>": "<column header>" }
    createdBy: userRef("created_by"),
    ...timestamps(),
  },
  (t) => [uniqueIndex("import_mappings_name_uq").on(t.workspaceId, t.name)],
);

export const duplicateReviews = pgTable(
  "duplicate_reviews",
  {
    id: idColumn(),
    workspaceId: ws(),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }), // the newer record
    matchId: uuid("match_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }), // the existing record
    matchedOn: jsonb0("matched_on", "[]"), // ["email","phone","link","name_company"]
    confidence: real("confidence").notNull().default(1),
    status: text("status").notNull().default("open"), // open | merged | kept_separate
    decidedBy: userRef("decided_by"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    mergeId: uuid("merge_id"),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("duplicate_reviews_pair_uq").on(t.candidateId, t.matchId),
    index("duplicate_reviews_ws_status_idx").on(t.workspaceId, t.status),
  ],
);

/** Merge audit. `snapshot` has everything needed to undo within the window: the merged record, and the ids of every row that moved. */
export const candidateMerges = pgTable(
  "candidate_merges",
  {
    id: idColumn(),
    workspaceId: ws(),
    survivorId: uuid("survivor_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    mergedId: uuid("merged_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    snapshot: jsonb0("snapshot"),
    fieldChoices: jsonb0("field_choices"),
    mergedBy: userRef("merged_by"),
    undoUntil: timestamp("undo_until", { withTimezone: true }).notNull(),
    undoneAt: timestamp("undone_at", { withTimezone: true }),
    undoneBy: userRef("undone_by"),
    ...timestamps(),
  },
  (t) => [index("candidate_merges_survivor_idx").on(t.survivorId)],
);
