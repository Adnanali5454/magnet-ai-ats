ALTER TABLE "form_responses" ADD COLUMN "dedupe_key" text;--> statement-breakpoint
ALTER TABLE "form_responses" ADD COLUMN "recovery_phone_idx" text;--> statement-breakpoint
ALTER TABLE "forms" ADD COLUMN "reviewed_hash" text;--> statement-breakpoint
CREATE UNIQUE INDEX "form_responses_dedupe_uq" ON "form_responses" USING btree ("form_id","dedupe_key") WHERE "form_responses"."status" = 'completed' and "form_responses"."dedupe_key" is not null;--> statement-breakpoint
CREATE INDEX "form_responses_recovery_sent_idx" ON "form_responses" USING btree ("email_idx","recovery_sent_at");