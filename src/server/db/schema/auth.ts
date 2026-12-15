import {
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

/** What the HRIS bridge last told us about a staff user. roles_refreshed_at drives the 24 hour grace rule when the bridge is down. */
export const staffAccess = pgTable(
  "staff_access",
  {
    id: idColumn(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    bridgeRoles: jsonb("bridge_roles").notNull().default([]),
    department: text("department"),
    employeeId: text("employee_id"),
    reportsToEmail: text("reports_to_email"),
    rolesRefreshedAt: timestamp("roles_refreshed_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [uniqueIndex("staff_access_user_uq").on(t.userId)],
);

/** Org structure copied from the bridge /org route: one row per kind (departments, designations, grades, branches, staffing_plans, companies). */
export const orgCache = pgTable(
  "org_cache",
  {
    id: idColumn(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    data: jsonb("data").notNull().default([]),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull(),
    ...timestamps(),
  },
  (t) => [uniqueIndex("org_cache_ws_kind_uq").on(t.workspaceId, t.kind)],
);

/**
 * Candidate sign-in requests (magic link and 6 digit code share one row). Only hashes are stored. A row is single use
 * (consumed_at), expires, and locks after too many wrong codes (attempts). No password anywhere.
 */
export const candidateLoginTokens = pgTable(
  "candidate_login_tokens",
  {
    id: idColumn(),
    email: text("email").notNull(), // lower case
    tokenHash: text("token_hash").notNull(), // sha256 of the link token
    codeHash: text("code_hash").notNull(), // hmac of email + code
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    attempts: integer("attempts").notNull().default(0),
    ip: text("ip"),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("candidate_login_tokens_hash_uq").on(t.tokenHash),
    index("candidate_login_tokens_email_idx").on(t.email, t.createdAt),
    index("candidate_login_tokens_ip_idx").on(t.ip, t.createdAt),
  ],
);
