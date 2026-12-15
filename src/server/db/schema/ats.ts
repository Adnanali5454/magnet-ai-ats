/** Phase 1 part A: requisitions, jobs, stages, scorecards, team. Candidate side tables live in candidates.ts. */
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

const ws = () =>
  uuid("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" });
const userRef = (name: string) => uuid(name).references(() => users.id, { onDelete: "set null" });

/** A request to open a role. Moves draft -> pending_approval -> approved | rejected (or cancelled / closed). */
export const requisitions = pgTable(
  "requisitions",
  {
    id: idColumn(),
    workspaceId: ws(),
    code: text("code").notNull(), // REQ-0001
    title: text("title").notNull(),
    department: text("department").notNull(), // name from the HRIS org cache
    designation: text("designation"),
    grade: text("grade"),
    headcount: integer("headcount").notNull().default(1),
    budgetMin: numeric("budget_min", { precision: 14, scale: 2 }),
    budgetMax: numeric("budget_max", { precision: 14, scale: 2 }),
    budgetCurrency: text("budget_currency").notNull().default("INR"),
    reason: text("reason").notNull(), // new_role | replacement | expansion | backfill | other
    reasonNote: text("reason_note"),
    urgency: text("urgency").notNull().default("normal"), // low | normal | high | critical
    status: text("status").notNull().default("draft"),
    currentStep: integer("current_step").notNull().default(0),
    chain: jsonb("chain")
      .notNull()
      .default(sql`'[]'::jsonb`), // snapshot of the approval chain at submit time
    requestedBy: userRef("requested_by"),
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("requisitions_code_uq").on(t.workspaceId, t.code),
    index("requisitions_status_idx").on(t.workspaceId, t.status),
  ],
);

export const requisitionApprovals = pgTable(
  "requisition_approvals",
  {
    id: idColumn(),
    workspaceId: ws(),
    requisitionId: uuid("requisition_id")
      .notNull()
      .references(() => requisitions.id, { onDelete: "cascade" }),
    step: integer("step").notNull(),
    stepKey: text("step_key").notNull(), // manager | department_head | hr (configurable)
    label: text("label").notNull(),
    approverRole: text("approver_role").notNull(),
    approverUserId: userRef("approver_user_id"), // optional: a named person for this step
    status: text("status").notNull().default("pending"), // pending | approved | rejected | skipped
    decidedBy: userRef("decided_by"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    comment: text("comment"),
    ...timestamps(),
  },
  (t) => [uniqueIndex("requisition_approvals_step_uq").on(t.requisitionId, t.step)],
);

export const jobs = pgTable(
  "jobs",
  {
    id: idColumn(),
    workspaceId: ws(),
    code: text("code").notNull(), // JOB-0001
    requisitionId: uuid("requisition_id").references(() => requisitions.id, {
      onDelete: "set null",
    }),
    title: text("title").notNull(),
    team: text("team"), // department
    designation: text("designation"),
    locationType: text("location_type").notNull().default("onsite"), // onsite | hybrid | remote
    locations: jsonb("locations")
      .notNull()
      .default(sql`'[]'::jsonb`),
    employmentType: text("employment_type").notNull().default("full_time"), // full_time | intern | contract
    expMinYears: numeric("exp_min_years", { precision: 4, scale: 1 }),
    expMaxYears: numeric("exp_max_years", { precision: 4, scale: 1 }),
    salaryMin: numeric("salary_min", { precision: 14, scale: 2 }),
    salaryMax: numeric("salary_max", { precision: 14, scale: 2 }),
    salaryCurrency: text("salary_currency").notNull().default("INR"),
    salaryVisible: boolean("salary_visible").notNull().default(false),
    skillsMust: jsonb("skills_must")
      .notNull()
      .default(sql`'[]'::jsonb`),
    skillsNice: jsonb("skills_nice")
      .notNull()
      .default(sql`'[]'::jsonb`),
    screeningQuestions: jsonb("screening_questions")
      .notNull()
      .default(sql`'[]'::jsonb`),
    description: text("description").notNull().default(""),
    /** false keeps an open job off the public careers site (confidential searches) */
    careersVisible: boolean("careers_visible").notNull().default(true),
    /** last day to apply (JobPosting validThrough); empty means 60 days after the job opened */
    validThrough: timestamp("valid_through", { withTimezone: true }),
    descriptionStatus: text("description_status").notNull().default("draft"), // draft | approved
    /** Phase 2 part A: hide identity during first review (screening/blind.ts) and score new applicants on arrival (off by default). */
    blindMode: boolean("blind_mode").notNull().default(false),
    autoScoreNew: boolean("auto_score_new").notNull().default(false),
    jdMeta: jsonb("jd_meta")
      .notNull()
      .default(sql`'{}'::jsonb`), // AI draft extras: seo title, social versions, inclusive check, criteria draft
    descriptionApprovedBy: userRef("description_approved_by"),
    descriptionApprovedAt: timestamp("description_approved_at", { withTimezone: true }),
    status: text("status").notNull().default("draft"), // draft | open | on_hold | closed | archived
    pipelineTemplate: text("pipeline_template").notNull().default("tech"),
    headcount: integer("headcount").notNull().default(1),
    recruiterId: userRef("recruiter_id"),
    hiringManagerId: userRef("hiring_manager_id"),
    targetDate: timestamp("target_date", { withTimezone: true, mode: "date" }),
    openedAt: timestamp("opened_at", { withTimezone: true }),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    closedReason: text("closed_reason"),
    clonedFromId: uuid("cloned_from_id"),
    isTemplate: boolean("is_template").notNull().default(false),
    templateName: text("template_name"),
    createdBy: userRef("created_by"),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("jobs_code_uq").on(t.workspaceId, t.code),
    index("jobs_status_idx").on(t.workspaceId, t.status),
  ],
);

/** recruiter | hiring_manager | panel | coordinator | agency (an agency user the job is shared with). */
export const jobTeam = pgTable(
  "job_team",
  {
    id: idColumn(),
    workspaceId: ws(),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: text("role").notNull(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("job_team_uq").on(t.jobId, t.userId, t.role),
    index("job_team_user_idx").on(t.userId),
  ],
);

export const jobStages = pgTable(
  "job_stages",
  {
    id: idColumn(),
    workspaceId: ws(),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    position: integer("position").notNull(),
    kind: text("kind").notNull().default("active"), // applied | active | offer | hired
    slaHours: integer("sla_hours"), // time allowed in this stage; null = no SLA
    requiresScorecard: boolean("requires_scorecard").notNull().default(false),
    ...timestamps(),
  },
  (t) => [index("job_stages_job_idx").on(t.jobId, t.position)],
);

/** The scorecard (what interviewers rate) for a stage. criteria = [{key,label,description,weight}] */
export const jobScorecards = pgTable(
  "job_scorecards",
  {
    id: idColumn(),
    workspaceId: ws(),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    stageId: uuid("stage_id").references(() => jobStages.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    criteria: jsonb("criteria")
      .notNull()
      .default(sql`'[]'::jsonb`),
    ...timestamps(),
  },
  (t) => [uniqueIndex("job_scorecards_stage_uq").on(t.stageId)],
);

/** Screening rubric versions for a job (used by AI scoring in Phase 2). */
export const jobCriteria = pgTable(
  "job_criteria",
  {
    id: idColumn(),
    workspaceId: ws(),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    criteria: jsonb("criteria")
      .notNull()
      .default(sql`'[]'::jsonb`), // [{key,label,weight,must,description}]
    knockouts: jsonb("knockouts")
      .notNull()
      .default(sql`'[]'::jsonb`),
    /** Phase 2 part A: red flags [{key,label,description}], evidence rules (plain text), plain-words source, AI origin, notes. */
    redFlags: jsonb("red_flags")
      .notNull()
      .default(sql`'[]'::jsonb`),
    evidenceRules: text("evidence_rules"),
    sourceText: text("source_text"),
    /** true while the rubric (or one derived from it) was drafted by AI and no person approved it yet; such a version is never active. */
    aiOrigin: boolean("ai_origin").notNull().default(false),
    aiMeta: jsonb("ai_meta"),
    changeNote: text("change_note"),
    /** result of the fairness check at approval time (report only unless fairness.enforce is on) */
    fairnessCheck: jsonb("fairness_check"),
    approvedBy: userRef("approved_by"),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    createdBy: userRef("created_by"),
    ...timestamps(),
  },
  (t) => [uniqueIndex("job_criteria_version_uq").on(t.jobId, t.version)],
);

/** Saved table views per person (pipeline table and candidates list). */
export const savedViews = pgTable(
  "saved_views",
  {
    id: idColumn(),
    workspaceId: ws(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    scope: text("scope").notNull(), // pipeline | candidates
    jobId: uuid("job_id").references(() => jobs.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    config: jsonb("config")
      .notNull()
      .default(sql`'{}'::jsonb`), // filters, sort, columns
    shared: boolean("shared").notNull().default(false),
    ...timestamps(),
  },
  (t) => [index("saved_views_user_idx").on(t.userId, t.scope)],
);
