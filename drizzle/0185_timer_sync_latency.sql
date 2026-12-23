CREATE TABLE IF NOT EXISTS "timer_sync_latency" (
	"day" date NOT NULL,
	"start_source" varchar(16) NOT NULL,
	"seen_source" varchar(16) NOT NULL,
	"bucket_ms" integer NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "timer_sync_latency_day_start_source_seen_source_bucket_ms_pk" PRIMARY KEY("day","start_source","seen_source","bucket_ms")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "timer_sync_seen" (
	"key" varchar(64) PRIMARY KEY NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "timer_sync_seen_expires_at_idx" ON "timer_sync_seen" USING btree ("expires_at");