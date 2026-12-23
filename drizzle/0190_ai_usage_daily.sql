-- Rent additivt og idempotent.
--
-- ai_usage_daily: anonyme dagstal for AI-loggens rækker over 90 dage. Natjobbet
-- webhook-cleanup lægger dem sammen her og sletter kildens rækker
-- (src/lib/ai/usage-rollup.ts).
CREATE TABLE IF NOT EXISTS "ai_usage_daily" (
	"day" date NOT NULL,
	"operation" varchar(50) NOT NULL,
	"provider" varchar(20) NOT NULL,
	"model" varchar(50) NOT NULL,
	"status" varchar(20) NOT NULL,
	"calls" integer NOT NULL,
	"tokens" bigint NOT NULL,
	"processing_ms" bigint NOT NULL,
	CONSTRAINT "ai_usage_daily_day_operation_provider_model_status_pk" PRIMARY KEY("day","operation","provider","model","status")
);
