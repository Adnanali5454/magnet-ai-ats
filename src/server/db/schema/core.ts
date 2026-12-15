import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { idColumn, timestamps } from "./common";

/** Internal workspace now; one per client later (plan 7.18). Everything tenant-owned carries workspace_id. */
export const workspaces = pgTable(
  "workspaces",
  {
    id: idColumn(),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    kind: text("kind").notNull().default("internal"), // internal | client
    active: boolean("active").notNull().default(true),
    ...timestamps(),
  },
  (t) => [uniqueIndex("workspaces_slug_uq").on(t.slug)],
);

/** Staff users, mapped by email. entra_object_id is filled at the first Microsoft sign-in (added in Phase 0 part 2). */
export const users = pgTable(
  "users",
  {
    id: idColumn(),
    email: text("email").notNull(), // stored lower case
    name: text("name").notNull(),
    entraObjectId: text("entra_object_id"),
    active: boolean("active").notNull().default(true),
    lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("users_email_uq").on(t.email),
    uniqueIndex("users_entra_object_id_uq")
      .on(t.entraObjectId)
      .where(sql`${t.entraObjectId} is not null`),
  ],
);

export const roles = pgTable(
  "roles",
  {
    id: idColumn(),
    key: text("key").notNull(), // see src/lib/roles.ts
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    isSystem: boolean("is_system").notNull().default(true),
    ...timestamps(),
  },
  (t) => [uniqueIndex("roles_key_uq").on(t.key)],
);

/** A user holds a role inside one workspace. */
export const userRoles = pgTable(
  "user_roles",
  {
    id: idColumn(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    roleId: uuid("role_id")
      .notNull()
      .references(() => roles.id, { onDelete: "cascade" }),
    ...timestamps(),
  },
  (t) => [
    unique("user_roles_uq").on(t.workspaceId, t.userId, t.roleId),
    index("user_roles_user_idx").on(t.userId),
  ],
);

/** Append only record of who did what. Sensitive changes write a row (before / after as JSON, secrets redacted by the caller). */
export const auditLog = pgTable(
  "audit_log",
  {
    id: idColumn(),
    workspaceId: uuid("workspace_id").references(() => workspaces.id, { onDelete: "set null" }),
    actorUserId: uuid("actor_user_id").references(() => users.id, { onDelete: "set null" }),
    actorLabel: text("actor_label"), // email or "system" / "api key ..." when there is no user row
    action: text("action").notNull(), // e.g. "user.role_added"
    entityType: text("entity_type"),
    entityId: text("entity_id"),
    before: jsonb("before"),
    after: jsonb("after"),
    ip: text("ip"),
    userAgent: text("user_agent"),
    ...timestamps(),
  },
  (t) => [
    index("audit_log_created_idx").on(t.createdAt),
    index("audit_log_entity_idx").on(t.entityType, t.entityId),
    index("audit_log_actor_idx").on(t.actorUserId),
  ],
);

/** Key/value settings per workspace. Secret values are stored as encrypted envelopes (src/server/security/crypto.ts). */
export const settings = pgTable(
  "settings",
  {
    id: idColumn(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    value: text("value").notNull(),
    isSecret: boolean("is_secret").notNull().default(false),
    updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
    ...timestamps(),
  },
  (t) => [unique("settings_ws_key_uq").on(t.workspaceId, t.key)],
);
