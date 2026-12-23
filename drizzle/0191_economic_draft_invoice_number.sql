-- e-conomic nummererer kladder og bogførte fakturaer i hver sin serie.
-- Kladdenummeret får sin egen kolonne, så economic_invoice_number kun får
-- bogførte numre fremover.
--
-- Afrunding på fakturaer vælges pr. kunde og er slået fra som standard, så
-- beløbene er uændrede, indtil nogen slår den til.
--
-- Rent additivt: to nye kolonner. Eksisterende værdier røres ikke. Idempotent.
ALTER TABLE "invoices" ADD COLUMN IF NOT EXISTS "economic_draft_invoice_number" integer;--> statement-breakpoint
ALTER TABLE "clients" ADD COLUMN IF NOT EXISTS "round_invoice_hours" boolean DEFAULT false NOT NULL;
