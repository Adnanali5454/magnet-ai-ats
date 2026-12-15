CREATE TABLE "campus_batches" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"drive_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'previewed' NOT NULL,
	"preview_hash" text NOT NULL,
	"params" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"counts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_by" uuid,
	"confirmed_by" uuid,
	"confirmed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "campus_drives" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"college_id" uuid NOT NULL,
	"job_id" uuid,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"mode" text DEFAULT 'on_campus' NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"venue" text,
	"timezone" text DEFAULT 'Asia/Kolkata' NOT NULL,
	"starts_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"registration_opens_at" timestamp with time zone,
	"registration_closes_at" timestamp with time zone,
	"assessment_id" uuid,
	"interview_drive_id" uuid,
	"tpo_approval" boolean DEFAULT false NOT NULL,
	"capacity" integer,
	"microsite_published" boolean DEFAULT false NOT NULL,
	"microsite" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "campus_stages" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"drive_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"starts_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "campus_students" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"drive_id" uuid NOT NULL,
	"college_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"application_id" uuid,
	"roll_no" text,
	"branch" text,
	"grad_year" integer,
	"cgpa" numeric(4, 2),
	"status" text DEFAULT 'registered' NOT NULL,
	"source" text DEFAULT 'form' NOT NULL,
	"approved" boolean DEFAULT true NOT NULL,
	"late" boolean DEFAULT false NOT NULL,
	"test_percent" numeric(5, 2),
	"interview_id" uuid,
	"checked_in_at" timestamp with time zone,
	"result_status" text,
	"result_published_at" timestamp with time zone,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "college_contacts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"college_id" uuid NOT NULL,
	"name" text NOT NULL,
	"role" text DEFAULT 'tpo' NOT NULL,
	"email_enc" text NOT NULL,
	"email_idx" text NOT NULL,
	"phone_enc" text,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "colleges" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"name_key" text NOT NULL,
	"city" text,
	"state" text,
	"tier" text DEFAULT 'unknown' NOT NULL,
	"website" text,
	"notes" text,
	"mou_status" text DEFAULT 'none' NOT NULL,
	"mou_until" date,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "prescreen_answers" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"idx" integer NOT NULL,
	"question" text NOT NULL,
	"answer_enc" text NOT NULL,
	"mode" text DEFAULT 'text' NOT NULL,
	"stt_provider" text,
	"duration_sec" integer,
	"flagged" boolean DEFAULT false NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "prescreen_sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"channel" text DEFAULT 'whatsapp' NOT NULL,
	"status" text DEFAULT 'invited' NOT NULL,
	"questions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"current_idx" integer DEFAULT 0 NOT NULL,
	"consent_at" timestamp with time zone,
	"consent_version" text,
	"recording_notice_at" timestamp with time zone,
	"token_hash" text,
	"expires_at" timestamp with time zone,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"stopped_at" timestamp with time zone,
	"stop_reason" text,
	"score_id" uuid,
	"match" numeric(5, 2),
	"summary_enc" text,
	"flags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"review_status" text DEFAULT 'pending' NOT NULL,
	"reviewed_by" uuid,
	"reviewed_at" timestamp with time zone,
	"review_note" text,
	"interview_id" uuid,
	"transcript_id" uuid,
	"voice_room" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tpo_links" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"college_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "campus_batches" ADD CONSTRAINT "campus_batches_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campus_batches" ADD CONSTRAINT "campus_batches_drive_id_campus_drives_id_fk" FOREIGN KEY ("drive_id") REFERENCES "public"."campus_drives"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campus_batches" ADD CONSTRAINT "campus_batches_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campus_batches" ADD CONSTRAINT "campus_batches_confirmed_by_users_id_fk" FOREIGN KEY ("confirmed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campus_drives" ADD CONSTRAINT "campus_drives_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campus_drives" ADD CONSTRAINT "campus_drives_college_id_colleges_id_fk" FOREIGN KEY ("college_id") REFERENCES "public"."colleges"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campus_drives" ADD CONSTRAINT "campus_drives_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campus_drives" ADD CONSTRAINT "campus_drives_assessment_id_assessments_id_fk" FOREIGN KEY ("assessment_id") REFERENCES "public"."assessments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campus_drives" ADD CONSTRAINT "campus_drives_interview_drive_id_interview_drives_id_fk" FOREIGN KEY ("interview_drive_id") REFERENCES "public"."interview_drives"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campus_drives" ADD CONSTRAINT "campus_drives_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campus_stages" ADD CONSTRAINT "campus_stages_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campus_stages" ADD CONSTRAINT "campus_stages_drive_id_campus_drives_id_fk" FOREIGN KEY ("drive_id") REFERENCES "public"."campus_drives"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campus_students" ADD CONSTRAINT "campus_students_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campus_students" ADD CONSTRAINT "campus_students_drive_id_campus_drives_id_fk" FOREIGN KEY ("drive_id") REFERENCES "public"."campus_drives"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campus_students" ADD CONSTRAINT "campus_students_college_id_colleges_id_fk" FOREIGN KEY ("college_id") REFERENCES "public"."colleges"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campus_students" ADD CONSTRAINT "campus_students_candidate_id_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campus_students" ADD CONSTRAINT "campus_students_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campus_students" ADD CONSTRAINT "campus_students_interview_id_interviews_id_fk" FOREIGN KEY ("interview_id") REFERENCES "public"."interviews"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "college_contacts" ADD CONSTRAINT "college_contacts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "college_contacts" ADD CONSTRAINT "college_contacts_college_id_colleges_id_fk" FOREIGN KEY ("college_id") REFERENCES "public"."colleges"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "colleges" ADD CONSTRAINT "colleges_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "colleges" ADD CONSTRAINT "colleges_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prescreen_answers" ADD CONSTRAINT "prescreen_answers_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prescreen_answers" ADD CONSTRAINT "prescreen_answers_session_id_prescreen_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."prescreen_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prescreen_sessions" ADD CONSTRAINT "prescreen_sessions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prescreen_sessions" ADD CONSTRAINT "prescreen_sessions_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prescreen_sessions" ADD CONSTRAINT "prescreen_sessions_candidate_id_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prescreen_sessions" ADD CONSTRAINT "prescreen_sessions_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prescreen_sessions" ADD CONSTRAINT "prescreen_sessions_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prescreen_sessions" ADD CONSTRAINT "prescreen_sessions_interview_id_interviews_id_fk" FOREIGN KEY ("interview_id") REFERENCES "public"."interviews"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prescreen_sessions" ADD CONSTRAINT "prescreen_sessions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tpo_links" ADD CONSTRAINT "tpo_links_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tpo_links" ADD CONSTRAINT "tpo_links_college_id_colleges_id_fk" FOREIGN KEY ("college_id") REFERENCES "public"."colleges"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tpo_links" ADD CONSTRAINT "tpo_links_contact_id_college_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."college_contacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tpo_links" ADD CONSTRAINT "tpo_links_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "campus_batches_drive_idx" ON "campus_batches" USING btree ("drive_id","kind");--> statement-breakpoint
CREATE UNIQUE INDEX "campus_drives_slug_uq" ON "campus_drives" USING btree ("slug");--> statement-breakpoint
CREATE INDEX "campus_drives_college_idx" ON "campus_drives" USING btree ("workspace_id","college_id");--> statement-breakpoint
CREATE UNIQUE INDEX "campus_stages_pos_uq" ON "campus_stages" USING btree ("drive_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "campus_students_drive_cand_uq" ON "campus_students" USING btree ("drive_id","candidate_id");--> statement-breakpoint
CREATE INDEX "campus_students_status_idx" ON "campus_students" USING btree ("drive_id","status");--> statement-breakpoint
CREATE INDEX "campus_students_college_idx" ON "campus_students" USING btree ("college_id");--> statement-breakpoint
CREATE UNIQUE INDEX "college_contacts_email_uq" ON "college_contacts" USING btree ("college_id","email_idx");--> statement-breakpoint
CREATE UNIQUE INDEX "colleges_key_uq" ON "colleges" USING btree ("workspace_id","name_key");--> statement-breakpoint
CREATE UNIQUE INDEX "prescreen_answers_uq" ON "prescreen_answers" USING btree ("session_id","idx");--> statement-breakpoint
CREATE INDEX "prescreen_app_idx" ON "prescreen_sessions" USING btree ("application_id");--> statement-breakpoint
CREATE INDEX "prescreen_cand_status_idx" ON "prescreen_sessions" USING btree ("candidate_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "prescreen_token_uq" ON "prescreen_sessions" USING btree ("token_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "tpo_links_hash_uq" ON "tpo_links" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "tpo_links_college_idx" ON "tpo_links" USING btree ("college_id");