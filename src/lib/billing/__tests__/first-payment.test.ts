import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __setAluntaRetryDelaysForTests,
  isAluntaUpstreamError,
} from "@/lib/alunta";
import {
  readFirstPayment,
  trialEndedBefore,
} from "@/lib/billing/first-payment";

// Opdigtede svar i den form, Aluntas API-beskrivelse viser.
const SUB = "sub-1";
const line = (over = {}) => ({
  type: "subscription",
  is_proration: false,
  subscription_uuid: SUB,
  plan_uuid: "plan-solo",
  period_start: "2027-02-01T00:00:00.000000Z",
  period_end: "2027-02-28T00:00:00.000000Z",
  ...over,
});
const subscription = (over = {}) => ({
  uuid: SUB,
  status: "active",
  end_date: null,
  interval: 1,
  currency: "DKK",
  binding_months: null,
  trial: { start_date: "2027-01-02", end_date: "2027-01-31", is_active: true },
  customer: { uuid: "cust-1", name: "Eksempel" },
  ...over,
});
const invoice = (over = {}) => ({
  currency: "DKK",
  total: 9900,
  vat: 2475,
  total_with_vat: 12375,
  invoice_lines: [line()],
  ...over,
});
const upcoming = ({
  inv = invoice(),
  entry = {},
  charge = {},
  top = {},
} = {}) => ({
  date: "2027-02-01",
  estimated: false,
  invoices: [
    {
      currency: "DKK",
      collection: "automatic",
      blocked_reason: null,
      estimated: false,
      invoice: inv,
      ...entry,
    },
  ],
  charges: [
    { currency: "DKK", amount: 12375, charge_date: "2027-02-01", ...charge },
  ],
  ...top,
});

const fetchMock = vi.fn();
async function alunta(
  sub: unknown,
  next: unknown = upcoming(),
  all: unknown = [subscription()],
) {
  fetchMock.mockImplementation(async (url: string) => {
    const data = url.endsWith("/customers/cust-1/upcoming-invoices")
      ? next
      : url.endsWith(`/subscriptions/${SUB}`)
        ? sub
        : url.includes("/subscriptions?customer_uuid=cust-1&")
          ? all
          : undefined;
    if (data instanceof Response) return data.clone();
    return Response.json({ data }, { status: data === undefined ? 404 : 200 });
  });
  return (await readFirstPayment(SUB, "2027-01-25")).payment;
}

describe("første betaling hos Alunta", () => {
  beforeEach(() => {
    __setAluntaRetryDelaysForTests([]);
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("ALUNTA_API_KEY", "test");
    vi.stubEnv("ALUNTA_PLAN_MONTHLY", "plan-solo");
    vi.stubEnv("ALUNTA_PLAN_YEARLY", "plan-solo-year");
    vi.stubEnv("ALUNTA_PLAN_TEAM_MONTHLY", "plan-team");
    vi.stubEnv("ALUNTA_PLAN_TEAM_SEATS", "plan-team-seats");
    for (const level of ["log", "warn", "error"] as const)
      vi.spyOn(console, level).mockImplementation(() => {});
  });
  afterEach(() => {
    fetchMock.mockReset();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("giver beløbet, der trækkes, og læser kun", async () => {
    await expect(alunta(subscription())).resolves.toEqual({
      date: "2027-02-01",
      trialEnd: "2027-01-31",
      amountMinor: 12375,
      vatMinor: 2475,
      currency: "DKK",
      interval: 1,
      planTier: "solo",
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    for (const [, init] of fetchMock.mock.calls)
      expect(init?.method ?? "GET").toBe("GET");
  });

  it("årlig betaling uden moms i en anden valuta", async () => {
    await expect(
      alunta(
        subscription({ interval: 12, currency: "EUR" }),
        upcoming({
          inv: invoice({
            currency: "EUR",
            total: 13000,
            vat: 0,
            total_with_vat: 13000,
            invoice_lines: [
              line({
                plan_uuid: "plan-solo-year",
                period_end: "2028-01-31T00:00:00.000000Z",
              }),
            ],
          }),
          charge: { currency: "EUR", amount: 13000 },
        }),
      ),
    ).resolves.toMatchObject({
      amountMinor: 13000,
      vatMinor: 0,
      currency: "EUR",
      interval: 12,
    });
  });

  // Pladserne kan fornyes en anden dag, og varslet har kun ét beløb og én dato.
  it("Team med ekstra pladser i et særskilt abonnement varsles ikke", async () => {
    const team = line({ plan_uuid: "plan-team" });
    const seats = line({
      subscription_uuid: "sub-2",
      plan_uuid: "plan-team-seats",
    });
    const read = (invoice_lines: unknown[]) =>
      alunta(
        subscription(),
        upcoming({ inv: invoice({ invoice_lines } as object) }),
      );
    await expect(read([team])).resolves.toMatchObject({ planTier: "team" });
    await expect(read([seats, team])).resolves.toBe("terms_unclear");
  });

  it.each([
    ["løber og fornyes en anden dag", "active", "cust-1", true],
    ["er i prøve", "trialing", "cust-1", true],
    ["mangler betaling", "past_due", "cust-1", true],
    ["er opsagt, men løber endnu", "under_cancellation", "cust-1", true],
    ["har en ukendt status", "noget_nyt", "cust-1", true],
    ["er slut", "ended", "cust-1", false],
    ["er annulleret", "cancelled", "cust-1", false],
    ["hører til en anden kunde", "active", "cust-2", false],
  ])(
    "et andet abonnement, som ikke er på fakturaen, %s",
    async (_, status, customer, unclear) => {
      const result = await alunta(subscription(), upcoming(), [
        subscription(),
        subscription({ uuid: "sub-2", status, customer: { uuid: customer } }),
      ]);
      if (unclear) expect(result).toBe("terms_unclear");
      else expect(result).toMatchObject({ amountMinor: 12375 });
    },
  );

  it("kaster, når kundens abonnementer ikke kan slås op", async () => {
    await expect(
      alunta(subscription(), upcoming(), new Response("nede", { status: 503 })),
    ).rejects.toThrow();
  });

  it.each([
    ["prøven sluttede i går", {}, true],
    [
      "prøven slutter i dag",
      { trial: { end_date: "2027-02-01", is_active: true } },
      false,
    ],
    [
      "købt på den sidste dag, efter prøven",
      { trial: null, start_date: "2027-01-31T00:00:00.000000Z" },
      false,
    ],
    [
      "prøven vises ikke mere",
      { trial: null, start_date: "2027-01-02T00:00:00.000000Z" },
      true,
    ],
    ["hverken prøve eller startdato", { trial: null }, true],
    ["opsagt", { status: "under_cancellation" }, false],
    [
      "opsagt i prøven",
      { status: "cancelled", end_date: "2027-01-31T22:59:59Z" },
      false,
    ],
    [
      "opsagt i prøven, som ikke vises mere",
      { status: "cancelled", end_date: "2027-01-31T22:59:59Z", trial: null },
      false,
    ],
    [
      "opsagt efter betalingen",
      { status: "under_cancellation", end_date: "2027-02-28T22:59:59Z" },
      true,
    ],
    ["svaret kan ikke læses", { customer: undefined }, true],
    [
      "prøven er vist før, men ikke mere",
      { trial: null, start_date: "2027-02-01T00:00:00.000000Z" },
      true,
      true,
    ],
  ])("er prøven slut før den 1. februar: %s", async (...row) => {
    const [, over, ended, shownBefore = false] = row as [
      string,
      object,
      boolean,
      boolean?,
    ];
    fetchMock.mockImplementation(async () =>
      Response.json({ data: subscription(over) }),
    );
    await expect(
      trialEndedBefore(SUB, "2027-02-01", "2027-01-31", shownBefore),
    ).resolves.toBe(ended);
  });

  // Prøvens dato må kun nævnes i en mail, når Alunta siger, at den løber.
  it.each([
    ["prøven løber", {}, "2027-01-31"],
    ["resten af svaret kan ikke læses", { customer: undefined }, "2027-01-31"],
    ["ukendt status", { status: "noget_nyt" }, "2027-01-31"],
    ["ingen prøve", { trial: null }, null],
    ["feltet mangler", { trial: undefined }, null],
    [
      "prøven er ikke aktiv",
      { trial: { end_date: "2027-01-31", is_active: false } },
      null,
    ],
    [
      "aktiv, men datoen er passeret",
      { trial: { end_date: "2027-01-24", is_active: true } },
      null,
    ],
    [
      "sidste dag",
      { trial: { end_date: "2027-01-25", is_active: true } },
      "2027-01-25",
    ],
  ])("prøvens dato, når %s", async (_name, over, trialEnd) => {
    await alunta(subscription(over));
    const reading = await readFirstPayment(SUB, "2027-01-25");
    expect(reading.trialEnd).toBe(trialEnd);
    // En grund i stedet for et beløb: intet varsel.
    if (!trialEnd) expect(reading.payment).toBeTypeOf("string");
  });

  it("en prøve, der slutter den 30. januar, har en hel periode i februar", async () => {
    await expect(
      alunta(
        subscription({
          trial: { end_date: "2027-01-30", is_active: true },
        }),
        upcoming({
          inv: invoice({
            invoice_lines: [
              line({
                period_start: "2027-01-31T00:00:00.000000Z",
                period_end: "2027-02-27T00:00:00.000000Z",
              }),
            ],
          }),
          charge: { charge_date: "2027-01-31" },
        }),
      ),
    ).resolves.toMatchObject({ date: "2027-01-31", trialEnd: "2027-01-30" });
  });

  it.each([
    [
      "opsagt",
      { status: "under_cancellation", end_date: "2027-01-31T22:59:59Z" },
      "cancelled",
    ],
    ["opsagt, kun datoen", { end_date: "2027-01-31T22:59:59Z" }, "cancelled"],
    ["sluttet", { status: "cancelled" }, "cancelled"],
    [
      "under opsigelse uden dato",
      { status: "under_cancellation" },
      "cancelled",
    ],
    ["ukendt status", { status: "paused" }, "unreadable"],
    ["ingen prøve", { trial: null }, "not_in_trial"],
    [
      "prøven er slut",
      { trial: { end_date: "2027-01-31", is_active: false } },
      "not_in_trial",
    ],
    ["binding", { binding_months: 12 }, "terms_unclear"],
    ["kvartal", { interval: 3 }, "terms_unclear"],
    ["valuta mangler", { currency: undefined }, "unreadable"],
    ["binding ikke oplyst", { binding_months: undefined }, "unreadable"],
    [
      "ugyldig slutdato",
      { trial: { end_date: "snart", is_active: true } },
      "unreadable",
    ],
    ["kunde mangler", { customer: undefined }, "unreadable"],
  ])("abonnement: %s", async (_name, over, reason) => {
    await expect(alunta(subscription(over))).resolves.toBe(reason);
  });

  it.each([
    [
      "ingen kommende betaling",
      { top: { date: null, invoices: [], charges: [] } },
      "no_charge",
    ],
    ["faktura uden korttræk", { top: { charges: [] } }, "no_charge"],
    [
      "100 % rabat",
      {
        inv: invoice({ total: 0, vat: 0, total_with_vat: 0 }),
        charge: { amount: 0 },
      },
      "no_charge",
    ],
    ["kort mangler", { entry: { collection: "blocked" } }, "blocked"],
    ["pris kan ikke beregnes", { entry: { invoice: null } }, "price_unclear"],
    ["skøn", { top: { estimated: true } }, "price_unclear"],
    ["fakturaen er et skøn", { entry: { estimated: true } }, "price_unclear"],
    ["beløb afviger", { charge: { amount: 9900 } }, "price_unclear"],
    ["moms går ikke op", { inv: invoice({ vat: 0 }) }, "price_unclear"],
    [
      "valuta afviger fra fakturaen",
      { charge: { currency: "EUR" } },
      "price_unclear",
    ],
    [
      "fakturaen har en anden valuta end trækket",
      { inv: invoice({ currency: "EUR" }) },
      "price_unclear",
    ],
    [
      "to træk",
      {
        top: {
          charges: [1, 2].map(() => ({
            currency: "DKK",
            amount: 12375,
            charge_date: "2027-02-01",
          })),
        },
      },
      "price_unclear",
    ],
    [
      "gebyr",
      {
        inv: invoice({
          invoice_lines: [line(), line({ type: "fee", plan_uuid: null })],
        }),
      },
      "price_unclear",
    ],
    [
      "gebyr på planen",
      { inv: invoice({ invoice_lines: [line(), line({ type: "fee" })] }) },
      "price_unclear",
    ],
    [
      "andet produkt",
      {
        inv: invoice({ invoice_lines: [line(), line({ plan_uuid: "andet" })] }),
      },
      "price_unclear",
    ],
    [
      "regulering",
      { inv: invoice({ invoice_lines: [line({ is_proration: true })] }) },
      "price_unclear",
    ],
    [
      "et andet abonnement",
      {
        inv: invoice({ invoice_lines: [line({ subscription_uuid: "sub-9" })] }),
      },
      "price_unclear",
    ],
    [
      "perioden følger ikke prøven",
      {
        inv: invoice({
          invoice_lines: [line({ period_start: "2027-02-05T00:00:00Z" })],
        }),
      },
      "period_unclear",
    ],
    [
      "en hel periode, der begynder senere end prøvens slutning",
      {
        inv: invoice({
          invoice_lines: [
            line({
              period_start: "2027-02-05T00:00:00Z",
              period_end: "2027-03-04T00:00:00Z",
            }),
          ],
        }),
        charge: { charge_date: "2027-02-05" },
      },
      "period_unclear",
    ],
    [
      "delperiode",
      {
        inv: invoice({
          invoice_lines: [line({ period_end: "2027-02-14T00:00:00Z" })],
        }),
      },
      "period_unclear",
    ],
    [
      "linje med anden periode",
      {
        inv: invoice({
          invoice_lines: [
            line(),
            line({
              plan_uuid: "plan-team-seats",
              period_end: "2028-01-31T00:00:00Z",
            }),
          ],
        }),
      },
      "period_unclear",
    ],
    [
      "trækkes før prøven slutter",
      { charge: { charge_date: "2027-01-31" } },
      "period_unclear",
    ],
    ["beløb som tekst", { charge: { amount: "123,75" } }, "unreadable"],
    ["beløb mangler", { charge: { amount: undefined } }, "unreadable"],
  ])("opkrævning: %s", async (_name, over, reason) => {
    await expect(
      alunta(subscription(), upcoming(over as Parameters<typeof upcoming>[0])),
    ).resolves.toBe(reason);
  });

  it("kaster, når Alunta fejler, så næste kørsel prøver igen", async () => {
    const down = new Response("nede", { status: 503 });
    await expect(alunta(down)).rejects.toSatisfy(isAluntaUpstreamError);
    await expect(alunta(subscription(), down)).rejects.toSatisfy(
      isAluntaUpstreamError,
    );
  });
});
