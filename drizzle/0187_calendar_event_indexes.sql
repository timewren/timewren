-- Indeks til kalendersynk og login, rent additivt og idempotent.
--
-- calendar_events (user_id, external_id): Google-synken finder de gemte
-- begivenheder på Googles id. Ikke unikt: der kan allerede være dubletter.
-- calendar_events (user_id, start_time): kalendervisningen henter en uge.
-- account ("userId"): login med e-mail finder brugerens loginmetoder.
--
-- Ikke CONCURRENTLY, af samme grund som i 0158 og 0159: drizzles migrate()
-- kører alle ventende migrationer i én transaktion. Skrivninger til tabellerne
-- venter, mens indeksene bygges.
CREATE INDEX IF NOT EXISTS "calendar_events_user_external_idx" ON "calendar_events" ("user_id", "external_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "calendar_events_user_start_idx" ON "calendar_events" ("user_id", "start_time");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "account_user_id_idx" ON "account" ("userId");
