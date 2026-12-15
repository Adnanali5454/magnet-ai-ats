/**
 * Phase 2 part B: rediscovery search (pgvector), Ask Magnet conversations and the AI usage tags.
 *  - candidate_embeddings / job_embeddings: one vector per candidate (profile text without name or contact details) and per job, HNSW cosine index.
 *  - chat_*: Ask Magnet history. Text is encrypted at rest (security/crypto.ts) and only its owner can read it; rows expire after 30 days.
 *  - ai_call_tags: links an ai_calls row to a job or a conversation so the cost dashboard can group by job.
 */
import { sql } from "drizzle-orm";
import {
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  vector,
} from "drizzle-orm/pg-core";
import { idColumn, timestamps } from "./common";
import { users, workspaces } from "./core";
import { aiCalls } from "./integrations";
import { jobs } from "./ats";
import { candidates } from "./candidates";

export const EMBEDDING_DIMENSIONS = 1536;
const ws = () =>
  uuid("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" });

export const candidateEmbeddings = pgTable(
  "candidate_embeddings",
  {
    id: idColumn(),
    workspaceId: ws(),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    model: text("model").notNull(),
    contentHash: text("content_hash").notNull(),
    embedding: vector("embedding", { dimensions: EMBEDDING_DIMENSIONS }).notNull(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("candidate_embeddings_candidate_uq").on(t.candidateId),
    index("candidate_embeddings_ws_idx").on(t.workspaceId, t.model),
    index("candidate_embeddings_hnsw").using("hnsw", t.embedding.op("vector_cosine_ops")),
  ],
);

export const jobEmbeddings = pgTable(
  "job_embeddings",
  {
    id: idColumn(),
    workspaceId: ws(),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    model: text("model").notNull(),
    contentHash: text("content_hash").notNull(),
    embedding: vector("embedding", { dimensions: EMBEDDING_DIMENSIONS }).notNull(),
    ...timestamps(),
  },
  (t) => [uniqueIndex("job_embeddings_job_uq").on(t.jobId)],
);

export const chatConversations = pgTable(
  "chat_conversations",
  {
    id: idColumn(),
    workspaceId: ws(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    titleEnc: text("title_enc").notNull(),
    /** where the chat was opened: { kind: "job" | "candidate" | "report" | "page", id?: string } (ids only, no personal data) */
    context: jsonb("context")
      .notNull()
      .default(sql`'{}'::jsonb`),
    lastMessageAt: timestamp("last_message_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    ...timestamps(),
  },
  (t) => [
    index("chat_conversations_user_idx").on(t.userId, t.lastMessageAt),
    index("chat_conversations_expiry_idx").on(t.expiresAt),
  ],
);

export const chatMessages = pgTable(
  "chat_messages",
  {
    id: idColumn(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => chatConversations.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: text("role").notNull(), // user | assistant
    contentEnc: text("content_enc").notNull(),
    /** encrypted JSON: chart, confirmation card, tool trace (names only) */
    metaEnc: text("meta_enc"),
    ...timestamps(),
  },
  (t) => [index("chat_messages_conversation_idx").on(t.conversationId, t.createdAt)],
);

export const chatPendingActions = pgTable(
  "chat_pending_actions",
  {
    id: idColumn(),
    workspaceId: ws(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => chatConversations.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tool: text("tool").notNull(),
    /** the exact arguments the confirm click will run (built on the server, never taken from the browser) */
    args: jsonb("args").notNull(),
    preview: jsonb("preview").notNull(),
    status: text("status").notNull().default("pending"), // pending | executed | cancelled | expired | failed
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    resultSummary: text("result_summary"),
    ...timestamps(),
  },
  (t) => [index("chat_pending_user_idx").on(t.userId, t.status)],
);

export const aiCallTags = pgTable(
  "ai_call_tags",
  {
    id: idColumn(),
    callId: uuid("call_id")
      .notNull()
      .references(() => aiCalls.id, { onDelete: "cascade" }),
    workspaceId: ws(),
    jobId: uuid("job_id").references(() => jobs.id, { onDelete: "set null" }),
    conversationId: uuid("conversation_id").references(() => chatConversations.id, {
      onDelete: "set null",
    }),
    feature: text("feature").notNull(), // ask_magnet | screening | rediscovery | search
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("ai_call_tags_call_uq").on(t.callId),
    index("ai_call_tags_job_idx").on(t.jobId),
    index("ai_call_tags_ws_idx").on(t.workspaceId, t.feature),
  ],
);
