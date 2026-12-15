/**
 * Phase 3 part B: assessments and tests (plan 7.15). Question bank with versions, test definitions, invites (hashed tokens), attempts with
 * server side timers, one row per answer (autosave), code runs, integrity events and snapshots, results linked to applications.
 * Candidate text is untrusted data everywhere. Answer keys and hidden test cases live only in question_bank / question_versions.answer_key
 * and are never sent to a candidate.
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
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { idColumn, timestamps } from "./common";
import { users, workspaces } from "./core";
import { applications, candidates } from "./candidates";
import { jobs } from "./ats";

const bytea = customType<{ data: Buffer }>({ dataType: () => "bytea" });
const ws = () =>
  uuid("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" });
const userRef = (name: string) => uuid(name).references(() => users.id, { onDelete: "set null" });
const obj = (name: string) =>
  jsonb(name)
    .notNull()
    .default(sql`'{}'::jsonb`);
const arr = (name: string) =>
  jsonb(name)
    .notNull()
    .default(sql`'[]'::jsonb`);

export const questionBank = pgTable(
  "question_bank",
  {
    id: idColumn(),
    workspaceId: ws(),
    type: text("type").notNull(),
    title: text("title").notNull(),
    tags: arr("tags"),
    difficulty: text("difficulty").notNull().default("medium"), // easy | medium | hard
    /** what a candidate sees (never the key) */
    content: obj("content"),
    /** correct options, accepted answers, rubric, hidden test cases: never sent to candidates */
    answerKey: obj("answer_key"),
    version: integer("version").notNull().default(1),
    /** draft (AI drafts wait here for a person) | active | archived */
    status: text("status").notNull().default("active"),
    aiDrafted: boolean("ai_drafted").notNull().default(false),
    approvedBy: userRef("approved_by"),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    jobId: uuid("job_id").references(() => jobs.id, { onDelete: "set null" }),
    createdBy: userRef("created_by"),
    ...timestamps(),
  },
  (t) => [index("question_bank_ws_idx").on(t.workspaceId, t.status, t.type)],
);

export const questionVersions = pgTable(
  "question_versions",
  {
    id: idColumn(),
    questionId: uuid("question_id")
      .notNull()
      .references(() => questionBank.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    title: text("title").notNull(),
    type: text("type").notNull(),
    content: obj("content"),
    answerKey: obj("answer_key"),
    createdBy: userRef("created_by"),
    ...timestamps(),
  },
  (t) => [uniqueIndex("question_versions_uq").on(t.questionId, t.version)],
);

export const assessments = pgTable(
  "assessments",
  {
    id: idColumn(),
    workspaceId: ws(),
    jobId: uuid("job_id").references(() => jobs.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    description: text("description"),
    mode: text("mode").notNull().default("timed"), // timed | take_home
    status: text("status").notNull().default("draft"), // draft | published | archived
    /** [{id, title, time_limit_min, items:[{kind:'fixed', question_id, points}|{kind:'draw', count, tags, difficulty, types, points}]}] */
    sections: arr("sections"),
    timeLimitMin: integer("time_limit_min"), // whole test, minutes (timed mode)
    /** fraction of a question's points taken off for a wrong objective answer (0 = off, 0.25 = a quarter) */
    negativeMarking: numeric("negative_marking", { precision: 4, scale: 2 }).notNull().default("0"),
    passPercent: numeric("pass_percent", { precision: 5, scale: 2 }),
    /** default extra time for accessibility mode, percent */
    extraTimePct: integer("extra_time_pct").notNull().default(50),
    shuffleQuestions: boolean("shuffle_questions").notNull().default(true),
    shuffleOptions: boolean("shuffle_options").notNull().default(true),
    /** light proctoring: off by default per test */
    integrityEnabled: boolean("integrity_enabled").notNull().default(false),
    webcamEnabled: boolean("webcam_enabled").notNull().default(false),
    /** weight of the result in the Match score; 0 = not used */
    matchWeight: integer("match_weight").notNull().default(0),
    /** owner switch per test: {enabled, min_percent, to_stage_id, enabled_by, enabled_at}. Off by default. */
    autoAdvance: obj("auto_advance"),
    /** stage rule: {stage_id, invite_on_enter, require_before_leaving, channel, expires_in_days}. Empty = no rule. */
    stageRule: obj("stage_rule"),
    takeHomeDays: integer("take_home_days").notNull().default(5),
    /** per test cap on starts per network address per hour (null = server default) */
    startsPerIpPerHour: integer("starts_per_ip_per_hour"),
    version: integer("version").notNull().default(1),
    createdBy: userRef("created_by"),
    ...timestamps(),
  },
  (t) => [index("assessments_job_idx").on(t.workspaceId, t.jobId)],
);

export const assessmentInvites = pgTable(
  "assessment_invites",
  {
    id: idColumn(),
    workspaceId: ws(),
    assessmentId: uuid("assessment_id")
      .notNull()
      .references(() => assessments.id, { onDelete: "cascade" }),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    /** sha256 of the token; the token itself is only ever in the link */
    tokenHash: text("token_hash").notNull(),
    /** the token encrypted, so a reminder can repeat the same link (decrypted only to send or copy the link) */
    tokenEnc: text("token_enc"),
    channel: text("channel").notNull().default("link"), // link | email | whatsapp
    status: text("status").notNull().default("sent"), // sent | started | completed | expired | revoked
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    /** accessibility mode: extra time in percent for this candidate */
    extraTimePct: integer("extra_time_pct").notNull().default(0),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    reminderCount: integer("reminder_count").notNull().default(0),
    lastReminderAt: timestamp("last_reminder_at", { withTimezone: true }),
    invitedBy: userRef("invited_by"),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("assessment_invites_token_uq").on(t.tokenHash),
    index("assessment_invites_assessment_idx").on(t.assessmentId, t.status),
    index("assessment_invites_app_idx").on(t.applicationId),
    /** one live invite per person and test, whatever the concurrency */
    uniqueIndex("assessment_invites_live_uq")
      .on(t.assessmentId, t.applicationId)
      .where(sql`${t.status} in ('sent','started','completed')`),
  ],
);

export const assessmentAttempts = pgTable(
  "assessment_attempts",
  {
    id: idColumn(),
    workspaceId: ws(),
    inviteId: uuid("invite_id")
      .notNull()
      .references(() => assessmentInvites.id, { onDelete: "cascade" }),
    assessmentId: uuid("assessment_id")
      .notNull()
      .references(() => assessments.id, { onDelete: "cascade" }),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    status: text("status").notNull().default("in_progress"), // in_progress | submitted | expired
    /** snapshot of what this candidate got: [{sectionId, title, timeLimitMin, items:[{questionId, version, points, optionOrder}]}] */
    plan: arr("plan"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    /** hard end of the whole test (server clock) */
    deadlineAt: timestamp("deadline_at", { withTimezone: true }).notNull(),
    currentSection: integer("current_section").notNull().default(0),
    sectionStartedAt: timestamp("section_started_at", { withTimezone: true }),
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
    submitReason: text("submit_reason"), // candidate | time_up | section_time | recruiter
    consent: obj("consent"),
    deviceHash: text("device_hash"),
    ipHash: text("ip_hash"),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("assessment_attempts_invite_uq").on(t.inviteId),
    index("assessment_attempts_assessment_idx").on(t.assessmentId, t.status),
    index("assessment_attempts_app_idx").on(t.applicationId),
  ],
);

export const attemptAnswers = pgTable(
  "attempt_answers",
  {
    id: idColumn(),
    attemptId: uuid("attempt_id")
      .notNull()
      .references(() => assessmentAttempts.id, { onDelete: "cascade" }),
    questionId: uuid("question_id")
      .notNull()
      .references(() => questionBank.id, { onDelete: "cascade" }),
    questionVersion: integer("question_version").notNull(),
    answer: obj("answer"),
    clientSeq: integer("client_seq").notNull().default(0),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }),
    timeSpentMs: integer("time_spent_ms").notNull().default(0),
    answeredAt: timestamp("answered_at", { withTimezone: true }),
    maxPoints: numeric("max_points", { precision: 8, scale: 2 }).notNull().default("1"),
    /** score from the machine: objective key, tests, or AI suggestion (graded_by says which) */
    autoScore: numeric("auto_score", { precision: 8, scale: 2 }),
    gradedBy: text("graded_by"), // auto | code | ai
    aiGrade: obj("ai_grade"), // {criteria:[{label,score,max,evidence:[{quote}]}], summary, confidence, model_version, prompt_version}
    humanScore: numeric("human_score", { precision: 8, scale: 2 }),
    humanNote: text("human_note"),
    humanBy: userRef("human_by"),
    humanAt: timestamp("human_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [uniqueIndex("attempt_answers_uq").on(t.attemptId, t.questionId)],
);

export const codeRuns = pgTable(
  "code_runs",
  {
    id: idColumn(),
    attemptId: uuid("attempt_id")
      .notNull()
      .references(() => assessmentAttempts.id, { onDelete: "cascade" }),
    questionId: uuid("question_id")
      .notNull()
      .references(() => questionBank.id, { onDelete: "cascade" }),
    language: text("language").notNull(),
    sourceHash: text("source_hash").notNull(),
    mode: text("mode").notNull(), // sample | full
    passed: integer("passed").notNull().default(0),
    total: integer("total").notNull().default(0),
    /** what the candidate may see: sample results only; hidden cases are counted, never described */
    visible: arr("visible"),
    status: text("status").notNull().default("ok"), // ok | compile_error | timeout | runtime_error | runner_down
    durationMs: integer("duration_ms").notNull().default(0),
    ...timestamps(),
  },
  (t) => [index("code_runs_attempt_idx").on(t.attemptId, t.questionId, t.createdAt)],
);

export const integrityEvents = pgTable(
  "integrity_events",
  {
    id: idColumn(),
    attemptId: uuid("attempt_id")
      .notNull()
      .references(() => assessmentAttempts.id, { onDelete: "cascade" }),
    type: text("type").notNull(), // blur | focus | hidden | visible | paste | copy | fullscreen_exit | offline | online
    questionId: uuid("question_id"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    data: obj("data"),
    ...timestamps(),
  },
  (t) => [index("integrity_events_attempt_idx").on(t.attemptId, t.type)],
);

/** Webcam snapshots, only with consent. Encrypted. Deleted after 30 days (queue job), sooner when the test is deleted. */
export const integritySnapshots = pgTable(
  "integrity_snapshots",
  {
    id: idColumn(),
    attemptId: uuid("attempt_id")
      .notNull()
      .references(() => assessmentAttempts.id, { onDelete: "cascade" }),
    takenAt: timestamp("taken_at", { withTimezone: true }).notNull(),
    facePresent: boolean("face_present"), // null = the browser could not check
    faces: integer("faces"),
    imageEnc: text("image_enc"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    ...timestamps(),
  },
  (t) => [
    index("integrity_snapshots_attempt_idx").on(t.attemptId),
    index("integrity_snapshots_exp_idx").on(t.expiresAt),
  ],
);

/** Uploaded answers: files, design exports, video and audio. */
export const attemptFiles = pgTable(
  "attempt_files",
  {
    id: idColumn(),
    attemptId: uuid("attempt_id")
      .notNull()
      .references(() => assessmentAttempts.id, { onDelete: "cascade" }),
    questionId: uuid("question_id").notNull(),
    filename: text("filename").notNull(),
    contentType: text("content_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    sha256: text("sha256").notNull(),
    content: bytea("content").notNull(),
    ...timestamps(),
  },
  (t) => [index("attempt_files_attempt_idx").on(t.attemptId, t.questionId)],
);

export const assessmentResults = pgTable(
  "assessment_results",
  {
    id: idColumn(),
    workspaceId: ws(),
    attemptId: uuid("attempt_id")
      .notNull()
      .references(() => assessmentAttempts.id, { onDelete: "cascade" }),
    assessmentId: uuid("assessment_id")
      .notNull()
      .references(() => assessments.id, { onDelete: "cascade" }),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    score: numeric("score", { precision: 9, scale: 2 }).notNull().default("0"),
    maxScore: numeric("max_score", { precision: 9, scale: 2 }).notNull().default("0"),
    percent: numeric("percent", { precision: 5, scale: 2 }).notNull().default("0"),
    /** met the pass mark. A signal for the recruiter; nobody is rejected because of it. */
    passed: boolean("passed"),
    sectionScores: arr("section_scores"),
    /** AI scored answers a person has not confirmed yet */
    needsReview: integer("needs_review").notNull().default(0),
    flags: arr("flags"), // [{key, severity, label, detail}] signals only
    flagSeverity: text("flag_severity").notNull().default("none"), // none | info | warn
    isCurrent: boolean("is_current").notNull().default(true),
    gradedAt: timestamp("graded_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("assessment_results_attempt_uq").on(t.attemptId),
    index("assessment_results_app_idx").on(t.applicationId),
    index("assessment_results_assessment_idx").on(t.assessmentId, t.percent),
  ],
);
