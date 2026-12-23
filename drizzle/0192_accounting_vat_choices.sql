-- Eksport til Billy, Dinero og e-conomic med anden moms end 25 %.
--
-- users.accounting_vat_choices: hvor brugeren vil have hver momssituation
-- bogført i sit regnskabsprogram. invoices.vat_supply_type: om en faktura
-- uden moms til udlandet er en ydelse eller en vare.
--
-- Rent additivt: to nye kolonner uden standardværdi. Idempotent.
ALTER TABLE "invoices" ADD COLUMN IF NOT EXISTS "vat_supply_type" varchar(10);--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "accounting_vat_choices" jsonb;
