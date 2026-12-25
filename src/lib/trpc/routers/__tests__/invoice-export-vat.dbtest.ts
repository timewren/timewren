/**
 * Invoices with other VAT than 25 % and credit notes, sent to Billy, Dinero
 * and e-conomic as their documentation describes it
 * (docs/integrations/accounting-vat.md). The fakes calculate VAT from the
 * user's own setup, like the real systems.
 */

import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import {
  clients,
  integrationSyncLogs,
  invoiceLines,
  invoices,
  users,
} from "@/lib/db/schema";
import { webCaller } from "../ext/__tests__/fixture";
import {
  AccountingFakes,
  type FakeRequest,
  type Row,
} from "./accounting-fakes";
import { type Seeded, type SeedOptions, seedInvoice } from "./accounting-seed";

const enabled = process.env.TT_DB_TESTS === "1";
const PROVIDERS = ["billy", "dinero", "economic"] as const;
type Provider = (typeof PROVIDERS)[number];
let fakes: AccountingFakes;

interface Extra {
  draft?: boolean;
  lineType?: "per_entry" | "combined";
  supplyType?: "services" | "goods";
  allowUnlinkedCreditNote?: boolean;
  /** Chosen in the export dialog: Billy, Dinero and e-conomic. */
  productId?: string;
  accountNumber?: number;
  productNumber?: string;
}

/** Exports and, unless `draft`, books (and mails, where the system can). */
function send(
  { acc }: Seeded,
  provider: Provider,
  invoiceId: string,
  { draft, ...extra }: Extra = {},
): Promise<{ success: boolean; note: string | null }> {
  const api = webCaller(acc).integrations;
  const action = draft ? "draft" : "send";
  if (provider === "billy") {
    return api.exportInvoiceToBilly({ invoiceId, action, ...extra });
  }
  if (provider === "dinero") {
    return api.exportInvoiceToDinero({ invoiceId, action, ...extra });
  }
  return api.exportInvoiceToEconomic({
    invoiceId,
    autoBook: !draft,
    ...extra,
  });
}

const CREATE: Record<Provider, RegExp> = {
  billy: /^\/invoices$/,
  dinero: /\/(invoices|sales\/creditnotes)$/,
  economic: /^\/invoices\/drafts$/,
};
const isCreate = (r: FakeRequest) =>
  r.method === "POST" && CREATE[r.provider].test(r.path);

/** The bodies that created an invoice or credit note at the provider. */
function created(provider: Provider): Row[] {
  return fakes
    .writes(provider)
    .filter(isCreate)
    .map((r) => (provider === "billy" ? (r.body.invoice as Row) : r.body));
}

const booked = (provider: Provider) =>
  fakes
    .writes(provider)
    .filter((r) =>
      provider === "billy"
        ? r.method === "PUT" && r.path.startsWith("/invoices/")
        : provider === "dinero"
          ? r.path.endsWith("/book")
          : r.path === "/invoices/booked",
    );

/** The drafts and booked documents the provider has now. */
function stored(provider: Provider): Row[] {
  if (provider === "billy") return fakes.billy.invoices;
  if (provider === "dinero") {
    return [...fakes.dinero.invoices, ...fakes.dinero.creditNotes];
  }
  return [...fakes.economic.drafts, ...fakes.economic.booked];
}

const link = async (id: string) => {
  const row = await db.query.invoices.findFirst({ where: eq(invoices.id, id) });
  return {
    billy: row?.billyInvoiceId ?? null,
    dinero: row?.dineroInvoiceGuid ?? null,
    economic: row?.economicDraftInvoiceNumber ?? null,
  };
};

const lines = (body: Row) => (body.lines ?? body.productLines) as Row[];
const ERROR = { code: "BAD_REQUEST" };
const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => {
      throw new Error("the export should have been refused");
    },
    (error) => error as { code?: string; message: string },
  );

/** What the user picked in the settings, per situation. */
const CHOICES: NonNullable<SeedOptions["choices"]> = {
  billy: {
    eu_services: { id: "service", vatCode: "tax-eu-service" },
    eu_goods: { id: "goods", vatCode: "tax-eu-goods" },
    domestic_reverse_charge: { id: "rc", vatCode: "tax-domestic-rc" },
    export_services: { id: "service", vatCode: "tax-world" },
    export_goods: { id: "goods", vatCode: "tax-world" },
    zero_rate: { id: "none", vatCode: "tax-none" },
    not_registered: { id: "none", vatCode: "tax-none" },
  },
  dinero: { zero_rate: { id: "1400", vatCode: null } },
  economic: {
    eu_services: { id: "2|10", vatCode: "UY0" },
    eu_goods: { id: "2|20", vatCode: "UEUV" },
    domestic_reverse_charge: { id: "5|10", vatCode: "OBPS" },
    export_services: { id: "3|10", vatCode: "Abr" },
    export_goods: { id: "3|20", vatCode: "Abr" },
    zero_rate: { id: "4|10", vatCode: null },
    not_registered: { id: "4|10", vatCode: null },
  },
};
const GERMANY = { country: "Tyskland", cvrNumber: "DE 123456789" };
const NORWAY = { country: "Norge", cvrNumber: "987654321" };
const REVERSE = { vatTreatment: "reverse_charge" } as const;
const EXPORT = { vatTreatment: "export" } as const;

/** Situation, invoice, and the product/account/zone each system must get. */
const CASES: [
  string,
  SeedOptions,
  { billy: string; dinero: number; economic: [number, string]; vat: number },
][] = [
  [
    "services in the EU",
    { ...REVERSE, ...GERMANY, supplyType: "services" },
    { billy: "service", dinero: 1200, economic: [2, "10"], vat: 0 },
  ],
  [
    "goods in the EU",
    { ...REVERSE, ...GERMANY, supplyType: "goods" },
    { billy: "goods", dinero: 1100, economic: [2, "20"], vat: 0 },
  ],
  [
    "reverse charge in Denmark",
    { ...REVERSE, country: "Danmark" },
    { billy: "rc", dinero: 1300, economic: [5, "10"], vat: 0 },
  ],
  [
    "services outside the EU",
    { ...EXPORT, ...NORWAY, supplyType: "services" },
    { billy: "service", dinero: 1260, economic: [3, "10"], vat: 0 },
  ],
  [
    "goods outside the EU",
    { ...EXPORT, ...NORWAY, supplyType: "goods" },
    { billy: "goods", dinero: 1255, economic: [3, "20"], vat: 0 },
  ],
  [
    "0 % by a VAT registered seller",
    { vatRate: "0.00" },
    { billy: "none", dinero: 1400, economic: [4, "10"], vat: 0 },
  ],
  [
    "a rate of 12 %",
    { vatRate: "12.00" },
    { billy: "twelve", dinero: 1500, economic: [6, "10"], vat: 444 },
  ],
];

/** The credit note web makes: a full credit of a sent invoice. */
const credit = ({ acc, invoice }: Seeded) =>
  webCaller(acc).invoices.createCreditNote({ invoiceId: invoice.id });

/** Where a document is booked: Billy's VAT rates, Dinero's accounts, e-conomic's zone and products. */
function places(provider: Provider, document: Row): unknown[] {
  const of = (rows: unknown, key: string) =>
    (rows as Row[]).map((line) => line[key]);
  const all =
    provider === "billy"
      ? of(document.lines, "taxRateId")
      : provider === "dinero"
        ? of(document.ProductLines, "AccountNumber")
        : [
            ((document.recipient as Row).vatZone as Row).vatZoneNumber,
            ...of(of(document.lines, "product"), "productNumber"),
          ];
  return [...new Set(all)];
}

/** A seller without VAT whose accounting system adds 25 % everywhere. */
async function seedWrongVat() {
  delete fakes.economic.groups[1][4];
  return seedInvoice(fakes, { vatRegistered: false });
}

describe.skipIf(!enabled)("export with other VAT and credit notes", () => {
  beforeEach(() => {
    fakes = new AccountingFakes();
    vi.stubGlobal("fetch", vi.fn(fakes.fetch));
    for (const level of ["log", "warn", "error"] as const) {
      vi.spyOn(console, level).mockImplementation(() => {});
    }
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe.each(PROVIDERS)("%s", (provider) => {
    describe.each(CASES)("%s", (_name, options, expected) => {
      it.each([true, false])(
        "is booked in its own place (client linked: %s)",
        async (linked) => {
          const seeded = await seedInvoice(fakes, {
            ...options,
            linked,
            choices: CHOICES,
          });
          await send(seeded, provider, seeded.invoice.id);

          const [body, ...more] = created(provider);
          expect(more).toEqual([]);
          if (provider === "billy") {
            // Prepaid hours keep their product when it has the same VAT.
            const card =
              expected.billy === "service" || options.vatTreatment === "export"
                ? "card"
                : expected.billy;
            expect(lines(body).map((l) => l.productId)).toEqual([
              expected.billy,
              card,
              expected.billy,
              expected.billy,
            ]);
            expect(body).toMatchObject({ type: "invoice", taxMode: "excl" });
          }
          if (provider === "dinero") {
            for (const line of lines(body)) {
              expect(line.accountNumber).toBe(expected.dinero);
              expect(line.productGuid).toBeUndefined();
            }
          }
          if (provider === "economic") {
            const [zone, productNumber] = expected.economic;
            expect(body.recipient).toMatchObject({
              vatZone: { vatZoneNumber: zone },
            });
            for (const line of lines(body)) {
              expect(line.product).toEqual({ productNumber });
            }
          }
          const [document] = stored(provider);
          expect(document.tax ?? document.TotalVat ?? document.vatAmount).toBe(
            expected.vat,
          );
          expect(booked(provider)).toHaveLength(1);
          expect((await link(seeded.invoice.id))[provider]).not.toBeNull();
        },
      );
    });

    it("sends a seller without VAT to the place without VAT", async () => {
      const seeded = await seedInvoice(fakes, {
        vatRegistered: false,
        choices: CHOICES,
      });
      if (provider === "dinero") {
        // The user's sales account has no VAT, as in a business without VAT.
        fakes.dinero.accounts[0].VatCode = "none";
      }
      await send(seeded, provider, seeded.invoice.id);
      expect(booked(provider)).toHaveLength(1);
      const [document] = stored(provider);
      expect(document.tax ?? document.TotalVat ?? document.vatAmount).toBe(0);
    });

    it("asks for the place once when it is not certain, and creates nothing", async () => {
      const seeded = await seedInvoice(fakes, {
        vatRate: "0.00",
        linked: false,
      });
      const error = await failure(send(seeded, provider, seeded.invoice.id));
      expect(error).toMatchObject(ERROR);
      expect(error.message).toContain("Andet salg med 0 % moms");
      expect(fakes.writes(provider)).toEqual([]);
    });

    it("asks again when the chosen place no longer has the same VAT", async () => {
      const seeded = await seedInvoice(fakes, {
        vatRate: "0.00",
        choices: {
          [provider]: {
            zero_rate: { ...CHOICES[provider].zero_rate, vatCode: "gammel" },
          },
        },
      });
      expect(
        await failure(send(seeded, provider, seeded.invoice.id)),
      ).toMatchObject(ERROR);
      expect(created(provider)).toEqual([]);
    });

    it("asks whether a foreign sale is services or goods, and remembers it", async () => {
      const seeded = await seedInvoice(fakes, {
        ...REVERSE,
        ...GERMANY,
        choices: CHOICES,
      });
      const error = await failure(send(seeded, provider, seeded.invoice.id));
      expect(error.message).toContain("ydelser eller varer");
      expect(fakes.writes(provider)).toEqual([]);

      await send(seeded, provider, seeded.invoice.id, { supplyType: "goods" });
      const row = await db.query.invoices.findFirst({
        where: eq(invoices.id, seeded.invoice.id),
      });
      expect(row?.vatSupplyType).toBe("goods");
    });

    it.each([
      ["no country", { ...REVERSE, country: "" }, "land mangler"],
      [
        "a VAT number from another country",
        { ...REVERSE, country: "Tyskland", cvrNumber: "SE123456789001" },
        "momsnummer",
      ],
      ["export to an EU country", { ...EXPORT, ...GERMANY }, "EU-land"],
    ] as const)(
      "explains what to correct: %s",
      async (_name, options, text) => {
        const seeded = await seedInvoice(fakes, {
          ...options,
          supplyType: "services",
          choices: CHOICES,
        });
        const error = await failure(send(seeded, provider, seeded.invoice.id));
        expect(error).toMatchObject(ERROR);
        expect(error.message).toContain(text);
        expect(fakes.writes(provider)).toEqual([]);
      },
    );

    it("deletes the draft when the system calculated another VAT, and can retry", async () => {
      const seeded = await seedWrongVat();
      const error = await failure(send(seeded, provider, seeded.invoice.id));
      expect(error).toMatchObject(ERROR);
      expect(error.message).toContain("moms 925,00 i stedet for 0,00");
      expect(stored(provider)).toEqual([]);
      expect(booked(provider)).toEqual([]);
      expect((await link(seeded.invoice.id))[provider]).toBeNull();

      // The user corrects the setup; the same invoice can now be exported.
      if (provider === "billy") {
        fakes.billy.products[0].salesTaxRulesetId = "none";
        fakes.billy.products[1].salesTaxRulesetId = "none";
      }
      fakes.dinero.accounts[0].VatCode = "none";
      fakes.economic.groups[1][1] = null;
      await send(seeded, provider, seeded.invoice.id);
      expect(stored(provider)).toHaveLength(1);
      expect(booked(provider)).toHaveLength(1);
    });

    it("keeps the link and says so when the wrong draft cannot be deleted", async () => {
      const seeded = await seedWrongVat();
      fakes.intercept = (r) =>
        r.method === "DELETE" ? new Response("{}", { status: 400 }) : undefined;
      const error = await failure(send(seeded, provider, seeded.invoice.id));
      expect(error.message).toContain("kladden ligger stadig");
      expect((await link(seeded.invoice.id))[provider]).not.toBeNull();
      expect(booked(provider)).toEqual([]);
    });

    it("does not book a draft it could not read back", async () => {
      const seeded = await seedInvoice(fakes);
      fakes.intercept = (r) =>
        r.method === "GET" && fakes.writes(provider).some(isCreate)
          ? new Response("{}", { status: 400 })
          : undefined;
      const error = await failure(send(seeded, provider, seeded.invoice.id));
      expect(error.message).toContain("kunne ikke læse beløbene");
      expect((await link(seeded.invoice.id))[provider]).not.toBeNull();
      expect(booked(provider)).toEqual([]);
    });

    describe("credit note", () => {
      it.each([
        ["25 %", {}],
        ["services in the EU", { ...CASES[0][1], choices: CHOICES }],
        ["euro", { currency: "EUR" }],
      ] as [string, SeedOptions][])(
        "credits the exported invoice: %s",
        async (_name, options) => {
          const seeded = await seedInvoice(fakes, options);
          await send(seeded, provider, seeded.invoice.id);
          const [invoice] = stored(provider);
          const note = await credit(seeded);
          fakes.requests = [];
          await send(seeded, provider, note.id);

          const [body, ...more] = created(provider);
          expect(more).toEqual([]);
          if (provider === "billy") {
            expect(body).toMatchObject({
              type: "creditNote",
              creditedInvoiceId: invoice.id,
              taxMode: "excl",
            });
            expect(body.exchangeRate).toBe(options.currency ? 7.5 : undefined);
            expect(
              lines(body).map((l) => [l.productId, l.quantity, l.unitPrice]),
            ).toEqual([
              ["service", 2, 500],
              ["card", 1, 800],
              ["service", 1, 2000],
              ["service", 1, -100],
            ]);
          }
          if (provider === "dinero") {
            expect(fakes.writes("dinero").find(isCreate)?.path).toMatch(
              /\/sales\/creditnotes$/,
            );
            expect(body.creditNoteFor).toBe(invoice.Guid);
            expect(body.paymentConditionType).toBeUndefined();
            expect(
              lines(body).map((l) => [l.quantity, l.baseAmountValue]),
            ).toEqual([
              [2, 500],
              [1, 800],
              [1, 2000],
              [1, -100],
            ]);
          }
          if (provider === "economic") {
            expect(
              lines(body).map((l) => [l.quantity, l.unitNetPrice]),
            ).toEqual([
              [-2, 500],
              [-1, 800],
              [-1, 2000],
              [1, 100],
            ]);
            expect(body.exchangeRate).toBe(options.currency ? 746 : undefined);
            expect((body.notes as Row).textLine1).toContain(
              seeded.invoice.invoiceNumber,
            );
          }
          expect(booked(provider)).toHaveLength(1);
          // Together they leave nothing in the books.
          const net = (d: Row) =>
            Number(d.amount ?? d.TotalExclVat ?? d.netAmount);
          const all = stored(provider);
          expect(all).toHaveLength(2);
          expect(Math.abs(net(all[1]))).toBe(3700);
        },
      );

      const correctClient = (seeded: Seeded, to: Partial<Row>) =>
        db.update(clients).set(to).where(eq(clients.id, seeded.client.id));

      /** Something changed after the invoice was booked. */
      const CHANGES: [
        string,
        SeedOptions,
        (seeded: Seeded) => Promise<unknown>,
        Extra?,
      ][] = [
        [
          "the client was corrected from Germany to Denmark",
          CASES[0][1],
          (s) =>
            correctClient(s, { country: "Danmark", cvrNumber: "12345678" }),
        ],
        [
          "the client was corrected from Denmark to Germany",
          CASES[2][1],
          (s) => correctClient(s, GERMANY),
          { supplyType: "services" },
        ],
        [
          "services or goods is answered differently",
          CASES[0][1],
          async () => {},
          { supplyType: "goods" },
        ],
        [
          "the choice in the settings was changed",
          { vatRate: "0.00" },
          (s) =>
            db
              .update(users)
              .set({
                accountingVatChoices: {
                  billy: {
                    zero_rate: { id: "rc", vatCode: "tax-domestic-rc" },
                  },
                  dinero: { zero_rate: { id: "1450", vatCode: null } },
                  economic: { zero_rate: { id: "3|20", vatCode: "Abr" } },
                },
              })
              .where(eq(users.id, s.acc.userId)),
        ],
      ];
      it.each(CHANGES)(
        "is booked where the invoice was, although %s",
        async (_name, options, change, extra) => {
          const seeded = await seedInvoice(fakes, {
            ...options,
            choices: CHOICES,
          });
          await send(seeded, provider, seeded.invoice.id);
          const contacts = structuredClone([
            fakes.billy.contacts,
            fakes.dinero.contacts,
          ]);
          const note = await credit(seeded);
          await change(seeded);
          await send(seeded, provider, note.id, extra);

          const [invoice, creditNote] = stored(provider);
          expect(places(provider, creditNote)).toEqual(
            places(provider, invoice),
          );
          expect(booked(provider)).toHaveLength(2);
          // Moving the contact would change what the invoice was booked as.
          expect([fakes.billy.contacts, fakes.dinero.contacts]).toEqual(
            contacts,
          );
        },
      );

      it("is refused when the invoice was booked in several places", async () => {
        const seeded = await seedInvoice(fakes, {
          ...CASES[0][1],
          choices: CHOICES,
        });
        await send(seeded, provider, seeded.invoice.id);
        const [invoice] = stored(provider);
        const line = ((invoice.lines ?? invoice.ProductLines) as Row[])[0];
        // Edited by hand in the accounting system before it was booked.
        Object.assign(line, {
          ...(provider === "billy" && { taxRateId: "tax-domestic-rc" }),
          ...(provider === "dinero" && { AccountNumber: 1300 }),
          ...(provider === "economic" && { product: { productNumber: "20" } }),
        });
        const note = await credit(seeded);
        const error = await failure(send(seeded, provider, note.id));
        expect(error).toMatchObject(ERROR);
        expect(error.message).toContain("samme sted i momsregnskabet");
        expect(created(provider)).toHaveLength(1);
      });

      describe("on an ordinary 25 % invoice, after the settings changed", () => {
        /** The product (Billy, e-conomic) or account (Dinero) of each line. */
        const linePlaces = (body: Row) =>
          lines(body).map(
            (l) =>
              l.productId ??
              l.accountNumber ??
              (l.product as Row | undefined)?.productNumber,
          );
        const TODAY = { billy: "new", dinero: 1010, economic: "30" }[provider];
        const BEFORE = { billy: "service", dinero: 1000, economic: "10" }[
          provider
        ];
        const ONE_PLACE: SeedOptions = {
          lines: [
            [2, 500],
            [1, 800],
          ],
        };

        const changeDefaults = async (seeded: Seeded) => {
          fakes.billy.products.push(
            { id: "new", name: "Ny", salesTaxRulesetId: "services" },
            { id: "new-card", name: "Nyt", salesTaxRulesetId: "services" },
          );
          fakes.dinero.accounts.push({
            ...fakes.dinero.accounts[0],
            AccountNumber: 1010,
            IsDefaultSalesAccount: false,
          });
          fakes.economic.products.push({
            productNumber: "30",
            name: "Ny",
            group: 1,
          });
          await db
            .update(users)
            .set({
              billyDefaultProductId: "new",
              billyKlippekortProductId: "new-card",
              dineroDefaultAccountNumber: 1010,
              economicDefaultProductNumber: "30",
            })
            .where(eq(users.id, seeded.acc.userId));
        };

        let exportNote: string | null;
        const LIKE_INVOICE = /samme vare eller konto som fakturaen/;
        const BY_SETTINGS = /kunne ikke lægges samme sted som på fakturaen/;

        /** The invoice is booked, the defaults change, then the credit note. */
        const creditAfter = async (
          options: SeedOptions,
          change: (seeded: Seeded, noteId: string) => unknown = () => {},
          extra?: Extra,
        ) => {
          const seeded = await seedInvoice(fakes, options);
          await send(seeded, provider, seeded.invoice.id);
          const note = await credit(seeded);
          await changeDefaults(seeded);
          await change(seeded, note.id);
          fakes.requests = [];
          exportNote = (await send(seeded, provider, note.id, extra)).note;
          expect(booked(provider)).toHaveLength(1);
          return created(provider)[0];
        };

        it("is booked in the invoice's one place", async () => {
          const body = await creditAfter(ONE_PLACE);
          expect(linePlaces(body)).toEqual([BEFORE, BEFORE]);
          expect(exportNote).toMatch(LIKE_INVOICE);
          expect(exportNote).not.toMatch(BY_SETTINGS);
          // The product in the settings can belong to the new account.
          if (provider === "dinero") {
            expect(lines(body).map((l) => l.productGuid)).toEqual([
              undefined,
              undefined,
            ]);
          }
        });

        it("says that a product or account chosen in the export is not used", async () => {
          const chosen =
            provider === "billy"
              ? { productId: "new" }
              : provider === "dinero"
                ? { accountNumber: 1010 }
                : { productNumber: "30" };
          const body = await creditAfter(ONE_PLACE, () => {}, chosen);
          expect(linePlaces(body)).toEqual([BEFORE, BEFORE]);
          expect(exportNote).toMatch(LIKE_INVOICE);
        });

        it("says nothing when the settings are still the invoice's place", async () => {
          const body = await creditAfter(ONE_PLACE, (seeded) =>
            db
              .update(users)
              .set({
                billyDefaultProductId: "service",
                dineroDefaultAccountNumber: 1000,
                economicDefaultProductNumber: "10",
              })
              .where(eq(users.id, seeded.acc.userId)),
          );
          expect(linePlaces(body)).toEqual([BEFORE, BEFORE]);
          expect(exportNote).toBeNull();
        });

        /** Gives the booked invoice's second line another place. */
        const splitInvoice = () => {
          const [invoice] = stored(provider);
          const second = ((invoice.lines ?? invoice.ProductLines) as Row[])[1];
          Object.assign(second, {
            ...(provider === "billy" && { productId: "card" }),
            ...(provider === "dinero" && { AccountNumber: 1020 }),
            ...(provider === "economic" && {
              product: { productNumber: "20" },
            }),
          });
          fakes.dinero.accounts.push({
            ...fakes.dinero.accounts[0],
            AccountNumber: 1020,
            IsDefaultSalesAccount: false,
          });
        };
        const SECOND = { billy: "card", dinero: 1020, economic: "20" }[
          provider
        ];

        it("divides the lines as on an invoice with several places", async () => {
          const body = await creditAfter({}, splitInvoice);
          expect(linePlaces(body)).toEqual([BEFORE, SECOND, BEFORE, BEFORE]);
        });

        it("uses the settings for a line the invoice does not have", async () => {
          const body = await creditAfter({}, async (_seeded, noteId) => {
            splitInvoice();
            await db
              .delete(invoiceLines)
              .where(eq(invoiceLines.invoiceId, noteId));
            await db.insert(invoiceLines).values({
              invoiceId: noteId,
              description: "Nedslag",
              quantity: "1",
              unitPrice: "-1000",
              amount: "-1000",
              sortOrder: 0,
            });
            await db
              .update(invoices)
              .set({ amount: "-1000" })
              .where(eq(invoices.id, noteId));
          });
          expect(linePlaces(body)).toEqual([TODAY]);
          expect(exportNote).toMatch(BY_SETTINGS);
          expect(exportNote).not.toMatch(LIKE_INVOICE);
        });

        it.each([
          [
            "is gone",
            () => {
              fakes.billy.products[0].isArchived = true;
              fakes.dinero.accounts[0].IsHidden = true;
              fakes.economic.products.shift();
            },
          ],
          [
            "now has other VAT",
            () => {
              fakes.billy.products[0].salesTaxRulesetId = "none";
              fakes.dinero.accounts[0].VatCode = "none";
              fakes.economic.products[0].group = 3;
              fakes.economic.groups[3] = { 1: null };
            },
          ],
        ])(
          "uses the settings when the invoice's place %s",
          async (_name, change) => {
            const body = await creditAfter(ONE_PLACE, change);
            expect(linePlaces(body)).toEqual([TODAY, TODAY]);
            expect(exportNote).toMatch(BY_SETTINGS);
          },
        );

        it("uses the settings without a link to the invoice", async () => {
          const body = await creditAfter(
            ONE_PLACE,
            () => {
              fakes.billy.invoices = [];
              fakes.deleteDineroInvoices();
              fakes.economic.booked = [];
            },
            { allowUnlinkedCreditNote: true },
          );
          expect(linePlaces(body)).toEqual([TODAY, TODAY]);
          expect(exportNote).toBeNull();
        });

        if (provider === "economic") {
          it("uses the settings when the invoice's product is barred", async () => {
            const body = await creditAfter(ONE_PLACE, () => {
              Object.assign(fakes.economic.products[0], { barred: true });
            });
            expect(linePlaces(body)).toEqual([TODAY, TODAY]);
          });

          it("keeps the invoice's VAT zone when the customer has a new one", async () => {
            const body = await creditAfter(ONE_PLACE, () => {
              fakes.economic.customers[0].vatZone = { vatZoneNumber: 2 };
            });
            expect(body.recipient).toMatchObject({
              vatZone: { vatZoneNumber: 1 },
            });
            expect(linePlaces(body)).toEqual([BEFORE, BEFORE]);
          });

          it("uses the customer's zone when a product has no VAT in the invoice's", async () => {
            const body = await creditAfter(ONE_PLACE, () => {
              fakes.economic.customers[0].vatZone = { vatZoneNumber: 7 };
              fakes.economic.zones.push("Ny");
              // Both products give 25 % in the new zone, none in the old.
              fakes.economic.groups[1] = { 7: fakes.economic.groups[1][1] };
            });
            expect(body.recipient).toMatchObject({
              vatZone: { vatZoneNumber: 7 },
            });
            expect(linePlaces(body)).toEqual([TODAY, TODAY]);
            expect(exportNote).toMatch(BY_SETTINGS);
          });
        }
      });

      const missing = async (seeded: Seeded) => {
        await db
          .update(invoices)
          .set({ vatSupplyType: null })
          .where(eq(invoices.id, seeded.invoice.id));
        await correctClient(seeded, { country: "Tyskland", cvrNumber: null });
      };

      it("asks nothing that the booked invoice already answers", async () => {
        const seeded = await seedInvoice(fakes, {
          ...CASES[0][1],
          choices: CHOICES,
        });
        await send(seeded, provider, seeded.invoice.id);
        const note = await credit(seeded);
        await db
          .update(invoices)
          .set({ vatSupplyType: null })
          .where(eq(invoices.id, note.id));
        await missing(seeded);
        await send(seeded, provider, note.id);
        const [invoice, creditNote] = stored(provider);
        expect(places(provider, creditNote)).toEqual(places(provider, invoice));
        expect(booked(provider)).toHaveLength(2);
      });

      it("asks after all when the invoice is gone from the system", async () => {
        const seeded = await seedInvoice(fakes, {
          ...CASES[0][1],
          choices: CHOICES,
        });
        await send(seeded, provider, seeded.invoice.id);
        const note = await credit(seeded);
        await db
          .update(invoices)
          .set({ vatSupplyType: null })
          .where(eq(invoices.id, note.id));
        await missing(seeded);
        fakes.billy.invoices = [];
        fakes.deleteDineroInvoices();
        fakes.economic.booked = [];
        fakes.requests = [];
        const error = await failure(
          send(seeded, provider, note.id, { allowUnlinkedCreditNote: true }),
        );
        expect(error).toMatchObject(ERROR);
        expect(error.message).toContain("ydelser eller varer");
        expect(fakes.writes(provider)).toEqual([]);
      });

      it("combines the time like the invoice", async () => {
        const seeded = await seedInvoice(fakes);
        await send(seeded, provider, seeded.invoice.id, {
          lineType: "combined",
        });
        const note = await credit(seeded);
        await send(seeded, provider, note.id, { lineType: "combined" });
        const [invoiceBody, noteBody] = created(provider);
        expect(lines(noteBody).map((l) => l.description)).toEqual(
          lines(invoiceBody).map((l) => l.description),
        );
      });

      it("credits a part of the invoice", async () => {
        const seeded = await seedInvoice(fakes);
        await send(seeded, provider, seeded.invoice.id);
        const note = await credit(seeded);
        await db
          .delete(invoiceLines)
          .where(eq(invoiceLines.invoiceId, note.id));
        await db.insert(invoiceLines).values({
          invoiceId: note.id,
          description: "Nedslag",
          quantity: "0.5",
          unitPrice: "-333.33",
          amount: "-166.67",
          sortOrder: 0,
        });
        await db
          .update(invoices)
          .set({ amount: "-166.67" })
          .where(eq(invoices.id, note.id));
        await send(seeded, provider, note.id);
        const document = stored(provider)[1];
        expect(
          Math.abs(
            Number(
              document.amount ?? document.TotalExclVat ?? document.netAmount,
            ),
          ),
        ).toBe(166.67);
      });

      it("explains that the invoice is not exported, and can go without the link", async () => {
        const seeded = await seedInvoice(fakes);
        const note = await credit(seeded);
        const error = await failure(send(seeded, provider, note.id));
        expect(error).toMatchObject(ERROR);
        expect(error.message).toContain(seeded.invoice.invoiceNumber);
        expect(fakes.writes(provider)).toEqual([]);

        await send(seeded, provider, note.id, {
          allowUnlinkedCreditNote: true,
        });
        const [body] = created(provider);
        expect(body.creditedInvoiceId ?? body.creditNoteFor).toBeUndefined();
        expect(booked(provider)).toHaveLength(1);
      });

      it("waits until the invoice is booked", async () => {
        const seeded = await seedInvoice(fakes);
        await send(seeded, provider, seeded.invoice.id, { draft: true });
        const note = await credit(seeded);
        const error = await failure(send(seeded, provider, note.id));
        expect(error.message).toContain("stadig en kladde");
        expect(created(provider)).toHaveLength(1);
      });

      it("refuses an invoice that was booked with other VAT", async () => {
        const seeded = await seedInvoice(fakes);
        await send(seeded, provider, seeded.invoice.id);
        const [original] = stored(provider);
        Object.assign(original, {
          tax: 0,
          TotalVat: 0,
          TotalInclVat: 3700,
          vatAmount: 0,
          grossAmount: 3700,
        });
        const note = await credit(seeded);
        const error = await failure(send(seeded, provider, note.id));
        expect(error.message).toContain("moms 0,00 i stedet for 925,00");
        expect(created(provider)).toHaveLength(1);
      });

      it("is created once on a double click", async () => {
        const seeded = await seedInvoice(fakes);
        await send(seeded, provider, seeded.invoice.id);
        const note = await credit(seeded);
        fakes.requests = [];
        const results = await Promise.allSettled([
          send(seeded, provider, note.id),
          send(seeded, provider, note.id),
        ]);
        expect(results.map((r) => r.status).sort()).toEqual([
          "fulfilled",
          "rejected",
        ]);
        await failure(send(seeded, provider, note.id));
        expect(created(provider)).toHaveLength(1);
        expect(stored(provider)).toHaveLength(2);
      });

      it("finds the draft again after a lost answer", async () => {
        const seeded = await seedInvoice(fakes);
        await send(seeded, provider, seeded.invoice.id);
        const note = await credit(seeded);
        fakes.requests = [];
        fakes.intercept = (r, answer) => {
          if (!isCreate(r)) return undefined;
          answer();
          throw new TypeError("fetch failed");
        };
        await send(seeded, provider, note.id).catch(() => undefined);
        expect((await link(note.id))[provider]).toBeNull();

        fakes.intercept = undefined;
        fakes.economic.answers.clear();
        await send(seeded, provider, note.id);
        expect(created(provider)).toHaveLength(1);
        expect(stored(provider)).toHaveLength(2);
        expect(booked(provider)).toHaveLength(1);
      });
    });
  });

  it("corrects a foreign client that TimeTrack created as Danish", async () => {
    const seeded = await seedInvoice(fakes, {
      ...CASES[0][1],
      choices: CHOICES,
    });
    fakes.dinero.contacts[0].Webpage = "kunde.test";
    await send(seeded, "billy", seeded.invoice.id);
    await send(seeded, "dinero", seeded.invoice.id, { draft: true });
    expect(fakes.billy.contacts[0]).toMatchObject({
      countryId: "DE",
      registrationNo: "DE123456789",
    });
    // Dinero replaces the whole contact and wants the number without DE.
    expect(fakes.dinero.contacts[0]).toMatchObject({
      Name: "Kunde ApS",
      Webpage: "kunde.test",
      CountryKey: "DE",
      VatNumber: "123456789",
      UseCvr: false,
    });
  });

  describe.each(["billy", "dinero"] as const)(
    "%s: the VAT number on an existing foreign contact",
    (provider) => {
      const contacts = () => fakes[provider].contacts;
      const setContact = (country: string, number: string) =>
        Object.assign(
          contacts()[0],
          provider === "billy"
            ? { countryId: country, registrationNo: number }
            : { CountryKey: country, VatNumber: number },
        );
      const euSale = () =>
        seedInvoice(fakes, { ...CASES[0][1], choices: CHOICES });

      it.each([
        ["in the same country", "DE", "DE999999999"],
        ["on a contact that is still Danish", "DK", "12345678"],
      ])("stops at another number %s", async (_name, country, number) => {
        const seeded = await euSale();
        setContact(country, number);
        const before = structuredClone(contacts());
        const error = await failure(send(seeded, provider, seeded.invoice.id));
        expect(error).toMatchObject(ERROR);
        expect(error.message).toContain("andet momsnummer");
        expect(fakes.writes(provider)).toEqual([]);
        expect(contacts()).toEqual(before);
      });

      it.each(["DE 123 456 789", "123456789"])(
        "accepts the same number written as %s",
        async (number) => {
          const seeded = await euSale();
          setContact("DE", number);
          await send(seeded, provider, seeded.invoice.id);
          expect(booked(provider)).toHaveLength(1);
        },
      );

      it("leaves the contact alone for a credit note on the booked invoice", async () => {
        const seeded = await euSale();
        await send(seeded, provider, seeded.invoice.id);
        const note = await credit(seeded);
        setContact("DE", "DE999999999");
        const before = structuredClone(contacts());
        await send(seeded, provider, note.id);
        expect(booked(provider)).toHaveLength(2);
        expect(contacts()).toEqual(before);
      });
    },
  );

  it("keeps the number in Dinero when only the country is corrected", async () => {
    const seeded = await seedInvoice(fakes, {
      ...EXPORT,
      country: "Storbritannien",
      cvrNumber: "GB123456789",
      supplyType: "services",
      choices: CHOICES,
    });
    fakes.dinero.contacts[0].VatNumber = "12345678";
    await send(seeded, "dinero", seeded.invoice.id);
    expect(fakes.dinero.contacts[0]).toMatchObject({
      CountryKey: "GB",
      VatNumber: "12345678",
    });
  });

  it("does not overwrite a country the user chose in the system", async () => {
    const seeded = await seedInvoice(fakes, {
      ...CASES[0][1],
      choices: CHOICES,
    });
    fakes.billy.contacts[0].countryId = "SE";
    const error = await failure(send(seeded, "billy", seeded.invoice.id));
    expect(error.message).toContain("andet land");
    expect(fakes.writes("billy")).toEqual([]);
  });

  it("refuses a Billy credit note when the product now gives other VAT", async () => {
    const seeded = await seedInvoice(fakes, {
      ...CASES[0][1],
      choices: CHOICES,
    });
    await send(seeded, "billy", seeded.invoice.id);
    const note = await credit(seeded);
    fakes.billy.contacts[0].countryId = "DK";
    const error = await failure(send(seeded, "billy", note.id));
    expect(error.message).toContain("samme sted i momsregnskabet");
    expect(created("billy")).toHaveLength(1);
  });

  it("keeps an ordinary draft when Billy leaves out the type", async () => {
    const seeded = await seedInvoice(fakes);
    fakes.intercept = async (r, answer) => {
      if (r.method !== "GET" || !/^\/invoices\/./.test(r.path))
        return undefined;
      const { invoice } = await answer().json();
      return Response.json({ invoice: { ...invoice, type: undefined } });
    };
    await send(seeded, "billy", seeded.invoice.id);
    expect(stored("billy")).toHaveLength(1);
    expect(booked("billy")).toHaveLength(1);
  });

  it("reads an invoice booked in e-conomic again by its number to get its lines", async () => {
    const seeded = await seedInvoice(fakes, {
      ...CASES[1][1],
      choices: CHOICES,
    });
    await send(seeded, "economic", seeded.invoice.id, { draft: true });
    // Booked by the user there: TimeTrack only knows the draft's number, so
    // the invoice is found in the list, which has no lines.
    const [draft] = fakes.economic.drafts.splice(0);
    const number = Number(draft.draftInvoiceNumber) + 500_000_000;
    fakes.economic.booked.push({
      ...draft,
      draftInvoiceNumber: undefined,
      bookedInvoiceNumber: number,
    });
    const note = await credit(seeded);
    fakes.requests = [];
    await send(seeded, "economic", note.id);

    expect(
      fakes.requests.filter(
        (r) => r.method === "GET" && r.path === `/invoices/booked/${number}`,
      ),
    ).toHaveLength(1);
    const [invoice, creditNote] = fakes.economic.booked;
    expect(places("economic", creditNote)).toEqual([2, "20"]);
    expect(places("economic", creditNote)).toEqual(places("economic", invoice));
  });

  it("refuses another VAT number on the e-conomic customer", async () => {
    const seeded = await seedInvoice(fakes, {
      ...CASES[0][1],
      choices: CHOICES,
    });
    fakes.economic.customers[0].vatNumber = "DK12345678";
    const error = await failure(send(seeded, "economic", seeded.invoice.id));
    expect(error.message).toContain("EU-momsnummer mangler i e-conomic");
    expect(fakes.writes("economic")).toEqual([]);
  });

  it("asks for the EU VAT number when the e-conomic customer has none", async () => {
    const seeded = await seedInvoice(fakes, {
      ...CASES[0][1],
      choices: CHOICES,
    });
    fakes.economic.customers[0].vatNumber = undefined;
    const error = await failure(send(seeded, "economic", seeded.invoice.id));
    expect(error.message).toContain("EU-momsnummer mangler i e-conomic");
    expect(fakes.writes("economic")).toEqual([]);
  });

  it("logs a deleted draft", async () => {
    const seeded = await seedWrongVat();
    await failure(send(seeded, "economic", seeded.invoice.id));
    const logs = await db.query.integrationSyncLogs.findMany({
      where: and(
        eq(integrationSyncLogs.organizationId, seeded.acc.orgId as string),
        eq(integrationSyncLogs.operation, "delete_invoice_draft"),
      ),
    });
    expect(logs).toHaveLength(1);
  });
});
