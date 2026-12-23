-- Momssats, valuta og momsregistrering, som fakturaen blev udstedt med, så en
-- udstedt faktura og dens kreditnota ikke skifter beløb, når skabelonen eller
-- virksomhedsprofilen ændres (lib/invoices/issued-values.ts).
--
-- Rent additivt: nullable kolonner uden default. NULL = kladde eller udstedt
-- før kolonnerne; så regnes der som hidtil med de aktuelle indstillinger.
-- Idempotent.
ALTER TABLE "invoices" ADD COLUMN IF NOT EXISTS "issued_vat_rate" numeric(5, 2);--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN IF NOT EXISTS "issued_currency" varchar(10);--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN IF NOT EXISTS "issued_vat_registered" boolean;
