/**
 * The product for prepaid hours chosen in the settings, used in the export to
 * e-conomic (docs/integrations/accounting-vat.md, "e-conomic").
 */
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { invoices, users } from "@/lib/db/schema";
import { webCaller } from "../ext/__tests__/fixture";
import { AccountingFakes, type Row } from "./accounting-fakes";
import { type Seeded, type SeedOptions, seedInvoice } from "./accounting-seed";

const enabled = process.env.TT_DB_TESTS === "1";
const CARD = "30";
const GERMAN_SERVICES: SeedOptions = {
  vatTreatment: "reverse_charge",
  supplyType: "services",
  country: "Tyskland",
  cvrNumber: "DE 123456789",
  choices: { economic: { eu_services: { id: "2|10", vatCode: "UY0" } } },
};
let fakes: AccountingFakes;

const choose = ({ acc }: Seeded, card: string | null) =>
  db
    .update(users)
    .set({ economicKlippekortProductNumber: card })
    .where(eq(users.id, acc.userId));

async function seed(options: SeedOptions = {}, card: string | null = CARD) {
  const seeded = await seedInvoice(fakes, options);
  await choose(seeded, card);
  return seeded;
}

const send = (
  { acc }: Seeded,
  invoiceId: string,
  extra: { lineType?: "combined"; allowUnlinkedCreditNote?: boolean } = {},
) =>
  webCaller(acc).integrations.exportInvoiceToEconomic({
    invoiceId,
    autoBook: true,
    ...extra,
  });

const credit = ({ acc, invoice }: Seeded) =>
  webCaller(acc).invoices.createCreditNote({ invoiceId: invoice.id });

/** The product of each line, per document made in e-conomic. */
const products = () =>
  fakes
    .writes("economic")
    .filter((r) => r.method === "POST" && r.path === "/invoices/drafts")
    .map((r) =>
      (r.body.lines as Row[]).map(
        (line) => (line.product as Row | undefined)?.productNumber,
      ),
    );

const cardProduct = () =>
  fakes.economic.products.find((p) => p.productNumber === CARD) as Row;
const bar = () => Object.assign(cardProduct(), { barred: true });
const remove = () => {
  fakes.economic.products = fakes.economic.products.filter(
    (p) => p.productNumber !== CARD,
  );
};

describe.skipIf(!enabled)("e-conomic's product for prepaid hours", () => {
  beforeEach(() => {
    fakes = new AccountingFakes();
    fakes.economic.products.push({
      productNumber: CARD,
      name: "Klippekort",
      group: 1,
    });
    vi.stubGlobal("fetch", vi.fn(fakes.fetch));
    for (const level of ["log", "warn", "error"] as const) {
      vi.spyOn(console, level).mockImplementation(() => {});
    }
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("is used on the prepaid line only", async () => {
    const seeded = await seed();
    await send(seeded, seeded.invoice.id);
    expect(products()).toEqual([["10", CARD, "10", "10"]]);
    expect(fakes.economic.booked).toHaveLength(1);
  });

  it("is the default product when none is chosen", async () => {
    const seeded = await seed({}, null);
    await send(seeded, seeded.invoice.id);
    expect(products()).toEqual([["10", "10", "10", "10"]]);
  });

  describe.each([
    ["barred", bar],
    ["deleted", remove],
  ])("when it is %s", (_name, change) => {
    it("stops before anything is created", async () => {
      // A client e-conomic does not have yet would be created first.
      const seeded = await seed({ linked: false });
      change();
      await expect(send(seeded, seeded.invoice.id)).rejects.toThrow(
        /varen til forudbetalte timer.*nr\. 30.*spærret eller slettet/i,
      );
      expect(fakes.writes("economic")).toEqual([]);
      const invoice = await db.query.invoices.findFirst({
        where: eq(invoices.id, seeded.invoice.id),
      });
      expect(invoice?.economicDraftInvoiceNumber).toBeNull();
    });

    it("does not matter without prepaid lines", async () => {
      const seeded = await seed({ lines: [[2, 500]] });
      change();
      await send(seeded, seeded.invoice.id);
      expect(products()).toEqual([["10"]]);
    });

    it("does not matter when the hours are one line", async () => {
      const seeded = await seed();
      change();
      await send(seeded, seeded.invoice.id, { lineType: "combined" });
      expect(products()).toEqual([["10", "10", "10"]]);
    });

    it("does not stop a credit note on an invoice without it", async () => {
      const seeded = await seed({}, null);
      await send(seeded, seeded.invoice.id);
      const note = await credit(seeded);
      await choose(seeded, CARD);
      change();
      await send(seeded, note.id);
      expect(products()[1]).toEqual(["10", "10", "10", "10"]);
    });

    it("stops a credit note that has to use it", async () => {
      const seeded = await seed();
      await send(seeded, seeded.invoice.id);
      const note = await credit(seeded);
      change();
      await expect(send(seeded, note.id)).rejects.toThrow(
        /spærret eller slettet/,
      );
      expect(products()).toHaveLength(1);
    });
  });

  it("is kept on the credit note when the setting has changed", async () => {
    const seeded = await seed();
    await send(seeded, seeded.invoice.id);
    const note = await credit(seeded);
    await choose(seeded, null);
    await send(seeded, note.id);
    expect(products()[1]).toEqual(["10", CARD, "10", "10"]);
  });

  describe("with other VAT than 25 %", () => {
    it("is used when it has the same VAT code in the zone", async () => {
      const seeded = await seed(GERMAN_SERVICES);
      await send(seeded, seeded.invoice.id);
      expect(products()).toEqual([["10", CARD, "10", "10"]]);
      expect(fakes.economic.booked).toHaveLength(1);
    });

    it("gives way to the chosen product when its VAT code is another", async () => {
      cardProduct().group = 2;
      const seeded = await seed(GERMAN_SERVICES);
      await send(seeded, seeded.invoice.id);
      expect(products()).toEqual([["10", "10", "10", "10"]]);
    });

    it("still stops when it is barred", async () => {
      bar();
      const seeded = await seed(GERMAN_SERVICES);
      await expect(send(seeded, seeded.invoice.id)).rejects.toThrow(
        /spærret eller slettet/,
      );
      expect(fakes.writes("economic")).toEqual([]);
    });

    it("is followed by the credit note, whatever the setting is now", async () => {
      const seeded = await seed(GERMAN_SERVICES);
      await send(seeded, seeded.invoice.id);
      const note = await credit(seeded);
      await choose(seeded, null);
      await send(seeded, note.id);
      expect(products()[1]).toEqual(["10", CARD, "10", "10"]);
      expect(fakes.economic.booked).toHaveLength(2);
    });

    it("refuses the credit note when the two products no longer agree", async () => {
      const seeded = await seed(GERMAN_SERVICES);
      await send(seeded, seeded.invoice.id);
      const note = await credit(seeded);
      cardProduct().group = 2;
      await expect(send(seeded, note.id)).rejects.toThrow();
      expect(products()).toHaveLength(1);
    });
  });
});
