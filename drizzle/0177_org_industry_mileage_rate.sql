ALTER TABLE "organizations" ADD COLUMN IF NOT EXISTS "industry" varchar(30);--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN IF NOT EXISTS "mileage_rate_per_km" numeric(6, 2);