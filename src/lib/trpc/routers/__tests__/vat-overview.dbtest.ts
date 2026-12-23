/**
 * Momsoverblikket regner med hver fakturas egen moms, og "faktureret i alt"
 * tæller kun udstedte fakturaer.
 */

import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import {
  clients,
  companyProfiles,
  invoices,
  invoiceTemplates,
} from "@/lib/db/schema";
import { copenhagenToday, entryDateFromStr } from "@/lib/time/copenhagen";
import { type Account, seedAccount, webCaller } from "../ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";

async function seedWorld(vatRegistered: boolean) {
  const acc = await seedAccount();
  await db.insert(companyProfiles).values({
    userId: acc.userId,
    organizationId: acc.orgId,
    name: "Firma ApS",
    email: "faktura@firma.test",
    vatRegistered,
    vatPeriod: "quarterly",
  } as never);
  const [client] = await db
    .insert(clients)
    .values({
      userId: acc.userId,
      organizationId: acc.orgId,
      name: "Kunde ApS",
    } as never)
    .returning();
  return { acc, clientId: client.id };
}

async function seedInvoice(
  acc: Account,
  clientId: string,
  issueDate: Date,
  amount: string,
  over: Record<string, unknown> = {},
) {
  await db.insert(invoices).values({
    invoiceNumber: `M-${Math.random().toString(36).slice(2, 10)}`,
    clientId,
    userId: acc.userId,
    organizationId: acc.orgId,
    amount,
    status: "sent",
    issueDate,
    ...over,
  } as never);
}

/** En dato i den periode, overblikket viser. */
async function periodStart(acc: Account) {
  const overview = await webCaller(acc).vat.getVatOverview();
  if (overview.isVatExempt) throw new Error("uventet momsfritagelse");
  return entryDateFromStr(overview.currentPeriod.from);
}

async function periodVat(acc: Account) {
  const overview = await webCaller(acc).vat.getVatOverview();
  if (overview.isVatExempt) throw new Error("uventet momsfritagelse");
  return overview.currentPeriod.vat;
}

describe.skipIf(!enabled)("momsoverblik", () => {
  it("regner med hver fakturas moms, også forfaldne og kreditnotaer", async () => {
    const { acc, clientId } = await seedWorld(true);
    const date = await periodStart(acc);
    await seedInvoice(acc, clientId, date, "10000");
    await seedInvoice(acc, clientId, date, "4000", { status: "overdue" });
    await seedInvoice(acc, clientId, date, "20000", {
      vatTreatment: "reverse_charge",
    });
    await seedInvoice(acc, clientId, date, "9000", { status: "draft" });
    expect(await periodVat(acc)).toBe(3500);

    await seedInvoice(acc, clientId, date, "-4000", {
      status: "paid",
      kind: "credit_note",
    });
    expect(await periodVat(acc)).toBe(2500);
  });

  it("tæller sendte, betalte og forfaldne med, og eksport uden moms", async () => {
    const { acc, clientId } = await seedWorld(true);
    const date = await periodStart(acc);
    await seedInvoice(acc, clientId, date, "1000");
    await seedInvoice(acc, clientId, date, "2000", { status: "paid" });
    await seedInvoice(acc, clientId, date, "10000", { status: "overdue" });
    await seedInvoice(acc, clientId, date, "4000", { vatTreatment: "export" });
    await seedInvoice(acc, clientId, date, "50000", { status: "draft" });
    const overview = await webCaller(acc).vat.getVatOverview();
    if (overview.isVatExempt) throw new Error("uventet momsfritagelse");
    expect(overview.currentPeriod).toMatchObject({
      invoicedExVat: 17_000,
      vat: 3_250,
    });
  });

  it("bruger fakturaens skabelon og den sats, den blev udstedt med", async () => {
    const { acc, clientId } = await seedWorld(true);
    const date = await periodStart(acc);
    const [zero] = await db
      .insert(invoiceTemplates)
      .values({
        userId: acc.userId,
        organizationId: acc.orgId,
        name: "Momsfri",
        vatRate: "0.00",
      } as never)
      .returning();
    await seedInvoice(acc, clientId, date, "5000", { templateId: zero.id });
    expect(await periodVat(acc)).toBe(0);
    await db
      .update(invoices)
      .set({ issuedVatRate: "25.00" })
      .where(eq(invoices.templateId, zero.id));
    expect(await periodVat(acc)).toBe(1250);
  });

  it("en virksomhed uden momsregistrering skylder ingen moms", async () => {
    const { acc, clientId } = await seedWorld(false);
    await seedInvoice(acc, clientId, await periodStart(acc), "10000");
    expect(await periodVat(acc)).toBe(0);
  });
});

describe.skipIf(!enabled)("faktureret i alt", () => {
  it("tæller ikke kladder og slettede fakturaer", async () => {
    const { acc, clientId } = await seedWorld(true);
    const today = entryDateFromStr(copenhagenToday());
    await seedInvoice(acc, clientId, today, "1000", { status: "draft" });
    await seedInvoice(acc, clientId, today, "2000", { status: "deleted" });
    await seedInvoice(acc, clientId, today, "4000");
    const stats = await webCaller(acc).invoices.getStats();
    expect(stats.totalInvoiced).toBe("4000.00");
    expect(stats.draft).toBe(1);
  });
});
