/** Phase 1 part C: careers site pages (versioned), consent texts, job traffic, attribution and apply e-mail aliases. */
import { sql } from "drizzle-orm";
import {
  date,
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
import { applications, trackedLinks } from "./candidates";
import { jobs } from "./ats";
import { users, workspaces } from "./core";

const ws = () =>
  uuid("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" });

/** Puck page JSON, one row per saved version. status: draft (the latest working copy) | published (live) | archived. */
export const careersPageVersions = pgTable(
  "careers_page_versions",
  {
    id: idColumn(),
    workspaceId: ws(),
    pageKey: text("page_key").notNull().default("home"),
    version: integer("version").notNull(),
    status: text("status").notNull().default("draft"),
    data: jsonb("data")
      .notNull()
      .default(sql`'{}'::jsonb`),
    note: text("note"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    publishedBy: uuid("published_by").references(() => users.id, { onDelete: "set null" }),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("careers_page_versions_uq").on(t.workspaceId, t.pageKey, t.version),
    index("careers_page_versions_status_idx").on(t.workspaceId, t.pageKey, t.status),
  ],
);

/** The exact consent wording shown to a candidate, one row per purpose and version. consents.text_version points here. */
export const consentTexts = pgTable(
  "consent_texts",
  {
    id: idColumn(),
    workspaceId: ws(),
    purpose: text("purpose").notNull(), // processing | talent_pool | whatsapp
    version: text("version").notNull(),
    body: text("body").notNull(),
    ...timestamps(),
  },
  (t) => [uniqueIndex("consent_texts_uq").on(t.workspaceId, t.purpose, t.version)],
);

/** Views and clicks per job, day and channel (applies are counted from applications). */
export const jobTraffic = pgTable(
  "job_traffic",
  {
    id: idColumn(),
    workspaceId: ws(),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    sourceKey: text("source_key").notNull().default("direct"),
    kind: text("kind").notNull(), // view | click
    n: integer("n").notNull().default(0),
    ...timestamps(),
  },
  (t) => [uniqueIndex("job_traffic_uq").on(t.jobId, t.day, t.sourceKey, t.kind)],
);

/** Where an application came from: channel, campaign, referrer host and the tracked link. One row per application. */
export const applicationAttribution = pgTable(
  "application_attribution",
  {
    id: idColumn(),
    workspaceId: ws(),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    trackedLinkId: uuid("tracked_link_id").references(() => trackedLinks.id, {
      onDelete: "set null",
    }),
    sourceKey: text("source_key").notNull(),
    campaign: text("campaign"),
    referrer: text("referrer"),
    ...timestamps(),
  },
  (t) => [uniqueIndex("application_attribution_uq").on(t.applicationId)],
);

/** One apply e-mail address per job and channel (jobs+<code>-<channel>@domain). Inbound parsing arrives with the mailbox connector. */
export const jobEmailAliases = pgTable(
  "job_email_aliases",
  {
    id: idColumn(),
    workspaceId: ws(),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    channel: text("channel").notNull(),
    address: text("address").notNull(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("job_email_aliases_address_uq").on(t.address),
    uniqueIndex("job_email_aliases_job_channel_uq").on(t.jobId, t.channel),
  ],
);
