-- Clean up before the unique indexes: keep the newest current score per application and the newest running run per job.
UPDATE "application_scores" s SET "is_current" = false WHERE s."is_current" AND EXISTS (SELECT 1 FROM "application_scores" n WHERE n."application_id" = s."application_id" AND n."kind" = s."kind" AND n."is_current" AND (n."created_at", n."id") > (s."created_at", s."id"));--> statement-breakpoint
UPDATE "score_runs" r SET "status" = 'cancelled', "finished_at" = now(), "message" = 'Replaced by a newer run.' WHERE r."status" = 'running' AND EXISTS (SELECT 1 FROM "score_runs" n WHERE n."job_id" = r."job_id" AND n."status" = 'running' AND (n."created_at", n."id") > (r."created_at", r."id"));--> statement-breakpoint
CREATE TABLE "score_run_items" (
	"id" uuid PRIMARY KEY NOT NULL,
	"run_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"cost_usd" numeric(10, 6) DEFAULT '0' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"error" text,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "score_run_items" ADD CONSTRAINT "score_run_items_run_id_score_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."score_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "score_run_items" ADD CONSTRAINT "score_run_items_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "score_run_items_uq" ON "score_run_items" USING btree ("run_id","application_id");--> statement-breakpoint
CREATE INDEX "score_run_items_status_idx" ON "score_run_items" USING btree ("run_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "application_scores_one_current_uq" ON "application_scores" USING btree ("application_id","kind") WHERE "application_scores"."is_current";--> statement-breakpoint
CREATE UNIQUE INDEX "score_runs_one_running_uq" ON "score_runs" USING btree ("job_id") WHERE "score_runs"."status" = 'running';