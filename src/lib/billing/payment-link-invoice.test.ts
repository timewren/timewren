import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  aluntaList: vi.fn(),
  aluntaGet: vi.fn(),
  stripeList: vi.fn(),
  stripeRetrieve: vi.fn(),
}));
vi.mock("@/lib/alunta", () => ({
  alunta: { invoices: { list: api.aluntaList, get: api.aluntaGet } },
}));
vi.mock("@/lib/stripe", () => ({
  getStripe: () => ({
    invoices: { list: api.stripeList, retrieve: api.stripeRetrieve },
  }),
}));

import {
  findPayableInvoice,
  formatOutstanding,
  getLinkInvoice,
} from "./payment-link-invoice";

const sub = {
  aluntaCustomerId: "cus_a",
  aluntaSubscriptionId: "sub_a",
  stripeCustomerId: "cus_s",
  stripeSubscriptionId: "sub_s",
};
const pastDueSince = new Date("2027-02-05T08:00:00Z");

const aluntaInvoice = (over: Record<string, unknown> = {}) => ({
  uuid: "inv_a",
  number: 1042,
  document_number: { value: null, status: "pending" },
  status: "overdue",
  is_cancelled: false,
  outstanding: 9875,
  currency: "DKK",
  date: "2027-02-05T00:00:00.000000Z",
  pay_url: "https://app.alunta.com/pay-invoice/1042",
  customer: { uuid: "cus_a", name: "Eksempel ApS" },
  invoice_lines: [{ subscription_uuid: "sub_a" }, { subscription_uuid: null }],
  ...over,
});
const stripeInvoice = (over: Record<string, unknown> = {}) => ({
  id: "in_1",
  number: "TW-0007",
  status: "open",
  customer: "cus_s",
  parent: { subscription_details: { subscription: "sub_s" } },
  amount_remaining: 1100,
  amount_paid: 0,
  pre_payment_credit_notes_amount: 0,
  currency: "eur",
  created: pastDueSince.getTime() / 1000 - 60,
  hosted_invoice_url: "https://invoice.stripe.com/i/1",
  ...over,
});

const findAlunta = (...invoices: unknown[]) => {
  api.aluntaList.mockResolvedValue({ data: invoices });
  return findPayableInvoice("alunta", sub, pastDueSince);
};
const findStripe = (...invoices: unknown[]) => {
  api.stripeList.mockResolvedValue({ data: invoices });
  return findPayableInvoice("stripe", sub, pastDueSince);
};

describe("fakturaen bag betalingslinket", () => {
  beforeEach(() => vi.resetAllMocks());

  it("finder abonnementets åbne faktura hos Alunta", async () => {
    expect(await findAlunta(aluntaInvoice())).toEqual({
      id: "inv_a",
      number: "1042",
      outstanding: 9875,
      currency: "DKK",
      state: "open",
      payUrl: "https://app.alunta.com/pay-invoice/1042",
    });
    expect(api.aluntaList).toHaveBeenCalledWith({
      customer_uuid: "cus_a",
      per_page: "100",
    });
  });

  it("viser det nummer, der står på kundens faktura", async () => {
    const document_number = { value: "8810", status: "final" };
    expect((await findAlunta(aluntaInvoice({ document_number })))?.number).toBe(
      "8810",
    );
  });

  it.each([
    ["en anden kunde (Alunta ignorerer filteret)", { customer: { uuid: "x" } }],
    ["en ukendt kunde", { customer: null }],
    ["et andet abonnement", { invoice_lines: [{ subscription_uuid: "x" }] }],
    [
      "flere abonnementer",
      {
        invoice_lines: [
          { subscription_uuid: "sub_a" },
          { subscription_uuid: "x" },
        ],
      },
    ],
    ["en engangsfaktura", { invoice_lines: [{ subscription_uuid: null }] }],
    ["linjer, der mangler i svaret", { invoice_lines: undefined }],
    ["en betalt faktura", { status: "paid", outstanding: 0 }],
    ["en annulleret faktura", { is_cancelled: true }],
    ["en faktura uden annulleringsfelt", { is_cancelled: undefined }],
    ["en krediteret faktura", { status: "credited" }],
    ["en kladde", { status: "draft" }],
    ["et ukendt restbeløb", { outstanding: undefined }],
    ["ingen betalingsside", { pay_url: null }],
    ["en betalingsside uden https", { pay_url: "javascript:alert(1)" }],
    [
      "en ukrypteret betalingsside",
      { pay_url: "http://app.alunta.com/pay-invoice/1" },
    ],
    [
      "en fremmed vært",
      { pay_url: "https://app.alunta.com.example.test/pay-invoice/1" },
    ],
    [
      "en vært gemt bag et brugernavn",
      { pay_url: "https://app.alunta.com@example.test/pay-invoice/1" },
    ],
    [
      "et brugernavn foran den rigtige vært",
      { pay_url: "https://x@app.alunta.com/pay-invoice/1" },
    ],
    ["den anden udbyders side", { pay_url: "https://invoice.stripe.com/i/1" }],
    ["en faktura fra efter restancens start", { date: "2027-03-05" }],
  ])("bruger ikke %s (Alunta)", async (_name, over) => {
    expect(await findAlunta(aluntaInvoice(over))).toBeNull();
  });

  it("vælger den nyeste af flere åbne fakturaer", async () => {
    const old = aluntaInvoice({ uuid: "old", date: "2027-01-05" });
    expect((await findAlunta(old, aluntaInvoice()))?.id).toBe("inv_a");
  });

  it("finder abonnementets åbne faktura hos Stripe", async () => {
    expect(await findStripe(stripeInvoice())).toEqual({
      id: "in_1",
      number: "TW-0007",
      outstanding: 1100,
      currency: "EUR",
      state: "open",
      payUrl: "https://invoice.stripe.com/i/1",
    });
    expect(api.stripeList).toHaveBeenCalledWith({
      customer: "cus_s",
      subscription: "sub_s",
      status: "open",
      limit: 100,
    });
  });

  it.each([
    ["en anden kunde", { customer: "cus_x" }],
    [
      "et andet abonnement",
      { parent: { subscription_details: { subscription: "sub_x" } } },
    ],
    ["en engangsfaktura", { parent: null }],
    ["ingen betalingsside", { hosted_invoice_url: null }],
    ["en fremmed vært", { hosted_invoice_url: "https://example.test/i/1" }],
    [
      "den anden udbyders side",
      { hosted_invoice_url: "https://app.alunta.com/pay-invoice/1" },
    ],
    ["et opgivet krav", { status: "uncollectible" }],
    [
      "en faktura fra efter restancens start",
      { created: pastDueSince.getTime() / 1000 + 2 * 86_400 },
    ],
  ])("bruger ikke %s (Stripe)", async (_name, over) => {
    expect(await findStripe(stripeInvoice(over))).toBeNull();
  });

  it("slår ikke op uden abonnement hos udbyderen", async () => {
    const none = {
      ...sub,
      aluntaCustomerId: null,
      stripeSubscriptionId: null,
    };
    expect(await findPayableInvoice("alunta", none, pastDueSince)).toBeNull();
    expect(await findPayableInvoice("stripe", none, pastDueSince)).toBeNull();
    expect(api.aluntaList).not.toHaveBeenCalled();
    expect(api.stripeList).not.toHaveBeenCalled();
  });

  it.each([
    ["paid", { status: "paid", outstanding: 0 }],
    ["paid", { status: "issued", outstanding: 0 }],
    ["cancelled", { is_cancelled: true }],
    ["credited", { status: "credited", outstanding: 0 }],
  ])("henter en lukket Alunta-faktura som %s", async (state, over) => {
    api.aluntaGet.mockResolvedValue({ data: aluntaInvoice(over) });
    expect(await getLinkInvoice("alunta", sub, "inv_a")).toMatchObject({
      state,
      payUrl: null,
    });
  });

  it.each([
    ["paid", { status: "paid", amount_remaining: 0, amount_paid: 1100 }],
    ["cancelled", { status: "void" }],
    [
      "credited",
      {
        status: "paid",
        amount_remaining: 0,
        pre_payment_credit_notes_amount: 1100,
      },
    ],
  ])("henter en lukket Stripe-faktura som %s", async (state, over) => {
    api.stripeRetrieve.mockResolvedValue(stripeInvoice(over));
    expect(await getLinkInvoice("stripe", sub, "in_1")).toMatchObject({
      state,
      payUrl: null,
    });
  });

  it("giver null, når fakturaen ikke findes eller er en anden", async () => {
    api.aluntaGet.mockRejectedValueOnce(
      Object.assign(new Error("404"), { status: 404 }),
    );
    expect(await getLinkInvoice("alunta", sub, "inv_a")).toBeNull();
    api.aluntaGet.mockResolvedValue({ data: aluntaInvoice() });
    expect(await getLinkInvoice("alunta", sub, "inv_b")).toBeNull();
  });

  it("kaster videre, når udbyderen er nede", async () => {
    api.aluntaGet.mockRejectedValue(
      Object.assign(new Error("500"), { status: 500 }),
    );
    await expect(getLinkInvoice("alunta", sub, "inv_a")).rejects.toThrow("500");
  });

  it("viser beløbet i modtagerens sprog", () => {
    const amount = (currency: string, locale: string) =>
      formatOutstanding({ outstanding: 9875, currency }, locale).replace(
        /\s/g,
        " ",
      );
    expect(amount("DKK", "da")).toBe("98,75 kr.");
    expect(amount("EUR", "en")).toBe("€98.75");
    // Valuta uden decimaler: mindste enhed er hele enheden.
    expect(amount("JPY", "en")).toMatch(/9,875$/);
  });
});
