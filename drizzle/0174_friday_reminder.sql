-- Existing accounts inherit their reminder preferences. Only new accounts default on.
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "friday_reminder" boolean;
--> statement-breakpoint
ALTER TABLE "user" ALTER COLUMN "friday_reminder" SET DEFAULT true;
--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "friday_reminder_week" date;
