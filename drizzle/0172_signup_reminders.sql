-- NULL leaves existing accounts out of the signup mail sequence.
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "signup_reminders" integer;
