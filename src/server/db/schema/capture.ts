/**
 * Phase 5 part B: capture channels. One ledger row per inbound event (a lead, an e-mail, a WhatsApp file, a pasted block, a sheet row),
 * written BEFORE anything else happens so a crash can never lose a lead. Docs: docs/CAPTURE.md.
 * The raw payload is encrypted at rest (AES-256-GCM, aad = capture_event:<id>:payload) and emptied after MAGNET_CAPTURE_PAYLOAD_DAYS.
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
import { candidates } from "./candidates";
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

/** channel: mailbox | meta | linkedin | whatsapp | paste | sheets. status: received | processing | done | duplicate | skipped | failed | dead. */
export const captureEvents = pgTable(
  "capture_events",
  {
    id: idColumn(),
    workspaceId: ws(),
    channel: text("channel").notNull(),
    kind: text("kind").notNull().default("event"),
    /** the provider's own id (leadgen_id, internet message id, WhatsApp message id, row hash): the idempotency key */
    externalId: text("external_id").notNull(),
    threadKey: text("thread_key"),
    status: text("status").notNull().default("received"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: tstz("next_attempt_at"),
    lockedAt: tstz("locked_at"),
    lastError: text("last_error"),
    jobId: uuid("job_id").references(() => jobs.id, { onDelete: "set null" }),
    candidateId: uuid("candidate_id").references(() => candidates.id, { onDelete: "set null" }),
    /** time the provider says the event happened (Meta created_time, mail received time) */
    occurredAt: tstz("occurred_at"),
    receivedAt: tstz("received_at")
      .notNull()
      .default(sql`now()`),
    processedAt: tstz("processed_at"),
    payloadEnc: text("payload_enc"),
    result: json("result"),
    replayOf: uuid("replay_of"),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("capture_events_ext_uq").on(t.workspaceId, t.channel, t.externalId),
    index("capture_events_status_idx").on(t.workspaceId, t.channel, t.status),
    index("capture_events_due_idx").on(t.status, t.nextAttemptAt),
    index("capture_events_thread_idx").on(t.workspaceId, t.channel, t.threadKey),
  ],
);

/** Settings and cursors per channel. config: what a person sets. state: what the code remembers (cursors, subscription ids). */
export const captureChannels = pgTable(
  "capture_channels",
  {
    id: idColumn(),
    workspaceId: ws(),
    channel: text("channel").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    config: json("config"),
    state: json("state"),
    lastEventAt: tstz("last_event_at"),
    lastSuccessAt: tstz("last_success_at"),
    lastErrorAt: tstz("last_error_at"),
    lastError: text("last_error"),
    ...timestamps(),
  },
  (t) => [uniqueIndex("capture_channels_uq").on(t.workspaceId, t.channel)],
);

/** A Google Sheet or Excel Online workbook tied to a job or pool. direction: import (rows become candidates) | export (a pipeline snapshot is written). */
export const captureSheetSyncs = pgTable(
  "capture_sheet_syncs",
  {
    id: idColumn(),
    workspaceId: ws(),
    provider: text("provider").notNull(),
    name: text("name").notNull(),
    sheetRef: text("sheet_ref").notNull(),
    tab: text("tab").notNull().default("Sheet1"),
    direction: text("direction").notNull().default("import"),
    jobId: uuid("job_id").references(() => jobs.id, { onDelete: "set null" }),
    poolId: uuid("pool_id"),
    mapping: json("mapping"),
    cursor: json("cursor"),
    enabled: boolean("enabled").notNull().default(true),
    everyMinutes: integer("every_minutes").notNull().default(15),
    lastSyncAt: tstz("last_sync_at"),
    lastError: text("last_error"),
    lastResult: json("last_result"),
    createdBy: userRef("created_by"),
    ...timestamps(),
  },
  (t) => [index("capture_sheet_syncs_ws_idx").on(t.workspaceId)],
);

/** Replies drafted for a person to approve (consent prompt on WhatsApp, welcome note after a LinkedIn comment). Nothing is sent without a click. */
export const captureDrafts = pgTable(
  "capture_drafts",
  {
    id: idColumn(),
    workspaceId: ws(),
    eventId: uuid("event_id").references(() => captureEvents.id, { onDelete: "set null" }),
    candidateId: uuid("candidate_id").references(() => candidates.id, { onDelete: "set null" }),
    channel: text("channel").notNull(),
    toEnc: text("to_enc").notNull(),
    /** sha256 of the normalised recipient (see suppression.ts addressHash): lets us find the consent prompt and honour an opt-out without decrypting */
    toHash: text("to_hash"),
    templateKey: text("template_key").notNull(),
    subject: text("subject"),
    body: text("body").notNull(),
    status: text("status").notNull().default("draft"),
    decidedBy: userRef("decided_by"),
    decidedAt: tstz("decided_at"),
    sendResult: json("send_result"),
    ...timestamps(),
  },
  (t) => [
    index("capture_drafts_status_idx").on(t.workspaceId, t.status),
    index("capture_drafts_to_hash_idx").on(t.workspaceId, t.toHash),
  ],
);
