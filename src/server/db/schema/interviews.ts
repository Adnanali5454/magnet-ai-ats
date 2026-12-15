/**
 * Phase 3 part A: interviews, scheduling, scorecards. Docs: docs/INTERVIEWS.md.
 * The recordings, transcripts, transcript_segments, ai_interview_insights and scorecard_drafts tables are defined here and filled by the
 * transcripts agent later (part B). Human scorecards and AI drafts live in different tables on purpose: the AI never writes a human score.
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
  vector,
} from "drizzle-orm/pg-core";
import { idColumn, timestamps } from "./common";
import { users, workspaces } from "./core";
import { applications, candidates, consents } from "./candidates";
import { jobStages, jobs } from "./ats";

const ws = () =>
  uuid("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" });
const userRef = (name: string) => uuid(name).references(() => users.id, { onDelete: "set null" });
const tstz = (name: string) => timestamp(name, { withTimezone: true });

/** A walk-in drive (campus or open day): bulk slots, a token queue and a QR check-in page. */
export const interviewDrives = pgTable(
  "interview_drives",
  {
    id: idColumn(),
    workspaceId: ws(),
    jobId: uuid("job_id").references(() => jobs.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    location: text("location"),
    timezone: text("timezone").notNull().default("Asia/Kolkata"),
    startsAt: tstz("starts_at").notNull(),
    endsAt: tstz("ends_at").notNull(),
    slotMinutes: integer("slot_minutes").notNull().default(15),
    capacityPerSlot: integer("capacity_per_slot").notNull().default(2),
    status: text("status").notNull().default("open"), // open | closed
    /** sha256 of the check-in token printed in the QR code; the token itself is shown once */
    checkinTokenHash: text("checkin_token_hash").notNull(),
    nextToken: integer("next_token").notNull().default(1),
    createdBy: userRef("created_by"),
    ...timestamps(),
  },
  (t) => [uniqueIndex("interview_drives_token_uq").on(t.checkinTokenHash)],
);

export const interviews = pgTable(
  "interviews",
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
    stageId: uuid("stage_id").references(() => jobStages.id, { onDelete: "set null" }),
    // phone_screen | video | onsite | assignment | case_study | group_discussion | walk_in
    type: text("type").notNull().default("video"),
    round: integer("round").notNull().default(1),
    title: text("title"),
    // requested (waiting for the candidate to pick) | scheduled | completed | cancelled | no_show
    status: text("status").notNull().default("requested"),
    startsAt: tstz("starts_at"),
    endsAt: tstz("ends_at"),
    durationMin: integer("duration_min").notNull().default(45),
    timezone: text("timezone").notNull().default("Asia/Kolkata"),
    location: text("location"),
    meetingUrl: text("meeting_url"),
    // manual | microsoft_teams | google_meet | lms
    provider: text("provider").notNull().default("manual"),
    externalEventId: text("external_event_id"),
    externalMeta: jsonb("external_meta"),
    /** same key twice returns the same interview (booking and reschedule are safe to retry) */
    idempotencyKey: text("idempotency_key"),
    /** recording is on only when the candidate ticked consent; null consent means no recording */
    recordingEnabled: boolean("recording_enabled").notNull().default(false),
    recordingConsentId: uuid("recording_consent_id").references(() => consents.id, {
      onDelete: "set null",
    }),
    /** the second yes or no, asked at the start in the room: null = not asked, true / false = the answer (false overrides the booking consent) */
    roomConsent: boolean("room_consent"),
    roomConsentAt: tstz("room_consent_at"),
    /** sha256 of the self-scheduling token; looked up by hash */
    scheduleTokenHash: text("schedule_token_hash"),
    /** the same token encrypted (aad = interview id) so staff can copy the link again and reminders can carry it */
    scheduleTokenEnc: text("schedule_token_enc"),
    scheduleTokenExpiresAt: tstz("schedule_token_expires_at"),
    /** propose = the candidate picks from computed availability; slots = from interview_slots only */
    scheduleMode: text("schedule_mode").notNull().default("availability"),
    rescheduleCount: integer("reschedule_count").notNull().default(0),
    maxReschedules: integer("max_reschedules").notNull().default(2),
    cancelReason: text("cancel_reason"),
    cancelledBy: text("cancelled_by"), // candidate | staff
    notes: text("notes"),
    /** reminders already sent: {"t24":"iso","t1":"iso"} */
    remindersSent: jsonb("reminders_sent")
      .notNull()
      .default(sql`'{}'::jsonb`),
    driveId: uuid("drive_id").references(() => interviewDrives.id, { onDelete: "set null" }),
    queueToken: integer("queue_token"),
    checkedInAt: tstz("checked_in_at"),
    /** assignment / case study: a task is sent and a submission is due */
    dueAt: tstz("due_at"),
    version: integer("version").notNull().default(1),
    createdBy: userRef("created_by"),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("interviews_idem_uq").on(t.workspaceId, t.idempotencyKey),
    uniqueIndex("interviews_token_uq").on(t.scheduleTokenHash),
    index("interviews_app_idx").on(t.applicationId, t.round),
    index("interviews_start_idx").on(t.workspaceId, t.startsAt),
    index("interviews_status_idx").on(t.workspaceId, t.status, t.startsAt),
    index("interviews_drive_idx").on(t.driveId, t.queueToken),
  ],
);

export const interviewParticipants = pgTable(
  "interview_participants",
  {
    id: idColumn(),
    workspaceId: ws(),
    interviewId: uuid("interview_id")
      .notNull()
      .references(() => interviews.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: text("role").notNull().default("panelist"), // lead | panelist | shadow | observer
    /** true when picked by round robin from a pool */
    fromPool: boolean("from_pool").notNull().default(false),
    response: text("response").notNull().default("pending"), // pending | accepted | declined
    /** shadows and observers do not have to submit a scorecard */
    scores: boolean("scores").notNull().default(true),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("interview_participants_uq").on(t.interviewId, t.userId),
    index("interview_participants_user_idx").on(t.userId),
  ],
);

/** Slots a person offered to the candidate (propose slots mode) or bulk slots of a drive. */
export const interviewSlots = pgTable(
  "interview_slots",
  {
    id: idColumn(),
    workspaceId: ws(),
    interviewId: uuid("interview_id").references(() => interviews.id, { onDelete: "cascade" }),
    driveId: uuid("drive_id").references(() => interviewDrives.id, { onDelete: "cascade" }),
    startsAt: tstz("starts_at").notNull(),
    endsAt: tstz("ends_at").notNull(),
    capacity: integer("capacity").notNull().default(1),
    booked: integer("booked").notNull().default(0),
    status: text("status").notNull().default("open"), // open | taken | withdrawn
    ...timestamps(),
  },
  (t) => [
    index("interview_slots_interview_idx").on(t.interviewId),
    index("interview_slots_drive_idx").on(t.driveId, t.startsAt),
  ],
);

/** Per interviewer: working hours, buffers, load limits and which calendar to read. One row per person and workspace. */
export const interviewerLoad = pgTable(
  "interviewer_load",
  {
    id: idColumn(),
    workspaceId: ws(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    timezone: text("timezone").notNull().default("Asia/Kolkata"),
    /** {"mon":[["10:00","13:00"],["14:00","18:00"]], ...}; a missing day means not available */
    workingHours: jsonb("working_hours").notNull(),
    bufferBeforeMin: integer("buffer_before_min").notNull().default(0),
    bufferAfterMin: integer("buffer_after_min").notNull().default(15),
    maxPerDay: integer("max_per_day").notNull().default(4),
    maxPerWeek: integer("max_per_week").notNull().default(15),
    calendarProvider: text("calendar_provider").notNull().default("none"), // none | microsoft | google
    calendarEmail: text("calendar_email"),
    lastAssignedAt: tstz("last_assigned_at"),
    ...timestamps(),
  },
  (t) => [uniqueIndex("interviewer_load_uq").on(t.workspaceId, t.userId)],
);

export const noShows = pgTable(
  "no_shows",
  {
    id: idColumn(),
    workspaceId: ws(),
    interviewId: uuid("interview_id")
      .notNull()
      .references(() => interviews.id, { onDelete: "cascade" }),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidates.id, { onDelete: "cascade" }),
    who: text("who").notNull().default("candidate"), // candidate | interviewer
    note: text("note"),
    followUpSentAt: tstz("follow_up_sent_at"),
    markedBy: userRef("marked_by"),
    ...timestamps(),
  },
  (t) => [uniqueIndex("no_shows_interview_uq").on(t.interviewId, t.who)],
);

/** Human scorecard. Draft until submitted, then locked; changes after that are audited amendments. */
export const scorecards = pgTable(
  "scorecards",
  {
    id: idColumn(),
    workspaceId: ws(),
    interviewId: uuid("interview_id")
      .notNull()
      .references(() => interviews.id, { onDelete: "cascade" }),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    stageId: uuid("stage_id").references(() => jobStages.id, { onDelete: "set null" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    status: text("status").notNull().default("draft"), // draft | submitted
    /** [{key,label,score 1..5,evidence}] */
    ratings: jsonb("ratings")
      .notNull()
      .default(sql`'[]'::jsonb`),
    recommendation: text("recommendation"), // strong_yes | yes | no | strong_no
    summary: text("summary"),
    submittedAt: tstz("submitted_at"),
    /** first time the interviewer opened the form after the interview ended (time-to-submit analytics) */
    openedAt: tstz("opened_at"),
    amendedCount: integer("amended_count").notNull().default(0),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("scorecards_uq").on(t.interviewId, t.userId),
    index("scorecards_app_idx").on(t.applicationId, t.stageId),
    index("scorecards_user_idx").on(t.userId, t.status),
  ],
);

export const scorecardAmendments = pgTable(
  "scorecard_amendments",
  {
    id: idColumn(),
    workspaceId: ws(),
    scorecardId: uuid("scorecard_id")
      .notNull()
      .references(() => scorecards.id, { onDelete: "cascade" }),
    amendedBy: userRef("amended_by"),
    reason: text("reason").notNull(),
    before: jsonb("before").notNull(),
    after: jsonb("after").notNull(),
    ...timestamps(),
  },
  (t) => [index("scorecard_amendments_idx").on(t.scorecardId, t.createdAt)],
);

/** The debrief: the human written decision note for an application at a stage. Never written by AI. */
export const debriefNotes = pgTable(
  "debrief_notes",
  {
    id: idColumn(),
    workspaceId: ws(),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    stageId: uuid("stage_id").references(() => jobStages.id, { onDelete: "set null" }),
    decision: text("decision").notNull(), // hire | no_hire | undecided
    note: text("note").notNull(),
    authorId: userRef("author_id"),
    ...timestamps(),
  },
  (t) => [index("debrief_notes_app_idx").on(t.applicationId, t.createdAt)],
);

/** AI drafted scorecard (part B fills it). Kept apart from `scorecards`; an interviewer may copy parts of it into their own form. */
export const scorecardDrafts = pgTable(
  "scorecard_drafts",
  {
    id: idColumn(),
    workspaceId: ws(),
    interviewId: uuid("interview_id")
      .notNull()
      .references(() => interviews.id, { onDelete: "cascade" }),
    transcriptId: uuid("transcript_id"),
    ratings: jsonb("ratings")
      .notNull()
      .default(sql`'[]'::jsonb`), // [{key,score,evidence:[{quote,start_ms}]}]
    summary: text("summary"),
    model: text("model"),
    modelVersion: text("model_version"),
    /** new | used (the interviewer copied it into their own form) | dismissed */
    status: text("status").notNull().default("new"),
    reviewedBy: userRef("reviewed_by"),
    reviewedAt: tstz("reviewed_at"),
    /** the rubric criteria the draft was made against, so old drafts stay readable */
    criteriaSnapshot: jsonb("criteria_snapshot"),
    mock: boolean("mock").notNull().default(false),
    ...timestamps(),
  },
  (t) => [
    index("scorecard_drafts_interview_idx").on(t.interviewId),
    uniqueIndex("scorecard_drafts_transcript_uq").on(t.interviewId, t.transcriptId),
  ],
);

export const recordings = pgTable(
  "recordings",
  {
    id: idColumn(),
    workspaceId: ws(),
    interviewId: uuid("interview_id")
      .notNull()
      .references(() => interviews.id, { onDelete: "cascade" }),
    /** recording is allowed only with a consent row; the insert must carry it */
    consentId: uuid("consent_id")
      .notNull()
      .references(() => consents.id, { onDelete: "restrict" }),
    provider: text("provider").notNull(), // google_meet | microsoft_teams | lms | upload
    externalId: text("external_id"),
    status: text("status").notNull().default("pending"), // pending | available | failed | deleted
    storageKey: text("storage_key"),
    durationSec: integer("duration_sec"),
    fetchedAt: tstz("fetched_at"),
    contentType: text("content_type"),
    bytes: integer("bytes"),
    retentionUntil: tstz("retention_until"),
    ...timestamps(),
  },
  (t) => [index("recordings_interview_idx").on(t.interviewId)],
);

export const transcripts = pgTable(
  "transcripts",
  {
    id: idColumn(),
    workspaceId: ws(),
    interviewId: uuid("interview_id")
      .notNull()
      .references(() => interviews.id, { onDelete: "cascade" }),
    recordingId: uuid("recording_id").references(() => recordings.id, { onDelete: "set null" }),
    source: text("source").notNull(), // meet | teams | lms | upload
    language: text("language"),
    status: text("status").notNull().default("pending"), // pending | ready | failed | deleted
    /** id at the provider (Meet transcript name, Teams transcript id, LMS session id); with the source it makes a fetch safe to repeat */
    externalId: text("external_id"),
    consentId: uuid("consent_id").references(() => consents.id, { onDelete: "set null" }),
    sttProvider: text("stt_provider"),
    durationSec: integer("duration_sec"),
    segmentCount: integer("segment_count").notNull().default(0),
    /** manipulation attempts found in the spoken text (injection_flags rows hold the exact text) */
    injectionFlagCount: integer("injection_flag_count").notNull().default(0),
    /** speaker label -> interviewer | candidate | other, set by name matching or by a person */
    speakerMap: jsonb("speaker_map")
      .notNull()
      .default(sql`'{}'::jsonb`),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: tstz("next_attempt_at"),
    error: text("error"),
    fetchedAt: tstz("fetched_at"),
    retentionUntil: tstz("retention_until"),
    ...timestamps(),
  },
  (t) => [
    index("transcripts_interview_idx").on(t.interviewId),
    uniqueIndex("transcripts_source_ext_uq").on(t.interviewId, t.source, t.externalId),
    index("transcripts_due_idx").on(t.status, t.nextAttemptAt),
  ],
);

export const transcriptSegments = pgTable(
  "transcript_segments",
  {
    id: idColumn(),
    workspaceId: ws(),
    transcriptId: uuid("transcript_id")
      .notNull()
      .references(() => transcripts.id, { onDelete: "cascade" }),
    idx: integer("idx").notNull(),
    speaker: text("speaker"),
    /** interviewer | candidate | other */
    speakerRole: text("speaker_role"),
    startMs: integer("start_ms").notNull(),
    endMs: integer("end_ms").notNull(),
    /** encrypted like other personal text when the transcript agent writes it */
    text: text("text").notNull(),
  },
  (t) => [uniqueIndex("transcript_segments_uq").on(t.transcriptId, t.idx)],
);

export const aiInterviewInsights = pgTable(
  "ai_interview_insights",
  {
    id: idColumn(),
    workspaceId: ws(),
    interviewId: uuid("interview_id")
      .notNull()
      .references(() => interviews.id, { onDelete: "cascade" }),
    // summary | key_moments | talk_time | questions | coverage | candidate_questions | red_flags | follow_ups | evidence
    kind: text("kind").notNull(),
    content: jsonb("content").notNull(),
    model: text("model"),
    modelVersion: text("model_version"),
    transcriptId: uuid("transcript_id"),
    mock: boolean("mock").notNull().default(false),
    ...timestamps(),
  },
  (t) => [
    index("ai_interview_insights_idx").on(t.interviewId, t.kind),
    uniqueIndex("ai_interview_insights_kind_uq").on(t.interviewId, t.kind),
  ],
);

/**
 * Search index of a transcript: windows of a few segments. `terms` is a de-duplicated word list (the candidate's own name removed), not the
 * sentences, so the plain text index does not hold the conversation; the embedding is made from the same name-free text.
 */
export const transcriptChunks = pgTable(
  "transcript_chunks",
  {
    id: idColumn(),
    workspaceId: ws(),
    transcriptId: uuid("transcript_id")
      .notNull()
      .references(() => transcripts.id, { onDelete: "cascade" }),
    interviewId: uuid("interview_id")
      .notNull()
      .references(() => interviews.id, { onDelete: "cascade" }),
    idx: integer("idx").notNull(),
    startMs: integer("start_ms").notNull(),
    endMs: integer("end_ms").notNull(),
    segmentFrom: integer("segment_from").notNull(),
    segmentTo: integer("segment_to").notNull(),
    terms: text("terms").notNull(),
    embedding: vector("embedding", { dimensions: 1536 }),
    embeddingModel: text("embedding_model"),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("transcript_chunks_uq").on(t.transcriptId, t.idx),
    index("transcript_chunks_interview_idx").on(t.interviewId),
    index("transcript_chunks_hnsw").using("hnsw", t.embedding.op("vector_cosine_ops")),
    index("transcript_chunks_fts").using("gin", sql`to_tsvector('simple', ${t.terms})`),
  ],
);
