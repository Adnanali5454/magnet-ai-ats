/**
 * Phase 6 part C: campus and bulk hiring (plan 7.16) and the AI pre-screen (plan 7.7, 9.2). Docs: docs/CAMPUS.md, docs/PRESCREEN.md.
 * A campus drive links the Phase 3 walk-in drive (interview_drives: slots, QR check-in, token queue) and a Phase 3B assessment; it does not copy them.
 * A TPO (placement officer) is not a Magnet user: a magic link (tpo_links, only the hash is stored) opens a portal that is scoped to one college.
 * Pre-screen answers are candidate text and voice: untrusted data, encrypted at rest, scored by the existing screening machinery.
 */
import { sql } from "drizzle-orm";
import {
  boolean,
  date,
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
import { assessments } from "./assessments";
import { interviewDrives, interviews } from "./interviews";

const ws = () =>
  uuid("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" });
const userRef = (name: string) => uuid(name).references(() => users.id, { onDelete: "set null" });
const tstz = (name: string) => timestamp(name, { withTimezone: true });
const obj = (name: string) =>
  jsonb(name)
    .notNull()
    .default(sql`'{}'::jsonb`);

/** tier: tier1 | tier2 | tier3 | unknown. mou_status: none | draft | signed | expired. name_key = lower(name) + city, so one college is one row. */
export const colleges = pgTable(
  "colleges",
  {
    id: idColumn(),
    workspaceId: ws(),
    name: text("name").notNull(),
    nameKey: text("name_key").notNull(),
    city: text("city"),
    state: text("state"),
    tier: text("tier").notNull().default("unknown"),
    website: text("website"),
    notes: text("notes"),
    mouStatus: text("mou_status").notNull().default("none"),
    mouUntil: date("mou_until", { mode: "string" }),
    createdBy: userRef("created_by"),
    ...timestamps(),
  },
  (t) => [uniqueIndex("colleges_key_uq").on(t.workspaceId, t.nameKey)],
);

/** Placement officers and coordinators of a college. Address and phone are encrypted; the blind index finds a person by e-mail. */
export const collegeContacts = pgTable(
  "college_contacts",
  {
    id: idColumn(),
    workspaceId: ws(),
    collegeId: uuid("college_id")
      .notNull()
      .references(() => colleges.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    role: text("role").notNull().default("tpo"), // tpo | coordinator
    emailEnc: text("email_enc").notNull(),
    emailIdx: text("email_idx").notNull(),
    phoneEnc: text("phone_enc"),
    active: boolean("active").notNull().default(true),
    ...timestamps(),
  },
  (t) => [uniqueIndex("college_contacts_email_uq").on(t.collegeId, t.emailIdx)],
);

/** The magic link of a placement officer. Only the SHA-256 of the token is stored; the link is shown once and expires. */
export const tpoLinks = pgTable(
  "tpo_links",
  {
    id: idColumn(),
    workspaceId: ws(),
    collegeId: uuid("college_id")
      .notNull()
      .references(() => colleges.id, { onDelete: "cascade" }),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => collegeContacts.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    expiresAt: tstz("expires_at").notNull(),
    revokedAt: tstz("revoked_at"),
    lastUsedAt: tstz("last_used_at"),
    createdBy: userRef("created_by"),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("tpo_links_hash_uq").on(t.tokenHash),
    index("tpo_links_college_idx").on(t.collegeId),
  ],
);

/**
 * One campus drive for one college and one job. status: draft | registration_open | testing | results | closed.
 * mode: online | on_campus. interview_drive_id is the Phase 3 walk-in drive (slots, QR check-in, token queue) used on the day.
 */
export const campusDrives = pgTable(
  "campus_drives",
  {
    id: idColumn(),
    workspaceId: ws(),
    collegeId: uuid("college_id")
      .notNull()
      .references(() => colleges.id, { onDelete: "restrict" }),
    jobId: uuid("job_id").references(() => jobs.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    mode: text("mode").notNull().default("on_campus"),
    status: text("status").notNull().default("draft"),
    venue: text("venue"),
    timezone: text("timezone").notNull().default("Asia/Kolkata"),
    startsAt: tstz("starts_at"),
    endsAt: tstz("ends_at"),
    registrationOpensAt: tstz("registration_opens_at"),
    registrationClosesAt: tstz("registration_closes_at"),
    assessmentId: uuid("assessment_id").references(() => assessments.id, { onDelete: "set null" }),
    interviewDriveId: uuid("interview_drive_id").references(() => interviewDrives.id, {
      onDelete: "set null",
    }),
    /** the TPO approves each student before any invite goes out */
    tpoApproval: boolean("tpo_approval").notNull().default(false),
    capacity: integer("capacity"),
    micrositePublished: boolean("microsite_published").notNull().default(false),
    microsite: obj("microsite"),
    createdBy: userRef("created_by"),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("campus_drives_slug_uq").on(t.slug),
    index("campus_drives_college_idx").on(t.workspaceId, t.collegeId),
  ],
);

/** kind: registration | test | gd | interview | results. status: pending | active | done. */
export const campusStages = pgTable(
  "campus_stages",
  {
    id: idColumn(),
    workspaceId: ws(),
    driveId: uuid("drive_id")
      .notNull()
      .references(() => campusDrives.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    kind: text("kind").notNull(),
    name: text("name").notNull(),
    status: text("status").notNull().default("pending"),
    startsAt: tstz("starts_at"),
    endsAt: tstz("ends_at"),
    ...timestamps(),
  },
  (t) => [uniqueIndex("campus_stages_pos_uq").on(t.driveId, t.position)],
);

/**
 * A student in a drive. status: registered | late | invited | tested | no_show | shortlisted | waitlisted | not_selected | offered | withdrawn.
 * source: form | tpo_upload | staff | walk_in. approved: the TPO (or staff) cleared this student when the drive asks for it.
 * result_status is what a person decided; the TPO and the student see it only after result_published_at.
 */
export const campusStudents = pgTable(
  "campus_students",
  {
    id: idColumn(),
    workspaceId: ws(),
    driveId: uuid("drive_id")
      .notNull()
      .references(() => campusDrives.id, { onDelete: "cascade" }),
    collegeId: uuid("college_id")
      .notNull()
      .references(() => colleges.id, { onDelete: "restrict" }),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    applicationId: uuid("application_id").references(() => applications.id, {
      onDelete: "set null",
    }),
    /** the name as the student or the TPO typed it on this drive's row; a TPO never reads the candidate record */
    displayName: text("display_name"),
    rollNo: text("roll_no"),
    branch: text("branch"),
    gradYear: integer("grad_year"),
    cgpa: numeric("cgpa", { precision: 4, scale: 2 }),
    status: text("status").notNull().default("registered"),
    source: text("source").notNull().default("form"),
    approved: boolean("approved").notNull().default(true),
    late: boolean("late").notNull().default(false),
    testPercent: numeric("test_percent", { precision: 5, scale: 2 }),
    interviewId: uuid("interview_id").references(() => interviews.id, { onDelete: "set null" }),
    checkedInAt: tstz("checked_in_at"),
    resultStatus: text("result_status"),
    resultPublishedAt: tstz("result_published_at"),
    note: text("note"),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("campus_students_drive_cand_uq").on(t.driveId, t.candidateId),
    index("campus_students_status_idx").on(t.driveId, t.status),
    index("campus_students_college_idx").on(t.collegeId),
  ],
);

/**
 * A bulk action that a person previews and then confirms (invites, results, offers, letters, messages, scheduling). The confirm must carry the
 * hash of the preview, so the people acted on are the people shown. kind: invites | results | offers | letters | messages | schedule.
 * status: previewed | done | cancelled.
 */
export const campusBatches = pgTable(
  "campus_batches",
  {
    id: idColumn(),
    workspaceId: ws(),
    driveId: uuid("drive_id")
      .notNull()
      .references(() => campusDrives.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    status: text("status").notNull().default("previewed"),
    previewHash: text("preview_hash").notNull(),
    params: obj("params"),
    counts: obj("counts"),
    createdBy: userRef("created_by"),
    confirmedBy: userRef("confirmed_by"),
    confirmedAt: tstz("confirmed_at"),
    ...timestamps(),
  },
  (t) => [index("campus_batches_drive_idx").on(t.driveId, t.kind)],
);

/**
 * A WhatsApp or voice pre-screen of one application. status: invited | in_progress | completed | stopped | declined | expired.
 * A person reviews every result (review_status pending | accepted | overridden); nothing here moves a stage or rejects anyone.
 * questions: [{ id, text, kind: text | yes_no | number }]. The consent (consent_at) comes before the first question.
 */
export const prescreenSessions = pgTable(
  "prescreen_sessions",
  {
    id: idColumn(),
    workspaceId: ws(),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    channel: text("channel").notNull().default("whatsapp"), // whatsapp | voice
    status: text("status").notNull().default("invited"),
    questions: jsonb("questions")
      .notNull()
      .default(sql`'[]'::jsonb`),
    currentIdx: integer("current_idx").notNull().default(0),
    consentAt: tstz("consent_at"),
    consentVersion: text("consent_version"),
    recordingNoticeAt: tstz("recording_notice_at"),
    tokenHash: text("token_hash"),
    expiresAt: tstz("expires_at"),
    startedAt: tstz("started_at"),
    completedAt: tstz("completed_at"),
    stoppedAt: tstz("stopped_at"),
    stopReason: text("stop_reason"),
    /** the application score (application_scores.id) made from the answers; the human review sits next to it */
    scoreId: uuid("score_id"),
    match: numeric("match", { precision: 5, scale: 2 }),
    summaryEnc: text("summary_enc"),
    flags: jsonb("flags")
      .notNull()
      .default(sql`'[]'::jsonb`),
    reviewStatus: text("review_status").notNull().default("pending"),
    reviewedBy: userRef("reviewed_by"),
    reviewedAt: tstz("reviewed_at"),
    reviewNote: text("review_note"),
    interviewId: uuid("interview_id").references(() => interviews.id, { onDelete: "set null" }),
    transcriptId: uuid("transcript_id"),
    voiceRoom: text("voice_room"),
    createdBy: userRef("created_by"),
    ...timestamps(),
  },
  (t) => [
    index("prescreen_app_idx").on(t.applicationId),
    index("prescreen_cand_status_idx").on(t.candidateId, t.status),
    uniqueIndex("prescreen_token_uq").on(t.tokenHash),
  ],
);

/** One answer. The text (typed, or the transcript of a voice note) is encrypted; mode says where it came from. */
export const prescreenAnswers = pgTable(
  "prescreen_answers",
  {
    id: idColumn(),
    workspaceId: ws(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => prescreenSessions.id, { onDelete: "cascade" }),
    idx: integer("idx").notNull(),
    question: text("question").notNull(),
    answerEnc: text("answer_enc").notNull(),
    mode: text("mode").notNull().default("text"), // text | voice_note | voice
    sttProvider: text("stt_provider"),
    durationSec: integer("duration_sec"),
    flagged: boolean("flagged").notNull().default(false),
    receivedAt: tstz("received_at")
      .notNull()
      .default(sql`now()`),
    ...timestamps(),
  },
  (t) => [uniqueIndex("prescreen_answers_uq").on(t.sessionId, t.idx)],
);
