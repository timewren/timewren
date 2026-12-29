/**
 * What the exports met in real test companies at Billy, Dinero and e-conomic
 * on 23 December 2026 (docs/integrations/accounting-vat.md): fields left out
 * unless they are asked for, refused contacts, lines in another order, and
 * drafts that could not be booked.
 */
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { clients, invoices, users } from "@/lib/db/schema";
import { BaseIntegration } from "@/lib/integrations/base";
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
const NAMES = { billy: "Billy", dinero: "Dinero", economic: "e-conomic" };
let fakes: AccountingFakes;

function send(
  { acc, invoice }: Seeded,
  provider: Provider,
  book = true,
): Promise<{ success: boolean }> {
  const api = webCaller(acc).integrations;
  const input = { invoiceId: invoice.id };
  if (provider === "billy") {
    return api.exportInvoiceToBilly({
      ...input,
      action: book ? "approve" : "draft",
    });
  }
  if (provider === "dinero") {
    return api.exportInvoiceToDinero({
      ...input,
      action: book ? "book" : "draft",
    });
  }
  return api.exportInvoiceToEconomic({ ...input, autoBook: book });
}

const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => {
      throw new Error("the export should have been refused");
    },
    (error) => error as { code?: string; message: string },
  );

const isBooking = (r: FakeRequest) =>
  r.provider === "billy"
    ? r.method === "PUT" && r.path.startsWith("/invoices/")
    : r.method === "POST" && /\/book(ed)?$/.test(r.path);

/** e-conomic's answer when the invoice date is in no open accounting year. */
const NO_ACCOUNTING_YEAR = {
  message: "Validation failed. 1 error found.",
  errorCode: "E04300",
  httpStatusCode: 400,
  errors: {
    date: {
      errors: [
        {
          propertyName: "date",
          errorMessage: "Accounting Year not found",
          errorCode: "E04041",
          inputValue: "2026-11-02",
        },
      ],
    },
  },
};

/** What something in between may answer after the draft was booked. */
const REPLACED: [string, () => Response][] = [
  ["an empty 404", () => new Response(null, { status: 404 })],
  [
    "a web page with 403",
    () =>
      new Response("<html><title>403 Forbidden</title></html>", {
        status: 403,
        headers: { "content-type": "text/html" },
      }),
  ],
  [
    "a 401 in a gateway's words",
    () => Response.json({ message: "Unauthorized" }, { status: 401 }),
  ],
  ["a 429 without an explanation", () => Response.json({}, { status: 429 })],
];

const GERMANY = { country: "Tyskland", cvrNumber: "DE 123456789" };

describe.skipIf(!enabled)("what the real accounting systems answered", () => {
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

  it("offers Dinero's visible sales accounts as default account", async () => {
    const { acc } = await seedInvoice(fakes);
    fakes.dinero.accounts[1].IsHidden = true;
    fakes.dinero.accounts.push({
      AccountNumber: 2000,
      Name: "Varekøb",
      VatCode: "I25",
      Category: "Variable Expenses",
      IsHidden: false,
    });
    const accounts = await webCaller(acc).integrations.getDineroAccounts();
    expect(accounts.map((a) => a.accountNumber)).toEqual([
      1000, 1200, 1255, 1260, 1300, 1400, 1450, 1500,
    ]);
    expect(accounts[0]).toMatchObject({ name: "Salg m/moms", vatCode: "U25" });
  });

  it("numbers Billy's lines, so they keep the invoice's order", async () => {
    const seeded = await seedInvoice(fakes);
    await send(seeded, "billy");
    const [invoice] = fakes.billy.invoices;
    expect(
      (invoice.lines as Row[]).map((l) => [l.priority, l.unitPrice]),
    ).toEqual([
      [1, 500],
      [2, 800],
      [3, 2000],
      [4, -100],
    ]);
  });

  describe("an ordinary 25 % invoice to a client abroad", () => {
    it.each<[string, SeedOptions, Row]>([
      [
        "an EU business",
        GERMANY,
        { CountryKey: "DE", VatNumber: "123456789", IsPerson: false },
      ],
      [
        "a business outside the EU",
        { country: "Norge", cvrNumber: "987654321" },
        { CountryKey: "NO", IsPerson: false },
      ],
    ])(
      "Dinero gets the real country of %s",
      async (_name, options, contact) => {
        const seeded = await seedInvoice(fakes, { ...options, linked: false });
        await send(seeded, "dinero");
        expect(fakes.dinero.contacts).toMatchObject([
          { ...contact, UseCvr: false },
        ]);
        expect(fakes.dinero.invoices).toMatchObject([
          { Status: "Booked", TotalVat: 925 },
        ]);
      },
    );

    it("Dinero's contact is found again by its number without the country", async () => {
      const seeded = await seedInvoice(fakes, { ...GERMANY, linked: false });
      fakes.dinero.contacts.push(
        // Another company, with the same digits in another country.
        { ContactGuid: "swede", CountryKey: "SE", VatNumber: "123456789" },
      );
      await send(seeded, "dinero");
      expect(fakes.dinero.contacts).toHaveLength(2);
      const created = fakes.dinero.contacts[1].ContactGuid;

      await db
        .update(clients)
        .set({ dineroId: null })
        .where(eq(clients.id, seeded.client.id));
      await db
        .update(invoices)
        .set({ dineroInvoiceGuid: null })
        .where(eq(invoices.id, seeded.invoice.id));
      fakes.dinero.contacts.splice(0, 1);
      await send(seeded, "dinero");
      expect(fakes.dinero.contacts).toHaveLength(1);
      expect(fakes.dinero.invoices.at(-1)?.ContactGuid).toBe(created);
    });

    it("the client's own export to Dinero has the real country too", async () => {
      const { acc, client } = await seedInvoice(fakes, {
        ...GERMANY,
        linked: false,
      });
      const api = webCaller(acc).integrations;
      await api.exportClientToDinero({ clientId: client.id });
      await api.exportClientToDinero({ clientId: client.id });
      expect(fakes.dinero.contacts).toMatchObject([
        { CountryKey: "DE", VatNumber: "123456789", UseCvr: false },
      ]);
    });

    it("e-conomic gets the country, and still the zone with Danish VAT", async () => {
      const { acc, client, ...rest } = await seedInvoice(fakes, {
        ...GERMANY,
        linked: false,
      });
      await send({ acc, client, ...rest }, "economic");
      expect(fakes.economic.customers).toMatchObject([
        { country: "Tyskland", vatZone: { vatZoneNumber: 1 } },
      ]);
      expect(fakes.economic.booked).toMatchObject([{ vatAmount: 925 }]);
    });

    it("Billy's contact stays Danish: its country would remove the VAT", async () => {
      const seeded = await seedInvoice(fakes, { ...GERMANY, linked: false });
      await send(seeded, "billy");
      expect(fakes.billy.contacts).toMatchObject([{ countryId: "DK" }]);
      expect(fakes.billy.invoices).toMatchObject([{ tax: 925 }]);
    });
  });

  it("a client without VAT keeps its country when exported to Billy", async () => {
    const { acc, client } = await seedInvoice(fakes, GERMANY);
    await db
      .update(clients)
      .set({ vatTreatment: "reverse_charge" })
      .where(eq(clients.id, client.id));
    await webCaller(acc).integrations.exportClientToBilly({
      clientId: client.id,
    });
    expect(fakes.billy.contacts.at(-1)).toMatchObject({ countryId: "DE" });
  });

  it("says that Dinero did not accept the client's number", async () => {
    const seeded = await seedInvoice(fakes, {
      cvrNumber: "1234",
      linked: false,
    });
    const { message } = await failure(send(seeded, "dinero"));
    expect(message).toContain("Dinero godkender ikke kundens CVR- eller");
  });

  it("says that e-conomic has no accounting year for the date", async () => {
    const seeded = await seedInvoice(fakes);
    fakes.intercept = (r) =>
      r.method === "POST" && r.path === "/invoices/drafts"
        ? Response.json(NO_ACCOUNTING_YEAR, { status: 400 })
        : undefined;
    const { message } = await failure(send(seeded, "economic"));
    expect(message).toContain("intet åbent regnskabsår");
  });

  describe.each(PROVIDERS)(
    "%s: a draft that could not be booked",
    (provider) => {
      const refuse = (response: () => Response) => {
        fakes.intercept = (r) => (isBooking(r) ? response() : undefined);
      };

      it("is explained at once and at the next export", async () => {
        const seeded = await seedInvoice(fakes);
        refuse(() => Response.json(NO_ACCOUNTING_YEAR, { status: 400 }));
        const first = await failure(send(seeded, provider));
        expect(first.code).toBe("BAD_REQUEST");
        expect(first.message).toContain(
          `ligger som kladde i ${NAMES[provider]}, men blev ikke bogført`,
        );
        expect(first.message).toContain("Tryk så på Synkroniser nu");
        expect(first.message).not.toContain("Mailen til kunden");
        expect(first.message).toContain(
          provider === "economic"
            ? "intet åbent regnskabsår"
            : "Accounting Year not found",
        );

        fakes.intercept = undefined;
        const again = await failure(send(seeded, provider));
        expect(again.code).toBe("BAD_REQUEST");
        expect(again.message).toContain(
          `ligger allerede som kladde i ${NAMES[provider]}`,
        );
        expect(again.message).toContain("Tryk så på Synkroniser nu");
        expect(fakes.requests.filter(isBooking)).toHaveLength(1);
      });

      it("says what to do with a draft that has only a placeholder number", async () => {
        const seeded = await seedInvoice(fakes);
        await db
          .update(invoices)
          .set({
            status: "draft",
            invoiceNumber: `UDKAST-${seeded.acc.userId}`,
          })
          .where(eq(invoices.id, seeded.invoice.id));
        // No sync finds it in e-conomic, which did not get the number.
        const [wanted, unwanted] =
          provider === "economic"
            ? ["Markér så selv fakturaen som sendt", "Synkroniser nu"]
            : ["Tryk så på Synkroniser nu", "Markér"];
        const messages: string[] = [];
        refuse(() => Response.json(NO_ACCOUNTING_YEAR, { status: 400 }));
        messages.push((await failure(send(seeded, provider))).message);
        fakes.intercept = undefined;
        messages.push((await failure(send(seeded, provider))).message);

        const other = await seedInvoice(fakes);
        await db
          .update(invoices)
          .set({ status: "draft", invoiceNumber: `DRAFT-${other.acc.userId}` })
          .where(eq(invoices.id, other.invoice.id));
        refuse(() => new Response("{}", { status: 501 }));
        messages.push((await failure(send(other, provider))).message);

        expect(messages[0]).toContain("men blev ikke bogført");
        expect(messages[1]).toContain("ligger allerede som kladde");
        expect(messages[2]).toContain("ved ikke, om");
        for (const message of messages) {
          expect(message).toContain(wanted);
          expect(message).not.toContain(unwanted);
          // A date corrected on the draft can move when it is issued (#1600).
          expect(message).not.toContain("forfaldsdato");
        }
      });

      it("does not ask for a sync of a credit note, which is settled", async () => {
        const seeded = await seedInvoice(fakes);
        await send(seeded, provider);
        const note = await webCaller(seeded.acc).invoices.createCreditNote({
          invoiceId: seeded.invoice.id,
        });
        const creditNote = { ...seeded, invoice: note } as typeof seeded;
        refuse(() => Response.json(NO_ACCOUNTING_YEAR, { status: 400 }));
        const first = await failure(send(creditNote, provider));
        expect(first.message).toContain("men blev ikke bogført");
        expect(first.message).not.toMatch(/synkronis/i);

        fakes.intercept = undefined;
        const again = await failure(send(creditNote, provider));
        expect(again.message).toContain("ligger allerede som kladde");
        expect(again.message).not.toMatch(/synkronis/i);
      });

      it("is not called a draft when the answer was lost", async () => {
        const seeded = await seedInvoice(fakes);
        let lost = false;
        fakes.intercept = (r, answer) => {
          if (lost || !isBooking(r)) return undefined;
          lost = true;
          answer();
          // Not a status that makes Billy's PUT be sent again.
          return new Response("{}", { status: 501 });
        };
        const first = await failure(send(seeded, provider));
        expect(first.message).toContain("ved ikke, om");

        const again = await failure(send(seeded, provider));
        expect(again.message).toContain("allerede eksporteret");
        expect(again.message).not.toContain("kladde");
      });

      it.each(REPLACED)(
        "is not called a draft when the answer was replaced: %s",
        async (_, replaced) => {
          vi.spyOn(
            BaseIntegration.prototype as unknown as {
              delay: () => Promise<void>;
            },
            "delay",
          ).mockResolvedValue();
          const seeded = await seedInvoice(fakes);
          fakes.intercept = (r, answer) => {
            if (!isBooking(r)) return undefined;
            answer();
            return replaced();
          };
          const first = await failure(send(seeded, provider));
          expect(first.message).toContain("ved ikke, om");

          fakes.intercept = undefined;
          const again = await failure(send(seeded, provider));
          expect(again.message).toContain("allerede eksporteret");
          expect(again.message).not.toContain("kladde");
        },
      );
    },
  );

  describe.each(["billy", "dinero"] as const)(
    "%s: a mail chosen with a booking that failed",
    (provider) => {
      it.each<[string, string, () => Response]>([
        [
          "was refused",
          "men blev ikke bogført",
          () => Response.json(NO_ACCOUNTING_YEAR, { status: 400 }),
        ],
        [
          "got no certain answer",
          "ved ikke, om",
          () => new Response(null, { status: 404 }),
        ],
      ])("is said not to be sent when it %s", async (_, text, response) => {
        const { acc, invoice } = await seedInvoice(fakes);
        fakes.intercept = (r) => (isBooking(r) ? response() : undefined);
        const api = webCaller(acc).integrations;
        const input = { invoiceId: invoice.id, action: "send" } as const;
        const { message } = await failure(
          provider === "billy"
            ? api.exportInvoiceToBilly(input)
            : api.exportInvoiceToDinero(input),
        );
        expect(message).toContain(text);
        expect(message).toContain("Mailen til kunden er ikke sendt.");
        expect(fakes.requests.filter(isBooking)).toHaveLength(1);
        expect(fakes.requests.filter((r) => /\/emails?$/.test(r.path))).toEqual(
          [],
        );
      });
    },
  );

  it.each(PROVIDERS)(
    "%s: says that an exported draft waits to be booked",
    async (provider) => {
      const seeded = await seedInvoice(fakes);
      await send(seeded, provider, false);
      const { message } = await failure(send(seeded, provider));
      expect(message).toContain(
        `ligger allerede som kladde i ${NAMES[provider]}`,
      );
    },
  );

  it("still answers when the system cannot be asked", async () => {
    const seeded = await seedInvoice(fakes);
    await send(seeded, "dinero", false);
    fakes.intercept = () => new Response("{}", { status: 400 });
    const { message } = await failure(send(seeded, "dinero"));
    expect(message).toBe("Fakturaen er allerede eksporteret til Dinero");
  });

  it("finds an account for a new user without a default account", async () => {
    const seeded = await seedInvoice(fakes);
    await db
      .update(users)
      .set({ dineroDefaultAccountNumber: null })
      .where(eq(users.id, seeded.acc.userId));
    const { message } = await failure(send(seeded, "dinero"));
    // Dinero does not say which account is the default, so the user chooses.
    expect(message).toContain("Vælg en standardkonto");
    expect(fakes.dinero.invoices).toEqual([]);
  });
});
