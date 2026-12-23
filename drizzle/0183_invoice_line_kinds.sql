ALTER TABLE "invoice_lines" ADD COLUMN IF NOT EXISTS "line_kind" varchar(20);--> statement-breakpoint
ALTER TABLE "invoice_lines" ADD COLUMN IF NOT EXISTS "expense_id" uuid;--> statement-breakpoint
ALTER TABLE "invoice_lines" ADD COLUMN IF NOT EXISTS "mileage_entry_id" uuid;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_expense_id_project_expenses_id_fk" FOREIGN KEY ("expense_id") REFERENCES "public"."project_expenses"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_mileage_entry_id_mileage_entries_id_fk" FOREIGN KEY ("mileage_entry_id") REFERENCES "public"."mileage_entries"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;