/**
 * En udstedt faktura holder fast i momssats, valuta og momsregistrering, som
 * de var ved udstedelsen, og en kladde får fakturadato, når den udstedes.
 */

import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import {
  clients,
  companyProfiles,
  invoices,
  invoiceTemplates,
} from "@/lib/db/schema";
import { buildInvoicePdfProps } from "@/lib/invoice-pdf";
import { markInvoicePaid } from "@/lib/invoices/mark-paid";
import { invoicePdfTotals } from "@/lib/invoices/pdf-totals";
import { copenhagenToday, entryDateFromStr } from "@/lib/time/copenhagen";
import { type Account, seedAccount, webCaller } from "../ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";
const day = (d: Date | null | undefined) => d?.toISOString().slice(0, 10);

async function seedWorld(vatRegistered: boolean) {
  const acc = await seedAccount();
  await db.insert(companyProfiles).values({
    userId: acc.userId,
    organizationId: acc.orgId,
    name: "Firma ApS",
    email: "faktura@firma.test",
    vatRegistered,
  } as never);
  const [template] = await db
    .insert(invoiceTemplates)
    .values({
      userId: acc.userId,
      organizationId: acc.orgId,
      name: "Standard",
      isDefault: true,
      vatRate: "25.00",
      currency: "DKK",
    } as never)
    .returning();
  const [client] = await db
    .insert(clients)
    .values({
      userId: acc.userId,
      organizationId: acc.orgId,
      name: "Kunde ApS",
    } as never)
    .returning();
  return { acc, client, template };
}

async function seedDraft(
  acc: Account,
  clientId: string,
  over: Record<string, unknown> = {},
) {
  const [draft] = await db
    .insert(invoices)
    .values({
      invoiceNumber: `UDKAST-${Math.random().toString(36).slice(2, 10)}`,
      clientId,
      userId: acc.userId,
      organizationId: acc.orgId,
      amount: "7000",
      status: "draft",
      issueDate: entryDateFromStr(copenhagenToday()),
      ...over,
    } as never)
    .returning();
  return draft;
}

async function totals(acc: Account, invoiceId: string) {
  const data = await buildInvoicePdfProps({
    invoiceId,
    userId: acc.userId,
    orgId: acc.orgId,
  });
  if (!data) throw new Error("faktura ikke fundet");
  const { total, currency } = invoicePdfTotals(data.pdfProps);
  return { total, currency };
}

async function changeSettings(acc: Account, templateId: string) {
  await db
    .update(companyProfiles)
    .set({ vatRegistered: true })
    .where(eq(companyProfiles.organizationId, acc.orgId));
  await db
    .update(invoiceTemplates)
    .set({ vatRate: "10.00", currency: "EUR" })
    .where(eq(invoiceTemplates.id, templateId));
}

describe.skipIf(!enabled)("værdier låst ved udstedelse", () => {
  afterEach(() => vi.useRealTimers());

  it.each(["update", "transition"] as const)(
    "%s: beløb og valuta følger ikke senere ændringer, heller ikke på kreditnotaen",
    async (path) => {
      const { acc, client, template } = await seedWorld(false);
      const caller = webCaller(acc);
      const draft = await seedDraft(acc, client.id);
      if (path === "update") {
        await caller.invoices.update({ id: draft.id, status: "sent" });
      } else {
        await caller.invoices.transition({ id: draft.id, newStatus: "sent" });
      }
      expect(await totals(acc, draft.id)).toEqual({
        total: 7000,
        currency: "DKK",
      });

      await changeSettings(acc, template.id);
      expect(await totals(acc, draft.id)).toEqual({
        total: 7000,
        currency: "DKK",
      });
      const credit = await caller.invoices.createCreditNote({
        invoiceId: draft.id,
      });
      expect(await totals(acc, credit.id)).toEqual({
        total: -7000,
        currency: "DKK",
      });
    },
  );

  it("skabelonens sats og valuta låses for en momsregistreret virksomhed", async () => {
    const { acc, client, template } = await seedWorld(true);
    const draft = await seedDraft(acc, client.id);
    await webCaller(acc).invoices.update({ id: draft.id, status: "sent" });
    await changeSettings(acc, template.id);
    expect(await totals(acc, draft.id)).toEqual({
      total: 8750,
      currency: "DKK",
    });
  });

  it("en skabelon valgt i samme kald som udstedelsen er den, der låses", async () => {
    const { acc, client } = await seedWorld(true);
    const [zero] = await db
      .insert(invoiceTemplates)
      .values({
        userId: acc.userId,
        organizationId: acc.orgId,
        name: "Momsfri",
        vatRate: "0.00",
      } as never)
      .returning();
    const draft = await seedDraft(acc, client.id);
    const sent = await webCaller(acc).invoices.update({
      id: draft.id,
      status: "sent",
      templateId: zero.id,
    });
    expect(sent.issuedVatRate).toBe("0.00");
  });

  it("en faktura oprettet som udstedt og en kladde betalt via regnskabssync låses også", async () => {
    const { acc, client, template } = await seedWorld(false);
    const created = await webCaller(acc).invoices.create({
      clientId: client.id,
      amount: "7000",
      status: "sent",
      issueDate: "2026-11-02",
    });
    const draft = await seedDraft(acc, client.id);
    await db
      .update(invoices)
      .set({ billyInvoiceId: draft.id })
      .where(eq(invoices.id, draft.id));
    await markInvoicePaid(db, {
      invoiceId: draft.id,
      link: { provider: "billy", externalId: draft.id },
      paidDate: new Date(),
      previousStatus: "draft",
    });
    await changeSettings(acc, template.id);
    expect((await totals(acc, created.id)).total).toBe(7000);
    expect((await totals(acc, draft.id)).total).toBe(7000);
  });

  it("kladder og ældre fakturaer uden værdier regnes med de aktuelle indstillinger", async () => {
    const { acc, client, template } = await seedWorld(false);
    const draft = await seedDraft(acc, client.id);
    const old = await seedDraft(acc, client.id, { status: "sent" });
    await changeSettings(acc, template.id);
    expect(await totals(acc, draft.id)).toEqual({
      total: 7700,
      currency: "EUR",
    });
    expect(await totals(acc, old.id)).toEqual({ total: 7700, currency: "EUR" });
  });

  it("en kladde fra en tidligere dag dateres, når den udstedes, og fristen flytter med", async () => {
    vi.useFakeTimers({
      now: new Date("2026-03-10T09:00:00Z"),
      toFake: ["Date"],
    });
    const { acc, client } = await seedWorld(true);
    const dates = {
      createdAt: new Date("2026-03-01T10:00:00Z"),
      issueDate: new Date("2026-03-01T00:00:00Z"),
      dueDate: new Date("2026-03-15T00:00:00Z"),
    };
    const caller = webCaller(acc);
    const draft = await seedDraft(acc, client.id, dates);
    const preview = await caller.invoices.sendPreview({ id: draft.id });
    expect(day(preview.dueDate as Date)).toBe("2026-03-24");
    const sent = await caller.invoices.update({ id: draft.id, status: "sent" });
    expect(day(sent.issueDate)).toBe("2026-03-10");
    expect(day(sent.dueDate)).toBe("2026-03-24");

    // Brugerens egen fakturadato (en anden dag end oprettelsen) røres ikke.
    const chosen = await seedDraft(acc, client.id, {
      ...dates,
      issueDate: new Date("2026-02-28T00:00:00Z"),
    });
    const kept = await caller.invoices.transition({
      id: chosen.id,
      newStatus: "sent",
    });
    expect(day(kept.issueDate)).toBe("2026-02-28");
    expect(day(kept.dueDate)).toBe("2026-03-15");

    // En forfaldsdato sat i samme kald vinder.
    const own = await seedDraft(acc, client.id, dates);
    const ownDue = await caller.invoices.update({
      id: own.id,
      status: "sent",
      dueDate: "2026-04-30",
    });
    expect(day(ownDue.issueDate)).toBe("2026-03-10");
    expect(day(ownDue.dueDate)).toBe("2026-04-30");
  });
});
