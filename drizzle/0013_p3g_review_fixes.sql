ALTER TABLE "injection_flags" ADD COLUMN "interview_id" uuid;--> statement-breakpoint
ALTER TABLE "injection_flags" ADD CONSTRAINT "injection_flags_interview_id_interviews_id_fk" FOREIGN KEY ("interview_id") REFERENCES "public"."interviews"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "injection_flags_interview_idx" ON "injection_flags" USING btree ("interview_id");--> statement-breakpoint
UPDATE "injection_flags" f SET "interview_id" = (SELECT i."id" FROM "interviews" i JOIN "transcripts" t ON t."interview_id" = i."id" WHERE i."candidate_id" = f."candidate_id" LIMIT 1) WHERE f."channel" = 'transcript' AND f."interview_id" IS NULL AND (SELECT count(DISTINCT i."id") FROM "interviews" i JOIN "transcripts" t ON t."interview_id" = i."id" WHERE i."candidate_id" = f."candidate_id") = 1;--> statement-breakpoint
DELETE FROM "injection_flags" WHERE "channel" = 'transcript' AND "interview_id" IS NULL;
