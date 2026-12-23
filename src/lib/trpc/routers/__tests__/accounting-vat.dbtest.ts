/**
 * The VAT choices in the accounting settings, and what the export dialogs
 * ask about an invoice.
 */
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { invoices, subscriptions, users } from "@/lib/db/schema";
import { seedMember, webCaller } from "../ext/__tests__/fixture";
import { AccountingFakes } from "./accounting-fakes";
import { type SeedOptions, seedInvoice } from "./accounting-seed";

const enabled = process.env.TT_DB_TESTS === "1";
const PROVIDERS = ["billy", "dinero", "economic"] as const;
let fakes: AccountingFakes;

const vat = (acc: Parameters<typeof webCaller>[0]) =>
  webCaller(acc).accountingVat;

const savedFor = async (userId: string) =>
  (await db.query.users.findFirst({ where: eq(users.id, userId) }))
    ?.accountingVatChoices;

describe.skipIf(!enabled)("VAT choices in the accounting settings", () => {
  beforeEach(() => {
    fakes = new AccountingFakes();
    vi.stubGlobal("fetch", vi.fn(fakes.fetch));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each(PROVIDERS)(
    "%s: offers only places with the right rate and changes nothing there",
    async (provider) => {
      const { acc } = await seedInvoice(fakes, { vatRate: "12.00" });
      const { cases } = await vat(acc).settings({ provider });
      expect(cases.map((c) => c.vatCase)).toEqual([
        "eu_services",
        "eu_goods",
        "domestic_reverse_charge",
        "export_services",
        "export_goods",
        "zero_rate",
        "rate_12",
      ]);
      for (const row of cases) {
        expect(row.options.length).toBeGreaterThan(0);
        expect(row.options.every((o) => o.rate === row.rate)).toBe(true);
      }
      // The only place with 12 % is used without asking.
      expect(cases.at(-1)?.selectedId).toBe(
        { billy: "twelve", dinero: "1500", economic: "6|10" }[provider],
      );
      expect(fakes.writes(provider)).toEqual([]);
    },
  );

  it("shows Dinero's documented codes as found, and asks for the rest", async () => {
    const { acc } = await seedInvoice(fakes);
    const { cases } = await vat(acc).settings({ provider: "dinero" });
    expect(
      Object.fromEntries(cases.map((c) => [c.vatCase, c.selectedId])),
    ).toEqual({
      eu_services: "1200",
      eu_goods: "1100",
      domestic_reverse_charge: "1300",
      export_services: "1260",
      export_goods: "1255",
      zero_rate: null,
    });
  });

  it("only asks a seller without VAT registration about that", async () => {
    const { acc } = await seedInvoice(fakes, { vatRegistered: false });
    const { cases } = await vat(acc).settings({ provider: "economic" });
    expect(cases.map((c) => [c.vatCase, c.selectedId])).toEqual([
      ["not_registered", "4|10"],
    ]);
  });

  it("still offers the rate of an issued invoice after the settings changed", async () => {
    const { acc, invoice } = await seedInvoice(fakes);
    await db
      .update(invoices)
      .set({ issuedVatRate: "12.00", issuedVatRegistered: true })
      .where(eq(invoices.id, invoice.id));
    const { cases } = await vat(acc).settings({ provider: "billy" });
    expect(cases.map((c) => c.vatCase)).toContain("rate_12");
  });

  it("remembers choices made at the same time, and forgets one", async () => {
    const { acc } = await seedInvoice(fakes);
    const api = vat(acc);
    await Promise.all([
      api.choose({ provider: "billy", vatCase: "eu_goods", id: "goods" }),
      api.choose({ provider: "billy", vatCase: "zero_rate", id: "none" }),
      api.choose({ provider: "economic", vatCase: "eu_goods", id: "2|20" }),
    ]);
    const billy = {
      eu_goods: { id: "goods", vatCode: "tax-eu-goods" },
      zero_rate: { id: "none", vatCode: "tax-none" },
    };
    const economic = { eu_goods: { id: "2|20", vatCode: "UEUV" } };
    expect(await savedFor(acc.userId)).toEqual({ billy, economic });

    const row = (await api.settings({ provider: "economic" })).cases.find(
      (c) => c.vatCase === "eu_goods",
    );
    expect(row).toMatchObject({ savedId: "2|20", savedProduct: "20" });

    await api.choose({ provider: "billy", vatCase: "zero_rate", id: null });
    expect(await savedFor(acc.userId)).toEqual({
      billy: { eu_goods: billy.eu_goods },
      economic,
    });
  });

  it("refuses a place with another rate, and one that is gone", async () => {
    const { acc } = await seedInvoice(fakes);
    for (const id of ["twelve", "missing"]) {
      await expect(
        vat(acc).choose({ provider: "billy", vatCase: "zero_rate", id }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    expect(await savedFor(acc.userId)).toBeNull();
  });

  it("lets only an admin choose", async () => {
    const { acc } = await seedInvoice(fakes);
    const member = await seedMember(acc);
    await expect(
      vat(member).choose({
        provider: "billy",
        vatCase: "zero_rate",
        id: "none",
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("asks for an active subscription to choose, as other changes do", async () => {
    const { acc } = await seedInvoice(fakes);
    await db
      .update(subscriptions)
      .set({ status: "trialing", trialEndsAt: new Date(Date.now() - 1000) })
      .where(eq(subscriptions.organizationId, acc.orgId));
    for (const id of ["none", null]) {
      await expect(
        vat(acc).choose({ provider: "billy", vatCase: "zero_rate", id }),
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
        message: expect.stringContaining("abonnement er udløbet"),
      });
    }
    expect(await savedFor(acc.userId)).toBeNull();
    expect(fakes.requests).toEqual([]);
  });

  describe("questions before an export", () => {
    const GERMANY: SeedOptions = {
      vatTreatment: "reverse_charge",
      country: "Tyskland",
      cvrNumber: "DE123456789",
    };
    const ask = async (options: SeedOptions) => {
      const seeded = await seedInvoice(fakes, options);
      const [question, ...more] = await vat(seeded.acc).questions({
        provider: "billy",
        invoiceIds: [seeded.invoice.id],
      });
      expect(more).toEqual([]);
      return question;
    };

    it("asks services or goods only when the VAT depends on it", async () => {
      expect(await ask({})).toBeUndefined();
      expect(
        await ask({ vatTreatment: "reverse_charge", country: "Danmark" }),
      ).toBeUndefined();
      expect(await ask({ ...GERMANY, vatRegistered: false })).toBeUndefined();
      expect(await ask(GERMANY)).toMatchObject({
        supplyType: { suggested: null },
        creditNote: null,
      });
      expect(await ask({ ...GERMANY, supplyType: "goods" })).toMatchObject({
        supplyType: { suggested: "goods" },
      });
    });

    it("tells whether a credit note's invoice is in the system", async () => {
      const seeded = await seedInvoice(fakes);
      const note = await webCaller(seeded.acc).invoices.createCreditNote({
        invoiceId: seeded.invoice.id,
      });
      const questions = () =>
        vat(seeded.acc).questions({
          provider: "billy",
          invoiceIds: [note.id],
        });
      const creditNote = {
        originalNumber: seeded.invoice.invoiceNumber,
        originalExported: false,
      };
      expect(await questions()).toMatchObject([{ creditNote }]);
      await db
        .update(invoices)
        .set({ billyInvoiceId: "b-1" })
        .where(eq(invoices.id, seeded.invoice.id));
      expect(await questions()).toMatchObject([
        { creditNote: { ...creditNote, originalExported: true } },
      ]);
    });

    it("asks about a linked credit note's sale only if it goes without the link", async () => {
      const seeded = await seedInvoice(fakes, GERMANY);
      const note = await webCaller(seeded.acc).invoices.createCreditNote({
        invoiceId: seeded.invoice.id,
      });
      const questions = () =>
        vat(seeded.acc).questions({ provider: "billy", invoiceIds: [note.id] });
      expect(await questions()).toMatchObject([
        { supplyType: { onlyWithoutLink: false } },
      ]);
      await db
        .update(invoices)
        .set({ billyInvoiceId: `b-${seeded.invoice.id}` })
        .where(eq(invoices.id, seeded.invoice.id));
      expect(await questions()).toMatchObject([
        { supplyType: { onlyWithoutLink: true } },
      ]);
    });

    it("says nothing about another business' or another client's invoice", async () => {
      const seeded = await seedInvoice(fakes, GERMANY);
      const other = await seedInvoice(fakes);
      const restricted = await seedMember(seeded.acc, { clientIds: [] });
      for (const acc of [other.acc, restricted]) {
        const answer = await vat(acc)
          .questions({ provider: "billy", invoiceIds: [seeded.invoice.id] })
          .catch((error) => error.code);
        expect([[], "FORBIDDEN"]).toContainEqual(answer);
      }
    });
  });
});
