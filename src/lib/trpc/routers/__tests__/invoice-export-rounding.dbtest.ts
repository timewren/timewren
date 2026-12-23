/**
 * The accounting system rounds the VAT differently than the PDF. On an
 * ordinary 25 % invoice a difference of 0.01 does not stop the export, and in
 * Dinero, which rounds every line, half an øre per line does not. What is
 * read later (payment, credit note, a second export) must still fit.
 */
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { invoices, users } from "@/lib/db/schema";
import { webCaller } from "../ext/__tests__/fixture";
import { AccountingFakes, type Row } from "./accounting-fakes";
import { type Seeded, seedInvoice } from "./accounting-seed";

vi.mock("@/lib/cron/log-cron-run", () => ({
  withCronLogging: (_name: string, handler: (req: Request) => unknown) =>
    handler,
}));
const { GET } = await import("@/app/api/cron/invoice-sync/route");

const enabled = process.env.TT_DB_TESTS === "1";
const PROVIDERS = ["billy", "dinero", "economic"] as const;
type Provider = (typeof PROVIDERS)[number];
const NAMES = { billy: "Billy", dinero: "Dinero", economic: "e-conomic" };
/** The largest difference let through on the seeded invoice of four lines. */
const LIMIT = { billy: 0.01, dinero: 0.02, economic: 0.01 };
const kroner = (amount: number) =>
  amount.toLocaleString("da-DK", { minimumFractionDigits: 2 });
let fakes: AccountingFakes;

/** Exports and books. */
function send(
  { acc }: Seeded,
  provider: Provider,
  invoiceId: string,
): Promise<{ success: boolean; note: string | null }> {
  const api = webCaller(acc).integrations;
  if (provider === "billy") {
    return api.exportInvoiceToBilly({ invoiceId, action: "approve" });
  }
  if (provider === "dinero") {
    return api.exportInvoiceToDinero({ invoiceId, action: "book" });
  }
  return api.exportInvoiceToEconomic({ invoiceId, autoBook: true });
}

function stored(provider: Provider): Row[] {
  if (provider === "billy") return fakes.billy.invoices;
  if (provider === "dinero") {
    return [...fakes.dinero.invoices, ...fakes.dinero.creditNotes];
  }
  return [...fakes.economic.drafts, ...fakes.economic.booked];
}
const vatOf = (document: Row) =>
  Number(document.tax ?? document.TotalVat ?? document.vatAmount);

const credit = ({ acc, invoice }: Seeded) =>
  webCaller(acc).invoices.createCreditNote({ invoiceId: invoice.id });

const rowOf = (id: string) =>
  db.query.invoices.findFirst({ where: eq(invoices.id, id) });

/** The customer has paid; `remaining` is what the system still shows open. */
function pay(provider: Provider, remaining: number) {
  const [document] = stored(provider);
  if (provider === "billy") {
    Object.assign(document, { balance: remaining, isPaid: remaining === 0 });
  }
  if (provider === "dinero") {
    document.PaymentStatus =
      remaining > 0 ? "Booked" : remaining < 0 ? "Overpaid" : "Paid";
    fakes.dineroRemaining.set(String(document.Guid), remaining);
  }
  if (provider === "economic") document.remainder = remaining;
}

type Sync = (s: Seeded, p: Provider) => Promise<unknown>;
const SYNCS: [string, Sync][] = [
  [
    "cron",
    async ({ acc }) => {
      await db.update(users).set({ autoSyncInvoices: false });
      await db
        .update(users)
        .set({ autoSyncInvoices: true })
        .where(eq(users.id, acc.userId));
      await (GET as unknown as (r: Request) => Promise<unknown>)(
        new Request("http://localhost/api/cron/invoice-sync"),
      );
    },
  ],
  [
    "manual check",
    ({ acc, invoice }, provider) => {
      const api = webCaller(acc).integrations;
      const input = { invoiceId: invoice.id };
      if (provider === "billy") return api.syncBillyInvoiceStatus(input);
      if (provider === "dinero") return api.syncDineroInvoiceStatus(input);
      return api.syncEconomicInvoiceStatus(input);
    },
  ],
  [
    "batch check",
    ({ acc }) => webCaller(acc).integrations.batchSyncInvoiceStatus(),
  ],
];

/**
 * Ten lines of hours at 650 kr. The PDF says 3,087.50 in VAT; a real Dinero
 * company answered 3,087.54 on 23 December 2026.
 */
const TEN_LINES: [number, number][] = [
  ...Array.from({ length: 8 }, (): [number, number] => [1.85, 650]),
  [2.1, 650],
  [2.1, 650],
];

describe.skipIf(!enabled)("export with a rounding difference", () => {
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
    it.each([
      [0.01, "925,01", "4.625,01"],
      [-0.01, "924,99", "4.624,99"],
    ])(
      "exports an ordinary invoice that is %s off, with a note, and only once",
      async (offset, vat, total) => {
        const seeded = await seedInvoice(fakes);
        fakes.vatOffset = offset;
        const { note } = await send(seeded, provider, seeded.invoice.id);
        const system = NAMES[provider];
        expect(note).toContain(`moms ${vat} i ${system} og 925,00 i `);
        expect(note).toContain(`i alt ${total} i ${system} og 4.625,00 i `);
        expect(stored(provider)).toHaveLength(1);

        await expect(
          send(seeded, provider, seeded.invoice.id),
        ).rejects.toMatchObject({ code: "BAD_REQUEST" });
        expect(stored(provider)).toHaveLength(1);
      },
    );

    it("says nothing when the amounts are the same", async () => {
      const seeded = await seedInvoice(fakes);
      const { note } = await send(seeded, provider, seeded.invoice.id);
      expect(note).toBeNull();
    });

    it.each([1, -1])(
      "stops 0.01 above the limit and deletes the draft (%s)",
      async (sign) => {
        const seeded = await seedInvoice(fakes);
        fakes.vatOffset = sign * (LIMIT[provider] + 0.01);
        await expect(
          send(seeded, provider, seeded.invoice.id),
        ).rejects.toMatchObject({
          code: "BAD_REQUEST",
          message: expect.stringContaining("i stedet for 925,00"),
        });
        expect(stored(provider)).toEqual([]);
      },
    );

    it("keeps the exact check for another rate", async () => {
      const seeded = await seedInvoice(fakes, { vatRate: "12.00" });
      if (provider === "economic") {
        await db
          .update(users)
          .set({
            accountingVatChoices: {
              economic: { rate_12: { id: "6|10", vatCode: "U12" } },
            },
          })
          .where(eq(users.id, seeded.acc.userId));
      }
      fakes.vatOffset = 0.01;
      await expect(
        send(seeded, provider, seeded.invoice.id),
      ).rejects.toMatchObject({
        message: expect.stringContaining("moms 444,01 i stedet for 444,00"),
      });
      expect(stored(provider)).toEqual([]);
    });

    it("credits an invoice booked 0.01 off with the booked amounts", async () => {
      const seeded = await seedInvoice(fakes);
      fakes.vatOffset = 0.01;
      await send(seeded, provider, seeded.invoice.id);
      const note = await credit(seeded);
      const result = await send(seeded, provider, note.id);
      expect(result.note).toContain("925,01");
      const [invoice, creditNote] = stored(provider);
      expect(Math.abs(vatOf(creditNote))).toBe(vatOf(invoice));
    });

    it("stops a credit note that would leave 0.01 in the books", async () => {
      const seeded = await seedInvoice(fakes);
      fakes.vatOffset = 0.01;
      await send(seeded, provider, seeded.invoice.id);
      const note = await credit(seeded);
      fakes.vatOffset = 0;
      await expect(send(seeded, provider, note.id)).rejects.toMatchObject({
        message: expect.stringContaining("bogførte faktura"),
      });
      expect(stored(provider)).toHaveLength(1);
    });

    it("keeps the exact check for the credit note of an exact invoice", async () => {
      const seeded = await seedInvoice(fakes);
      await send(seeded, provider, seeded.invoice.id);
      const note = await credit(seeded);
      fakes.vatOffset = 0.01;
      await expect(send(seeded, provider, note.id)).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
      expect(stored(provider)).toHaveLength(1);
    });

    it("refuses to credit an invoice booked further off", async () => {
      const wrong = 925.01 + LIMIT[provider];
      const seeded = await seedInvoice(fakes);
      await send(seeded, provider, seeded.invoice.id);
      const [document] = stored(provider);
      for (const key of ["tax", "TotalVat", "vatAmount"]) {
        if (key in document) document[key] = wrong;
      }
      const note = await credit(seeded);
      await expect(send(seeded, provider, note.id)).rejects.toMatchObject({
        message: expect.stringContaining(
          `moms ${kroner(wrong)} i stedet for 925,00`,
        ),
      });
    });

    describe.each(SYNCS)("payment: %s", (_name, sync) => {
      it.each([
        // [booked off, still open there, paid?]
        [0.01, 0.01, true],
        [-0.01, -0.01, true],
        [0.01, 0, true],
        [0.01, 0.02, false],
        [0.01, 4625.01, false],
        [0, 0.01, false],
      ])(
        "booked %s off with %s open: paid %s",
        async (offset, remaining, paid) => {
          const seeded = await seedInvoice(fakes);
          fakes.vatOffset = offset;
          await send(seeded, provider, seeded.invoice.id);
          pay(provider, remaining);
          await sync(seeded, provider);
          expect((await rowOf(seeded.invoice.id))?.status).toBe(
            paid ? "paid" : "sent",
          );
        },
      );
    });
  });

  describe("Dinero rounds the VAT of every line", () => {
    const sendTen = async () => {
      const seeded = await seedInvoice(fakes, { lines: TEN_LINES });
      return { seeded, ...(await send(seeded, "dinero", seeded.invoice.id)) };
    };

    it("exports ten lines that are 0.04 off, with a note", async () => {
      const { note } = await sendTen();
      expect(note).toContain("moms 3.087,54 i Dinero og 3.087,50 i ");
      expect(fakes.dinero.invoices).toMatchObject([
        { Status: "Booked", TotalExclVat: 12350, TotalVat: 3087.54 },
      ]);
    });

    it.each([
      [0.01, true],
      [0.02, false],
    ])(
      "lets ten lines be 0.05 off, not 0.06 (%s more)",
      async (more, exported) => {
        const seeded = await seedInvoice(fakes, { lines: TEN_LINES });
        fakes.vatOffset = more;
        const result = await send(seeded, "dinero", seeded.invoice.id).then(
          () => true,
          () => false,
        );
        expect(result).toBe(exported);
        expect(fakes.dinero.invoices).toHaveLength(exported ? 1 : 0);
      },
    );

    it("does not let the net amount be more than 0.01 off", async () => {
      const seeded = await seedInvoice(fakes, { lines: TEN_LINES });
      fakes.intercept = async (r, answer) => {
        if (r.method !== "GET" || !/\/invoices\/[^/]+$/.test(r.path)) return;
        const read = (await answer().json()) as Row;
        return Response.json({
          ...read,
          TotalExclVat: 12350.02,
          TotalVat: 3087.5,
          TotalInclVat: 15437.52,
        });
      };
      await expect(
        send(seeded, "dinero", seeded.invoice.id),
      ).rejects.toMatchObject({
        message: expect.stringContaining("beløb uden moms 12.350,02"),
      });
      expect(fakes.dinero.invoices).toEqual([]);
    });

    it("credits the whole invoice with the booked amounts", async () => {
      const { seeded } = await sendTen();
      const note = await credit(seeded);
      const result = await send(seeded, "dinero", note.id);
      expect(result.note).toContain("3.087,54");
      expect(fakes.dinero.creditNotes).toMatchObject([
        { Status: "Booked", TotalVat: 3087.54 },
      ]);
    });

    describe.each(SYNCS)("payment: %s", (_name, sync) => {
      it.each([
        // Paid what the PDF says, a little more, and 0.01 less than that.
        [0.04, true],
        [0.03, true],
        [0.05, false],
      ])("booked 0.04 off with %s open: paid %s", async (remaining, paid) => {
        const { seeded } = await sendTen();
        pay("dinero", remaining);
        await sync(seeded, "dinero");
        expect((await rowOf(seeded.invoice.id))?.status).toBe(
          paid ? "paid" : "sent",
        );
      });
    });
  });

  it("does not release the link when Dinero has no payments to show", async () => {
    const seeded = await seedInvoice(fakes);
    fakes.vatOffset = 0.01;
    await send(seeded, "dinero", seeded.invoice.id);
    pay("dinero", 0.01);
    fakes.intercept = (r) =>
      r.path.endsWith("/payments")
        ? new Response("{}", { status: 404 })
        : undefined;
    await SYNCS[0][1](seeded, "dinero");
    expect(await rowOf(seeded.invoice.id)).toMatchObject({
      status: "sent",
      dineroInvoiceGuid: expect.any(String),
    });
  });

  it("recognises an e-conomic invoice without a reference that is 0.01 off", async () => {
    const seeded = await seedInvoice(fakes);
    await send(seeded, "economic", seeded.invoice.id);
    const [document] = fakes.economic.booked;
    Object.assign(document, {
      references: undefined,
      netAmount: 3700.01,
      remainder: 0,
    });
    await SYNCS[1][1](seeded, "economic");
    expect((await rowOf(seeded.invoice.id))?.status).toBe("paid");
  });
});
