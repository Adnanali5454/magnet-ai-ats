import {
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { idColumn, timestamps } from "./common";
import { users, workspaces } from "./core";

/**
 * Connector skeleton (plan 8.1 and 8.5). Part 2 of Phase 0 adds the framework and the Control Center on top of these two tables.
 * `type` is the connector kind (for example "hris", "microsoft_365"); `status` is one of off | ok | warning | error.
 */
export const connectors = pgTable(
  "connectors",
  {
    id: idColumn(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    name: text("name").notNull(),
    enabled: boolean("enabled").notNull().default(false),
    status: text("status").notNull().default("off"),
    config: jsonb("config").notNull().default({}), // non secret settings only
    lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
    lastError: text("last_error"),
    /** "native" (Magnet calls the provider) or "via_hris" (Magnet asks HRIS to send, plan 8.1) */
    mode: text("mode").notNull().default("native"),
    /** the connected identity shown in the Control Center (mailbox, page, number) */
    account: text("account"),
    scopesGranted: jsonb("scopes_granted").notNull().default([]),
    lastSyncAt: timestamp("last_sync_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [unique("connectors_ws_type_name_uq").on(t.workspaceId, t.type, t.name)],
);

/** One encrypted value per credential key (api_key, refresh_token ...). value_encrypted is always an envelope. */
export const connectorCredentials = pgTable(
  "connector_credentials",
  {
    id: idColumn(),
    connectorId: uuid("connector_id")
      .notNull()
      .references(() => connectors.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    valueEncrypted: text("value_encrypted").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [unique("connector_credentials_uq").on(t.connectorId, t.key)],
);

/** Cost and quality log of every AI call (plan 9.5). Written by the AI gateway (Phase 0 part 2). Prompts are not stored here. */
export const aiCalls = pgTable(
  "ai_calls",
  {
    id: idColumn(),
    workspaceId: uuid("workspace_id").references(() => workspaces.id, { onDelete: "set null" }),
    task: text("task").notNull(), // parse | score | summarise | write | chat | embed
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    promptVersion: text("prompt_version"),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    costUsd: numeric("cost_usd", { precision: 12, scale: 6 }).notNull().default("0"),
    latencyMs: integer("latency_ms").notNull().default(0),
    cacheHit: boolean("cache_hit").notNull().default(false),
    status: text("status").notNull().default("ok"), // ok | error | invalid_output
    error: text("error"),
    inputHash: text("input_hash"),
    qualityScore: doublePrecision("quality_score"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    ...timestamps(),
  },
  (t) => [
    index("ai_calls_created_idx").on(t.createdAt),
    index("ai_calls_task_idx").on(t.task, t.createdAt),
    index("ai_calls_hash_idx").on(t.inputHash),
  ],
);
