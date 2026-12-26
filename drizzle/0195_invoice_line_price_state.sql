-- invoice_lines.price_state: om en pris på 0 er automatisk (`missing`, fordi
-- tidsposten ingen timepris har) eller bekræftet af brugeren (`confirmed`).
-- Uden kolonnen kan de to ikke kendes fra hinanden på en gemt kladde.
--
-- Rent additivt: en ny kolonne uden standardværdi (null = ukendt). Ingen
-- eksisterende linjer ændres. Idempotent.
ALTER TABLE "invoice_lines" ADD COLUMN IF NOT EXISTS "price_state" varchar(20);
