ALTER TABLE "move_attempts" ADD COLUMN "identity_hash" text;--> statement-breakpoint
ALTER TABLE "move_attempts" ADD COLUMN "account_revision" integer;--> statement-breakpoint
ALTER TABLE "move_attempts" ADD COLUMN "checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "move_attempts" ADD COLUMN "resolved_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "move_attempts" ADD COLUMN "resolution" text;--> statement-breakpoint
ALTER TABLE "run_messages" ADD COLUMN "held_by" uuid;--> statement-breakpoint
CREATE INDEX "move_attempts_status" ON "move_attempts" USING btree ("status");--> statement-breakpoint
CREATE INDEX "run_messages_held_by" ON "run_messages" USING btree ("held_by");