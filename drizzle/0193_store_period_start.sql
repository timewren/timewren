-- subscriptions.store_period_start: begyndelsen af butikkens seneste periode.
-- En webplan overskriver current_period_start på rækken, så uden kolonnen kan
-- en forsinket besked om en refunderet periode ikke kendes fra et nyt køb.
--
-- Rent additivt: en ny kolonne uden standardværdi (null = ukendt). Idempotent.
ALTER TABLE "subscriptions" ADD COLUMN IF NOT EXISTS "store_period_start" timestamp;
