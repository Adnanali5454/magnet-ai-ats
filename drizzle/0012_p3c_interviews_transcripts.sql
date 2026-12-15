CREATE TABLE "transcript_chunks" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"transcript_id" uuid NOT NULL,
	"interview_id" uuid NOT NULL,
	"idx" integer NOT NULL,
	"start_ms" integer NOT NULL,
	"end_ms" integer NOT NULL,
	"segment_from" integer NOT NULL,
	"segment_to" integer NOT NULL,
	"terms" text NOT NULL,
	"embedding" vector(1536),
	"embedding_model" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ai_interview_insights" ADD COLUMN "transcript_id" uuid;--> statement-breakpoint
ALTER TABLE "ai_interview_insights" ADD COLUMN "mock" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "interviews" ADD COLUMN "room_consent" boolean;--> statement-breakpoint
ALTER TABLE "interviews" ADD COLUMN "room_consent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "recordings" ADD COLUMN "content_type" text;--> statement-breakpoint
ALTER TABLE "recordings" ADD COLUMN "bytes" integer;--> statement-breakpoint
ALTER TABLE "recordings" ADD COLUMN "retention_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "scorecard_drafts" ADD COLUMN "status" text DEFAULT 'new' NOT NULL;--> statement-breakpoint
ALTER TABLE "scorecard_drafts" ADD COLUMN "reviewed_by" uuid;--> statement-breakpoint
ALTER TABLE "scorecard_drafts" ADD COLUMN "reviewed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "scorecard_drafts" ADD COLUMN "criteria_snapshot" jsonb;--> statement-breakpoint
ALTER TABLE "scorecard_drafts" ADD COLUMN "mock" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "transcript_segments" ADD COLUMN "speaker_role" text;--> statement-breakpoint
ALTER TABLE "transcripts" ADD COLUMN "external_id" text;--> statement-breakpoint
ALTER TABLE "transcripts" ADD COLUMN "consent_id" uuid;--> statement-breakpoint
ALTER TABLE "transcripts" ADD COLUMN "stt_provider" text;--> statement-breakpoint
ALTER TABLE "transcripts" ADD COLUMN "duration_sec" integer;--> statement-breakpoint
ALTER TABLE "transcripts" ADD COLUMN "segment_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "transcripts" ADD COLUMN "injection_flag_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "transcripts" ADD COLUMN "speaker_map" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "transcripts" ADD COLUMN "attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "transcripts" ADD COLUMN "next_attempt_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "transcripts" ADD COLUMN "error" text;--> statement-breakpoint
ALTER TABLE "transcripts" ADD COLUMN "fetched_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "transcripts" ADD COLUMN "retention_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "transcript_chunks" ADD CONSTRAINT "transcript_chunks_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transcript_chunks" ADD CONSTRAINT "transcript_chunks_transcript_id_transcripts_id_fk" FOREIGN KEY ("transcript_id") REFERENCES "public"."transcripts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transcript_chunks" ADD CONSTRAINT "transcript_chunks_interview_id_interviews_id_fk" FOREIGN KEY ("interview_id") REFERENCES "public"."interviews"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "transcript_chunks_uq" ON "transcript_chunks" USING btree ("transcript_id","idx");--> statement-breakpoint
CREATE INDEX "transcript_chunks_interview_idx" ON "transcript_chunks" USING btree ("interview_id");--> statement-breakpoint
CREATE INDEX "transcript_chunks_hnsw" ON "transcript_chunks" USING hnsw ("embedding" vector_cosine_ops);--> statement-breakpoint
CREATE INDEX "transcript_chunks_fts" ON "transcript_chunks" USING gin (to_tsvector('simple', "terms"));--> statement-breakpoint
ALTER TABLE "scorecard_drafts" ADD CONSTRAINT "scorecard_drafts_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transcripts" ADD CONSTRAINT "transcripts_consent_id_consents_id_fk" FOREIGN KEY ("consent_id") REFERENCES "public"."consents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_interview_insights_kind_uq" ON "ai_interview_insights" USING btree ("interview_id","kind");--> statement-breakpoint
CREATE UNIQUE INDEX "scorecard_drafts_transcript_uq" ON "scorecard_drafts" USING btree ("interview_id","transcript_id");--> statement-breakpoint
CREATE UNIQUE INDEX "transcripts_source_ext_uq" ON "transcripts" USING btree ("interview_id","source","external_id");--> statement-breakpoint
CREATE INDEX "transcripts_due_idx" ON "transcripts" USING btree ("status","next_attempt_at");