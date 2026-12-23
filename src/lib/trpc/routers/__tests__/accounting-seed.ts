import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  clients,
  companyProfiles,
  invoiceLines,
  invoices,
  invoiceTemplates,
  prepaidPackages,
  projects,
  timeEntries,
  users,
} from "@/lib/db/schema";
import { encrypt } from "@/lib/utils/encryption";
import { seedAccount } from "../ext/__tests__/fixture";
import type { AccountingFakes } from "./accounting-fakes";

process.env.ENCRYPTION_KEY ??= "a".repeat(64);

export interface SeedOptions {
  /** False: the client is not in the accounting systems yet. */
  linked?: boolean;
  currency?: string;
  vatRate?: string;
  vatRegistered?: boolean;
  vatTreatment?: "reverse_charge" | "export";
  supplyType?: "services" | "goods";
  country?: string;
  cvrNumber?: string;
  /** Quantity and unit price of each line, instead of the four below. */
  lines?: [number, number][];
  /** users.accounting_vat_choices */
  choices?: Record<
    string,
    Record<string, { id: string; vatCode: string | null }>
  >;
}

/** 2 h x 500, 1 prepaid hour x 800, a fixed line of 2,000 and a discount. */
export async function seedInvoice(
  fakes: AccountingFakes,
  options: SeedOptions = {},
) {
  const acc = await seedAccount();
  const own = { userId: acc.userId, organizationId: acc.orgId };
  await db
    .update(users)
    .set({
      accountingVatChoices: options.choices,
      billyApiKey: encrypt("billy-key"),
      billyDefaultProductId: "service",
      billyKlippekortProductId: "card",
      dineroApiKey: encrypt("dinero-key"),
      dineroOrganizationId: "123",
      dineroDefaultAccountNumber: 1000,
      dineroProductGuidTime: "time-guid",
      dineroProductGuidKlippekort: "card-guid",
      economicAppSecretToken: encrypt("secret"),
      economicAgreementGrantToken: encrypt("grant"),
      economicDefaultPaymentTermsNumber: 1,
      economicDefaultProductNumber: "10",
    })
    .where(eq(users.id, acc.userId));
  await db.insert(companyProfiles).values({
    ...own,
    name: "Firma",
    email: "firma@test.dk",
    vatRegistered: options.vatRegistered ?? true,
  } as never);
  await db.insert(invoiceTemplates).values({
    ...own,
    name: "Standard",
    vatRate: options.vatRate ?? "25.00",
    currency: options.currency ?? "DKK",
    isDefault: true,
  } as never);

  const ownLines = options.lines?.map(([quantity, price]) => ({
    quantity,
    price,
    amount: Math.round(quantity * price * 100) / 100,
  }));
  const linked = options.linked ?? true;
  if (linked) {
    fakes.billy.contacts.push({ id: "billy-contact", countryId: "DK" });
    fakes.dinero.contacts.push({
      ContactGuid: "dinero-contact",
      Name: "Kunde ApS",
      CountryKey: "DK",
    });
    fakes.economic.customers.push({
      customerNumber: 42,
      name: "Kunde ApS",
      address: "Testvej 1",
      zip: "1000",
      city: "København",
      country: "Danmark",
      vatNumber: (options.cvrNumber ?? "12345678").replace(/\s/g, ""),
      vatZone: { vatZoneNumber: 1 },
    });
  }
  const [client] = await db
    .insert(clients)
    .values({
      ...own,
      name: "Kunde ApS",
      email: "faktura@kunde.test",
      phone: "12345678",
      address: "Testvej 1",
      city: "København",
      postalCode: "1000",
      country: options.country,
      cvrNumber: options.cvrNumber ?? "12345678",
      billyId: linked ? "billy-contact" : null,
      dineroId: linked ? "dinero-contact" : null,
      economicCustomerNumber: linked ? 42 : null,
    } as never)
    .returning();
  const [project] = await db
    .insert(projects)
    .values({ ...own, clientId: client.id, name: "Site" } as never)
    .returning();
  const [card] = await db
    .insert(prepaidPackages)
    .values({
      ...own,
      clientId: client.id,
      name: "10 timer",
      totalHours: "10",
      usedHours: "1",
      remainingHours: "9",
      hourlyRate: "800",
      totalValue: "8000",
      purchaseDate: new Date("2026-10-01"),
    } as never)
    .returning();
  const [invoice] = await db
    .insert(invoices)
    .values({
      ...own,
      clientId: client.id,
      // Ends in a letter: the next number is read from trailing digits.
      invoiceNumber: `N-${acc.userId}x`,
      amount:
        ownLines?.reduce((sum, l) => sum + l.amount, 0).toFixed(2) ?? "3700.00",
      vatTreatment: options.vatTreatment,
      vatSupplyType: options.supplyType,
      status: "sent",
      issueDate: new Date("2026-11-02T00:00:00Z"),
      dueDate: new Date("2026-11-16T00:00:00Z"),
    } as never)
    .returning();
  const entry = {
    ...own,
    clientId: client.id,
    projectId: project.id,
    invoiceId: invoice.id,
    isBilled: true,
    date: new Date("2026-11-01T00:00:00Z"),
  };
  const entries = await db
    .insert(timeEntries)
    .values([
      { ...entry, description: "Design", hours: "2", billableRate: "500" },
      {
        ...entry,
        description: "Support",
        hours: "1",
        billableRate: "800",
        prepaidPackageId: card.id,
      },
    ] as never)
    .returning();
  const line = (
    description: string,
    quantity: string,
    unitPrice: string,
    amount: string,
    sortOrder: number,
    timeEntryId?: string,
  ) => ({
    invoiceId: invoice.id,
    description,
    quantity,
    unitPrice,
    amount,
    sortOrder,
    timeEntryId,
  });
  await db
    .insert(invoiceLines)
    .values(
      (ownLines?.map((l, index) =>
        line(
          `Timer ${index + 1}`,
          String(l.quantity),
          String(l.price),
          String(l.amount),
          index,
        ),
      ) ?? [
        line("Design", "2", "500", "1000", 0, entries[0].id),
        line("Support", "1", "800", "800", 1, entries[1].id),
        line("Fast pris", "1", "2000", "2000", 2),
        line("Rabat", "1", "-100", "-100", 3),
      ]) as never,
    );
  return { acc, client, invoice };
}

export type Seeded = Awaited<ReturnType<typeof seedInvoice>>;
