ALTER TABLE "timer_states" ADD COLUMN IF NOT EXISTS "client_seen_at" timestamp;
--> statement-breakpoint
ALTER TABLE "timer_states" ADD COLUMN IF NOT EXISTS "mobile_run_start" timestamp;
