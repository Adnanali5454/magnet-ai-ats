CREATE TABLE "capture_suppressions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"address_hash" text NOT NULL,
	"reason" text DEFAULT 'opt_out' NOT NULL,
	"source_event_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "capture_drafts" ADD COLUMN "to_hash" text;--> statement-breakpoint
ALTER TABLE "capture_suppressions" ADD CONSTRAINT "capture_suppressions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "capture_suppressions" ADD CONSTRAINT "capture_suppressions_source_event_id_capture_events_id_fk" FOREIGN KEY ("source_event_id") REFERENCES "public"."capture_events"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "capture_suppressions_uq" ON "capture_suppressions" USING btree ("workspace_id","channel","address_hash");--> statement-breakpoint
CREATE INDEX "capture_drafts_to_hash_idx" ON "capture_drafts" USING btree ("workspace_id","to_hash");