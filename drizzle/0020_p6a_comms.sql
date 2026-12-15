CREATE TABLE "comms_bulk_sends" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"channel" text NOT NULL,
	"template_id" uuid NOT NULL,
	"audience" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"preview" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"preview_hash" text,
	"estimate" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"counts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"confirmed_by" uuid,
	"confirmed_at" timestamp with time zone,
	"test_sent_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "comms_consent_ledger" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"candidate_id" uuid,
	"channel" text NOT NULL,
	"address_idx" text,
	"kind" text NOT NULL,
	"keyword" text,
	"legal_basis" text NOT NULL,
	"source" text NOT NULL,
	"message_id" uuid,
	"recorded_by" uuid,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "comms_enrollments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"sequence_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"application_id" uuid,
	"stage_id" uuid,
	"step_index" integer DEFAULT 0 NOT NULL,
	"next_run_at" timestamp with time zone,
	"status" text DEFAULT 'active' NOT NULL,
	"stop_reason" text,
	"enrolled_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "comms_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"message_id" uuid,
	"provider" text NOT NULL,
	"provider_event_id" text NOT NULL,
	"provider_message_id" text,
	"status" text NOT NULL,
	"provider_code" text,
	"applied" boolean DEFAULT true NOT NULL,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "comms_messages" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"thread_id" uuid NOT NULL,
	"candidate_id" uuid,
	"application_id" uuid,
	"channel" text NOT NULL,
	"direction" text NOT NULL,
	"status" text NOT NULL,
	"purpose" text DEFAULT 'outreach' NOT NULL,
	"legal_basis" text,
	"subject_enc" text,
	"body_enc" text NOT NULL,
	"to_enc" text,
	"to_idx" text,
	"language" text,
	"vars_enc" text,
	"translation_enc" text,
	"translation_lang" text,
	"template_id" uuid,
	"sequence_enrollment_id" uuid,
	"bulk_send_id" uuid,
	"provider" text,
	"provider_message_id" text,
	"provider_code" text,
	"error" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"locked_until" timestamp with time zone,
	"idempotency_key" text,
	"ai_drafted" boolean DEFAULT false NOT NULL,
	"flagged" boolean DEFAULT false NOT NULL,
	"created_by" uuid,
	"approved_by" uuid,
	"approved_at" timestamp with time zone,
	"cancelled_reason" text,
	"sent_at" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	"read_at" timestamp with time zone,
	"failed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "comms_notes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"thread_id" uuid NOT NULL,
	"author_id" uuid,
	"body_enc" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "comms_sequences" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"steps" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"stop_on_reply" boolean DEFAULT true NOT NULL,
	"stop_on_stage_change" boolean DEFAULT true NOT NULL,
	"trigger" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"activated_by" uuid,
	"activated_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "comms_settings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"failover" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"quiet_hours" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"rate_caps" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"prices" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "comms_suppressions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"candidate_id" uuid,
	"channel" text NOT NULL,
	"address_idx" text,
	"reason" text DEFAULT 'opt_out' NOT NULL,
	"since" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "comms_templates" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"channel" text NOT NULL,
	"language" text DEFAULT 'en' NOT NULL,
	"category" text DEFAULT 'utility' NOT NULL,
	"subject" text,
	"body" text NOT NULL,
	"variables" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"provider" text,
	"provider_template_id" text,
	"rejection_reason" text,
	"version" integer DEFAULT 1 NOT NULL,
	"ai_drafted" boolean DEFAULT false NOT NULL,
	"approved_by" uuid,
	"approved_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "comms_threads" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"candidate_id" uuid,
	"application_id" uuid,
	"channel" text NOT NULL,
	"address_idx" text NOT NULL,
	"address_enc" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"assignee_id" uuid,
	"subject_enc" text,
	"unread" integer DEFAULT 0 NOT NULL,
	"last_message_at" timestamp with time zone,
	"last_inbound_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "comms_bulk_sends" ADD CONSTRAINT "comms_bulk_sends_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comms_bulk_sends" ADD CONSTRAINT "comms_bulk_sends_template_id_comms_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."comms_templates"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comms_bulk_sends" ADD CONSTRAINT "comms_bulk_sends_confirmed_by_users_id_fk" FOREIGN KEY ("confirmed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comms_bulk_sends" ADD CONSTRAINT "comms_bulk_sends_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comms_consent_ledger" ADD CONSTRAINT "comms_consent_ledger_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comms_consent_ledger" ADD CONSTRAINT "comms_consent_ledger_candidate_id_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidates"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comms_consent_ledger" ADD CONSTRAINT "comms_consent_ledger_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comms_enrollments" ADD CONSTRAINT "comms_enrollments_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comms_enrollments" ADD CONSTRAINT "comms_enrollments_sequence_id_comms_sequences_id_fk" FOREIGN KEY ("sequence_id") REFERENCES "public"."comms_sequences"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comms_enrollments" ADD CONSTRAINT "comms_enrollments_candidate_id_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comms_enrollments" ADD CONSTRAINT "comms_enrollments_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comms_enrollments" ADD CONSTRAINT "comms_enrollments_enrolled_by_users_id_fk" FOREIGN KEY ("enrolled_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comms_events" ADD CONSTRAINT "comms_events_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comms_events" ADD CONSTRAINT "comms_events_message_id_comms_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."comms_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comms_messages" ADD CONSTRAINT "comms_messages_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comms_messages" ADD CONSTRAINT "comms_messages_thread_id_comms_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."comms_threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comms_messages" ADD CONSTRAINT "comms_messages_candidate_id_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comms_messages" ADD CONSTRAINT "comms_messages_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comms_messages" ADD CONSTRAINT "comms_messages_template_id_comms_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."comms_templates"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comms_messages" ADD CONSTRAINT "comms_messages_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comms_messages" ADD CONSTRAINT "comms_messages_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comms_notes" ADD CONSTRAINT "comms_notes_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comms_notes" ADD CONSTRAINT "comms_notes_thread_id_comms_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."comms_threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comms_notes" ADD CONSTRAINT "comms_notes_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comms_sequences" ADD CONSTRAINT "comms_sequences_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comms_sequences" ADD CONSTRAINT "comms_sequences_activated_by_users_id_fk" FOREIGN KEY ("activated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comms_sequences" ADD CONSTRAINT "comms_sequences_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comms_settings" ADD CONSTRAINT "comms_settings_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comms_settings" ADD CONSTRAINT "comms_settings_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comms_suppressions" ADD CONSTRAINT "comms_suppressions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comms_suppressions" ADD CONSTRAINT "comms_suppressions_candidate_id_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comms_templates" ADD CONSTRAINT "comms_templates_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comms_templates" ADD CONSTRAINT "comms_templates_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comms_templates" ADD CONSTRAINT "comms_templates_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comms_threads" ADD CONSTRAINT "comms_threads_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comms_threads" ADD CONSTRAINT "comms_threads_candidate_id_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comms_threads" ADD CONSTRAINT "comms_threads_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comms_threads" ADD CONSTRAINT "comms_threads_assignee_id_users_id_fk" FOREIGN KEY ("assignee_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "comms_bulk_ws_idx" ON "comms_bulk_sends" USING btree ("workspace_id","status");--> statement-breakpoint
CREATE INDEX "comms_ledger_candidate_idx" ON "comms_consent_ledger" USING btree ("workspace_id","candidate_id","created_at");--> statement-breakpoint
CREATE INDEX "comms_ledger_addr_idx" ON "comms_consent_ledger" USING btree ("workspace_id","address_idx");--> statement-breakpoint
CREATE INDEX "comms_enrollments_due_idx" ON "comms_enrollments" USING btree ("status","next_run_at");--> statement-breakpoint
CREATE INDEX "comms_enrollments_candidate_idx" ON "comms_enrollments" USING btree ("candidate_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "comms_enrollments_active_uq" ON "comms_enrollments" USING btree ("sequence_id","candidate_id") WHERE "comms_enrollments"."status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "comms_events_dedupe_uq" ON "comms_events" USING btree ("workspace_id","provider","provider_event_id");--> statement-breakpoint
CREATE INDEX "comms_events_message_idx" ON "comms_events" USING btree ("message_id","at");--> statement-breakpoint
CREATE INDEX "comms_events_orphan_idx" ON "comms_events" USING btree ("provider","provider_message_id") WHERE "comms_events"."message_id" is null;--> statement-breakpoint
CREATE INDEX "comms_messages_thread_idx" ON "comms_messages" USING btree ("thread_id","created_at");--> statement-breakpoint
CREATE INDEX "comms_messages_queue_idx" ON "comms_messages" USING btree ("status","next_attempt_at");--> statement-breakpoint
CREATE INDEX "comms_messages_candidate_idx" ON "comms_messages" USING btree ("candidate_id","status");--> statement-breakpoint
CREATE INDEX "comms_messages_provider_msg_idx" ON "comms_messages" USING btree ("provider","provider_message_id");--> statement-breakpoint
CREATE INDEX "comms_messages_bulk_idx" ON "comms_messages" USING btree ("bulk_send_id");--> statement-breakpoint
CREATE INDEX "comms_messages_enrollment_idx" ON "comms_messages" USING btree ("sequence_enrollment_id");--> statement-breakpoint
CREATE INDEX "comms_messages_sent_idx" ON "comms_messages" USING btree ("provider","sent_at");--> statement-breakpoint
CREATE UNIQUE INDEX "comms_messages_idem_uq" ON "comms_messages" USING btree ("workspace_id","idempotency_key") WHERE "comms_messages"."idempotency_key" is not null;--> statement-breakpoint
CREATE INDEX "comms_notes_thread_idx" ON "comms_notes" USING btree ("thread_id","created_at");--> statement-breakpoint
CREATE INDEX "comms_sequences_ws_idx" ON "comms_sequences" USING btree ("workspace_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "comms_settings_ws_uq" ON "comms_settings" USING btree ("workspace_id");--> statement-breakpoint
CREATE UNIQUE INDEX "comms_supp_addr_uq" ON "comms_suppressions" USING btree ("workspace_id","channel","address_idx") WHERE "comms_suppressions"."address_idx" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "comms_supp_cand_uq" ON "comms_suppressions" USING btree ("workspace_id","channel","candidate_id") WHERE "comms_suppressions"."candidate_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "comms_templates_key_uq" ON "comms_templates" USING btree ("workspace_id","channel","key","language");--> statement-breakpoint
CREATE INDEX "comms_templates_status_idx" ON "comms_templates" USING btree ("workspace_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "comms_threads_addr_uq" ON "comms_threads" USING btree ("workspace_id","channel","address_idx");--> statement-breakpoint
CREATE INDEX "comms_threads_candidate_idx" ON "comms_threads" USING btree ("candidate_id");--> statement-breakpoint
CREATE INDEX "comms_threads_list_idx" ON "comms_threads" USING btree ("workspace_id","status","last_message_at");--> statement-breakpoint
CREATE INDEX "comms_threads_assignee_idx" ON "comms_threads" USING btree ("workspace_id","assignee_id");