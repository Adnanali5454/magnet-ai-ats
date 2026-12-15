CREATE TABLE "comms_rate_counters" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"window_kind" text NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"n" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "comms_messages" ADD COLUMN "lease_token" text;--> statement-breakpoint
ALTER TABLE "comms_suppressions" ADD COLUMN "legacy_hash" text;--> statement-breakpoint
ALTER TABLE "comms_templates" ADD COLUMN "submitted_by" uuid;--> statement-breakpoint
ALTER TABLE "comms_rate_counters" ADD CONSTRAINT "comms_rate_counters_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "comms_rate_window_uq" ON "comms_rate_counters" USING btree ("workspace_id","provider","window_kind","window_start");--> statement-breakpoint
ALTER TABLE "comms_templates" ADD CONSTRAINT "comms_templates_submitted_by_users_id_fk" FOREIGN KEY ("submitted_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "comms_supp_legacy_uq" ON "comms_suppressions" USING btree ("workspace_id","channel","legacy_hash") WHERE "comms_suppressions"."legacy_hash" is not null;--> statement-breakpoint
-- The capture opt-out list is folded into the communication hub's. Capture kept only a hash of the address, so the rows are adopted as they
-- are (legacy_hash, same channel) and keep blocking; each one also gets a ledger entry so the history is in one place.
INSERT INTO "comms_suppressions" ("id", "workspace_id", "channel", "legacy_hash", "reason", "since", "created_at", "updated_at")
SELECT gen_random_uuid(), "workspace_id", "channel", "address_hash", "reason", "created_at", "created_at", "updated_at"
FROM "capture_suppressions"
ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "comms_consent_ledger" ("id", "workspace_id", "channel", "kind", "legal_basis", "source", "note", "created_at", "updated_at")
SELECT gen_random_uuid(), "workspace_id", "channel", 'opt_out', 'withdrawal', 'import', 'Adopted from the capture opt-out list', "created_at", "updated_at"
FROM "capture_suppressions";--> statement-breakpoint
ALTER TABLE "capture_suppressions" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "capture_suppressions" CASCADE;
