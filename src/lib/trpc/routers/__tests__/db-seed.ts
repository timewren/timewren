/**
 * Syntetiske kunder, projekter, klippekort, fakturaer og poster til
 * `*.dbtest.ts`, oven på konti fra ext/__tests__/fixture.ts.
 */
import { db } from "@/lib/db";
import {
  clients,
  invoices,
  prepaidPackages,
  projects,
  timeEntries,
} from "@/lib/db/schema";
import type { Account } from "@/lib/trpc/routers/ext/__tests__/fixture";

const scope = (account: Account) => ({
  userId: account.userId,
  organizationId: account.orgId,
});

export async function seedClient(
  account: Account,
  values: Partial<typeof clients.$inferInsert> = {},
) {
  const [row] = await db
    .insert(clients)
    .values({ ...scope(account), name: "Kunde", ...values })
    .returning();
  return row;
}

export async function seedProject(
  account: Account,
  clientId: string | null,
  values: Partial<typeof projects.$inferInsert> = {},
) {
  const [row] = await db
    .insert(projects)
    .values({ ...scope(account), clientId, name: "Projekt", ...values })
    .returning();
  return row;
}

export async function seedPackage(
  account: Account,
  clientId: string,
  values: Partial<typeof prepaidPackages.$inferInsert> = {},
) {
  const [row] = await db
    .insert(prepaidPackages)
    .values({
      ...scope(account),
      clientId,
      name: "10 klip",
      totalHours: "10.00",
      usedHours: "0.00",
      remainingHours: "10.00",
      hourlyRate: "800.00",
      totalValue: "8000.00",
      purchaseDate: new Date("2026-01-01T00:00:00Z"),
      ...values,
    })
    .returning();
  return row;
}

export async function seedInvoice(
  account: Account,
  clientId: string,
  values: Partial<typeof invoices.$inferInsert> = {},
) {
  const [row] = await db
    .insert(invoices)
    .values({
      ...scope(account),
      clientId,
      invoiceNumber: `T-${crypto.randomUUID().slice(0, 12)}`,
      amount: "1000.00",
      issueDate: new Date("2026-03-10T00:00:00Z"),
      ...values,
    })
    .returning();
  return row;
}

export async function seedEntry(
  account: Account,
  values: Partial<typeof timeEntries.$inferInsert> = {},
) {
  const [row] = await db
    .insert(timeEntries)
    .values({
      ...scope(account),
      description: "Arbejde",
      date: new Date("2026-03-10T00:00:00Z"),
      hours: "1.00",
      billableRate: "400.00",
      ...values,
    })
    .returning();
  return row;
}
