ALTER TABLE "desktop_sync_tombstones"
  ADD COLUMN IF NOT EXISTS "client_id" uuid,
  ADD COLUMN IF NOT EXISTS "client_known" boolean DEFAULT false NOT NULL;
