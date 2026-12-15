import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { idColumn, timestamps } from "./common";
import { connectors } from "./integrations";
import { users, workspaces } from "./core";

/**
 * Integration platform tables (Phase 0 part 2): connector logs and usage, API keys, idempotency, inbound webhooks and the
 * outbound webhook outbox. Plan sections 8.1 to 8.5.
 */

/** Raw request and response of every connector call, secrets masked before they are stored. */
export const integrationLogs = pgTable(
  "integration_logs",
  {
    id: idColumn(),
    workspaceId: uuid("workspace_id").references(() => workspaces.id, { onDelete: "cascade" }),
    connectorId: uuid("connector_id").references(() => connectors.id, { onDelete: "set null" }),
    connectorType: text("connector_type").notNull(),
    direction: text("direction").notNull().default("outbound"), // outbound | inbound
    action: text("action").notNull(),
    method: text("method"),
    url: text("url"),
    requestHeaders: jsonb("request_headers"),
    requestBody: text("request_body"),
    responseStatus: integer("response_status"),
    responseBody: text("response_body"),
    durationMs: integer("duration_ms").notNull().default(0),
    ok: boolean("ok").notNull().default(true),
    error: text("error"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    ...timestamps(),
  },
  (t) => [
    index("integration_logs_connector_idx").on(t.workspaceId, t.connectorType, t.createdAt),
    index("integration_logs_created_idx").on(t.createdAt),
  ],
);

/** Calls per connector, metric and month ("2026-10"). */
export const connectorUsage = pgTable(
  "connector_usage",
  {
    id: idColumn(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    connectorType: text("connector_type").notNull(),
    period: text("period").notNull(),
    metric: text("metric").notNull(), // calls | errors | messages
    count: integer("count").notNull().default(0),
    ...timestamps(),
  },
  (t) => [unique("connector_usage_uq").on(t.workspaceId, t.connectorType, t.period, t.metric)],
);

/** Public API keys. Only the SHA-256 hash is stored; the plaintext is shown once when the key is created. */
export const apiKeys = pgTable(
  "api_keys",
  {
    id: idColumn(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    prefix: text("prefix").notNull(), // first characters, safe to show
    keyHash: text("key_hash").notNull().unique(),
    scopes: jsonb("scopes").notNull().default(["read"]), // read | write
    rateLimitPerMin: integer("rate_limit_per_min").notNull().default(120),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    /** the key acts as this person (their roles, their audit trail); defaults to the creator */
    actAsUserId: uuid("act_as_user_id").references(() => users.id, { onDelete: "set null" }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [index("api_keys_ws_idx").on(t.workspaceId)],
);

/** Stored response of a POST that carried an Idempotency-Key, replayed for repeats. */
export const idempotencyKeys = pgTable(
  "idempotency_keys",
  {
    id: idColumn(),
    apiKeyId: uuid("api_key_id")
      .notNull()
      .references(() => apiKeys.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    method: text("method").notNull(),
    path: text("path").notNull(),
    requestHash: text("request_hash").notNull(),
    responseStatus: integer("response_status"), // null while the first request is still running
    responseBody: text("response_body"),
    ...timestamps(),
  },
  (t) => [unique("idempotency_keys_uq").on(t.apiKeyId, t.key)],
);

/** One inbound webhook URL: /hooks/in/<token>. The token is stored as a hash and as an envelope (so the URL can be shown again). */
export const webhookInboundSources = pgTable(
  "webhook_inbound_sources",
  {
    id: idColumn(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    tokenEncrypted: text("token_encrypted").notNull(),
    hmacSecretEncrypted: text("hmac_secret_encrypted"), // null: no signature check
    hmacHeader: text("hmac_header").notNull().default("x-signature-256"),
    /** field mapper: [{ from: "data.email", to: "email", default?: "..." }] */
    mapper: jsonb("mapper").notNull().default([]),
    /** the Magnet event or trigger this source raises, for example "lead.received" */
    targetEvent: text("target_event").notNull().default("lead.received"),
    enabled: boolean("enabled").notNull().default(true),
    lastReceivedAt: timestamp("last_received_at", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    ...timestamps(),
  },
  (t) => [index("webhook_inbound_sources_ws_idx").on(t.workspaceId)],
);

export const webhookInboundLog = pgTable(
  "webhook_inbound_log",
  {
    id: idColumn(),
    sourceId: uuid("source_id")
      .notNull()
      .references(() => webhookInboundSources.id, { onDelete: "cascade" }),
    status: text("status").notNull(), // accepted | rejected_signature | duplicate | disabled | invalid_payload | error
    dedupeKey: text("dedupe_key"),
    headers: jsonb("headers"),
    payload: text("payload"),
    mapped: jsonb("mapped"),
    error: text("error"),
    replayOf: uuid("replay_of"),
    ...timestamps(),
  },
  (t) => [
    index("webhook_inbound_log_source_idx").on(t.sourceId, t.createdAt),
    // one accepted delivery per dedupe key: this is the replay protection
    unique("webhook_inbound_log_dedupe_uq").on(t.sourceId, t.dedupeKey),
  ],
);

/** Outbound subscriptions: any URL for any event in the catalogue. */
export const webhookSubscriptions = pgTable(
  "webhook_subscriptions",
  {
    id: idColumn(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    url: text("url").notNull(),
    description: text("description"),
    events: jsonb("events").notNull().default([]), // ["candidate.created"] or ["*"]
    secretEncrypted: text("secret_encrypted").notNull(), // whsec_... Standard Webhooks secret
    includeSensitive: boolean("include_sensitive").notNull().default(false),
    enabled: boolean("enabled").notNull().default(true),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    ...timestamps(),
  },
  (t) => [index("webhook_subscriptions_ws_idx").on(t.workspaceId)],
);

/** The outbox: one row per (event, subscription). processOutbox() delivers due rows with retries and backoff. */
export const webhookDeliveriesOut = pgTable(
  "webhook_deliveries_out",
  {
    id: idColumn(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    subscriptionId: uuid("subscription_id")
      .notNull()
      .references(() => webhookSubscriptions.id, { onDelete: "cascade" }),
    eventId: text("event_id").notNull(), // also the webhook-id header, stable across retries
    eventType: text("event_type").notNull(),
    payload: jsonb("payload").notNull(),
    status: text("status").notNull().default("pending"), // pending | delivered | failed (will retry) | dead
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
    lastStatusCode: integer("last_status_code"),
    lastError: text("last_error"),
    lastResponse: text("last_response"),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    index("webhook_deliveries_due_idx").on(t.status, t.nextAttemptAt),
    index("webhook_deliveries_sub_idx").on(t.subscriptionId, t.createdAt),
  ],
);
