import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const holder = vi.hoisted(() => ({
  api: {} as Record<string, (...args: never[]) => Promise<unknown>>,
}));
vi.mock("@/lib/alunta", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/alunta")>()),
  alunta: {
    subscriptions: new Proxy(
      {},
      {
        get:
          (_t, name: string) =>
          (...args: never[]) =>
            holder.api[name](...args),
      },
    ),
    invoices: { list: (...args: never[]) => holder.api.listInvoices(...args) },
  },
}));
vi.mock("@/lib/notifications/admin", () => ({ notifyAdmin: vi.fn() }));
vi.mock("@/lib/utils/sentry", () => ({ captureRouteError: vi.fn() }));

import { paidSeatsOnFree } from "../paid-seats-on-free";
import {
  syncPaidSeatsOnFree,
  trySyncPaidSeatsOnFree,
} from "../paid-seats-sync";
import {
  cancelPlanAndSeats,
  previewCancellation,
  seatAddOnStatus,
} from "../seat-addons";
import { BASE_PLAN, FakeAlunta, SEATS_PLAN } from "./fake-alunta";

const owner = {
  id: "row-1",
  userId: "user-1",
  organizationId: "org-1" as string | null,
  aluntaSubscriptionId: "base",
  aluntaCustomerId: "cust-1",
};
let others: {
  aluntaSubscriptionId: string;
  aluntaCustomerId?: string;
  organizationId: string;
}[];
/** Organisationens række i `verification`. */
let stored: { value: string; expiresAt: Date } | undefined;
const db = {
  query: {
    subscriptions: { findMany: async () => others },
    verifications: {
      findFirst: async () => stored,
      findMany: async () => [],
    },
  },
  insert: () => ({
    values: (row: typeof stored) => ({
      onConflictDoUpdate: async () => {
        stored = row;
      },
    }),
  }),
  delete: () => ({
    where: async () => {
      stored = undefined;
    },
  }),
} as never;

let fake: FakeAlunta;
beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2027-01-01T12:00:00Z") });
  vi.stubEnv("ALUNTA_PLAN_TEAM_MONTHLY", BASE_PLAN);
  vi.stubEnv("ALUNTA_PLAN_TEAM_SEATS", SEATS_PLAN);
  vi.spyOn(console, "error").mockImplementation(() => {});
  others = [];
  stored = undefined;
  fake = new FakeAlunta(new Date());
  holder.api = fake.api as never;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const advance = (days: number) => {
  fake.advance(days);
  vi.setSystemTime(fake.now);
};
const usable = () => paidSeatsOnFree(db, "org-1");
const storedSeats = () =>
  JSON.parse(stored?.value ?? "[]") as { quantity: number; endsAt: string }[];
/** Planen er slut, men kendes stadig hos Alunta. */
const endedPlan = () => {
  Object.assign(fake.add("base", { plan: BASE_PLAN }), {
    status: "cancelled",
    end_date: fake.inDays(-1),
  });
};

describe("betalte pladser efter planens slutdato (#1683)", () => {
  it.each([
    ["månedlig plan, årlige pladser", 10, 1, 200, 12],
    ["årlig plan, månedlige pladser", 200, 12, 10, 1],
  ])(
    "%s: pladserne gælder til deres egen slutdato",
    async (_n, planDays, planMonths, seatDays, seatMonths) => {
      fake.add("base", {
        plan: BASE_PLAN,
        paidDays: planDays,
        months: planMonths,
      });
      fake.add("seats", {
        quantity: 4,
        paidDays: seatDays,
        months: seatMonths,
      });
      await cancelPlanAndSeats(db, owner, "base");
      const writes = [...fake.writes];
      expect(await syncPaidSeatsOnFree(db, owner)).toBe("granted");
      expect(stored?.expiresAt).toEqual(
        new Date(fake.sub("seats").end_date as string),
      );
      advance(seatDays - 1);
      expect(await usable()).toBe(4);
      advance(1);
      expect(await usable()).toBe(0);
      // Intet er ændret eller trukket hos Alunta
      expect(fake.writes).toEqual(writes);
      expect(fake.charges).toEqual([]);
    },
  );

  it("flere tilkøb slutter hver for sig, og et erstattet tælles ikke", async () => {
    endedPlan();
    fake.add("old", { quantity: 9, paidDays: 90 });
    fake.add("a", { quantity: 2, paidDays: 20, replaces: ["old"] });
    fake.add("b", { quantity: 1, paidDays: 50 });
    for (const uuid of ["old", "a", "b"]) await fake.api.cancel(uuid);
    await syncPaidSeatsOnFree(db, owner);
    expect(await usable()).toBe(3);
    advance(30);
    expect(await usable()).toBe(1);
  });

  it("opsigelser fra mellemperioden: planen er slut, og pladserne løber", async () => {
    fake.add("base", { plan: BASE_PLAN, paidDays: 5 });
    fake.add("seats", { quantity: 2, paidDays: 100 });
    await cancelPlanAndSeats(db, owner, "base");
    advance(30);
    expect(await usable()).toBe(0);
    expect(await syncPaidSeatsOnFree(db, owner)).toBe("granted");
    // Gentaget: samme resultat
    expect(await syncPaidSeatsOnFree(db, owner)).toBe("granted");
    expect(await usable()).toBe(2);
  });

  it("bortfalder, når pladserne slutter før tid, og gives ikke for ubetalte", async () => {
    endedPlan();
    fake.add("seats", { quantity: 2, paidDays: 100 });
    await fake.api.cancel("seats");
    await syncPaidSeatsOnFree(db, owner);
    fake.sub("seats").status = "cancelled";
    fake.sub("seats").end_date = fake.inDays(-1);
    expect(await syncPaidSeatsOnFree(db, owner)).toBe("none");
    expect(stored).toBeUndefined();

    Object.assign(fake.sub("seats"), {
      status: "under_cancellation",
      end_date: fake.inDays(50),
      end_reason: "payment_failure",
    });
    expect(await syncPaidSeatsOnFree(db, owner)).toBe("none");
  });

  it("er retten ikke entydig, ændres intet", async () => {
    endedPlan();
    const before = { value: "uændret", expiresAt: new Date() };
    stored = before;
    // Fornyes stadig
    fake.add("seats", { quantity: 2 });
    expect(await syncPaidSeatsOnFree(db, owner)).toBe("unclear");
    // Kan høre til en anden af kundens organisationer
    fake.subs.clear();
    endedPlan();
    fake.add("seats", { quantity: 2, externalId: null });
    await fake.api.cancel("seats");
    others = [{ aluntaSubscriptionId: "base-2", organizationId: "org-2" }];
    expect(await syncPaidSeatsOnFree(db, owner)).toBe("unclear");
    // Det ene kan have erstattet det andet
    others = [];
    fake.sub("seats").external_customer_id = "org-1";
    fake.add("more", { quantity: 4, replaces: null });
    await fake.api.cancel("more");
    expect(await syncPaidSeatsOnFree(db, owner)).toBe("unclear");
    fake.subs.delete("more");
    // Rækken har ingen organisation
    others = [];
    fake.sub("seats").external_customer_id = "user-1";
    expect(
      await syncPaidSeatsOnFree(db, { ...owner, organizationId: null }),
    ).toBe("unclear");
    expect(stored).toBe(before);
  });

  it("slutter et nyere tilkøb uden metadata, får det gamle ikke ny ret", async () => {
    endedPlan();
    fake.add("old", { quantity: 3, paidDays: 200, months: 12 });
    fake.add("new", { quantity: 5, paidDays: 20, replaces: null });
    await fake.api.cancel("old");
    await fake.api.cancel("new");
    expect(await syncPaidSeatsOnFree(db, owner)).toBe("unclear");
    advance(30);
    expect(await syncPaidSeatsOnFree(db, owner)).toBe("unclear");
    expect(stored).toBeUndefined();
  });

  it("pladser, en opgradering erstattede, giver ingen ret", async () => {
    vi.stubEnv("ALUNTA_PLAN_BUSINESS_MONTHLY", "business");
    fake.add("seats", { quantity: 3, paidDays: 200, months: 12 });
    await fake.api.cancel("seats");
    fake.add("base", { plan: "business", replaces: ["seats"] });
    expect(await syncPaidSeatsOnFree(db, owner)).toBe("none");
    // Uden metadata kan det ikke afgøres
    fake.sub("base").metadata = null;
    expect(await syncPaidSeatsOnFree(db, owner)).toBe("unclear");
  });

  it("en anden organisations pladser giver ingen ret", async () => {
    endedPlan();
    others = [{ aluntaSubscriptionId: "base-2", organizationId: "org-2" }];
    fake.add("seats", { quantity: 2, externalId: "org-2" });
    await fake.api.cancel("seats");
    expect(await syncPaidSeatsOnFree(db, owner)).toBe("none");
  });

  it("fejler opslaget, bliver retten stående, og kalderen fortsætter", async () => {
    endedPlan();
    fake.add("seats", { quantity: 2, paidDays: 50 });
    await fake.api.cancel("seats");
    await syncPaidSeatsOnFree(db, owner);
    fake.failOnce("list");
    await expect(syncPaidSeatsOnFree(db, owner)).rejects.toThrow();
    fake.failOnce("list");
    await trySyncPaidSeatsOnFree(db, owner);
    expect(await usable()).toBe(2);
  });
});

/** Pladsernes årsperiode er 2026-07-21 til 2027-07-20 i de rene fakturatests. */
const line = (total: number, more: Record<string, unknown> = {}) => ({
  subscription_uuid: "seats",
  period_start: "2026-07-21T00:00:00.000000Z",
  period_end: "2027-07-20T00:00:00.000000Z",
  is_proration: false,
  total,
  ...more,
});
const paidPeriod = (total: number, more: Record<string, unknown> = {}) => ({
  status: "paid",
  outstanding: 0,
  invoice_lines: [line(total)],
  ...more,
});
/** Halvdelen af perioden var tilbage, da antallet blev ændret. */
const proration = (
  status: string,
  total: number,
  more: Record<string, unknown> = {},
) => ({
  status,
  outstanding: status === "paid" ? 0 : total,
  invoice_lines: [
    line(total, {
      uuid: "regulering",
      is_proration: true,
      period_start: "2027-01-19T00:00:00.000000Z",
      ...more,
    }),
  ],
});

describe("dialogen og den gemte ret følger samme regel", () => {
  const seats = (opts = {}) =>
    fake.add("seats", { quantity: 4, paidDays: 200, months: 12, ...opts });
  const endOld = () =>
    Object.assign(fake.sub("old"), {
      status: "cancelled",
      end_date: fake.inDays(-20),
    });
  /** Slutfakturaen for reguleringen kommer først ved opsigelsen. */
  const billProrationOnCancel = (total: number) =>
    fake.before("cancel", "seats", () => {
      fake.extraInvoices.push(proration("issued", total));
    });
  const cases: [
    name: string,
    setup: () => unknown,
    promised: number,
    owner?: Partial<typeof owner>,
  ][] = [
    ["ét tilkøb", () => void seats(), 4],
    [
      "et ældre, sluttet tilkøb uden metadata er udtrykkeligt erstattet",
      () => {
        fake.add("old", { quantity: 2, replaces: null });
        endOld();
        seats({ replaces: ["old"] });
      },
      4,
    ],
    [
      "et sluttet tilkøb uden metadata, som intet har erstattet",
      () => {
        fake.add("old", { quantity: 2, replaces: null });
        endOld();
        seats();
      },
      0,
    ],
    [
      "rækken har ingen organisation",
      () => void seats({ externalId: "user-1" }),
      0,
      { organizationId: null },
    ],
    [
      "en anden plantype",
      () => {
        vi.stubEnv("ALUNTA_PLAN_BUSINESS_SEATS", "business-seats");
        seats({ plan: "business-seats" });
      },
      0,
    ],
    [
      "delt Alunta-kunde",
      () => {
        others = [{ aluntaSubscriptionId: "base-2", organizationId: "org-2" }];
        seats({ externalId: null });
        return fake.api.cancel("seats");
      },
      0,
    ],
    [
      "to tilkøb, hvoraf det ene allerede er opsagt",
      () => {
        seats();
        fake.add("more", { quantity: 1, paidDays: 90 });
        return fake.api.cancel("more");
      },
      5,
    ],
    [
      "fornyelsen er ikke betalt",
      () => {
        seats();
        fake.invoices.set("seats", { status: "overdue", outstanding: 100 });
      },
      0,
    ],
    [
      "et tilføjet medlem venter på regulering: kun det betalte antal",
      () => {
        seats({ quantity: 5 });
        Object.assign(fake.sub("seats"), { unit_price: 100 });
        fake.extraInvoices.push(paidPeriod(400));
        fake.invoices.set("seats", null);
      },
      4,
    ],
    [
      "to tilføjede medlemmer, hvoraf det ene er betalt",
      () => {
        seats({ quantity: 6 });
        Object.assign(fake.sub("seats"), { unit_price: 100 });
        fake.extraInvoices.push(paidPeriod(400), proration("paid", 50));
        fake.invoices.set("seats", null);
      },
      5,
    ],
    // Fire er betalt; den femte er lagt til undervejs og ikke faktureret endnu
    ...(
      [
        ["20 %", { type: "percent", value: 20 }, [320], 4],
        ["33,3333 %, afrundet", { type: "percent", value: 33.3333 }, [267], 4],
        ["et fast beløb", { type: "fixed", value: 50 }, [350], 4],
        ["på sin egen linje", { type: "percent", value: 20 }, [400, -80], 4],
        ["uden type og størrelse", { name: "Rabat" }, [320], 0],
        ["100 %", { type: "percent", value: 100 }, [0], 0],
        [
          "der slutter midt i perioden",
          { type: "percent", value: 20, end_date: "2027-03-01" },
          [320],
          0,
        ],
        ["der er udløbet, så prisen ikke går op", null, [320], 0],
      ] as [string, object | null, number[], number][]
    ).map(([name, discount, totals, promised]): (typeof cases)[number] => [
      `rabat: ${name}`,
      () => {
        seats({ quantity: 5 });
        // Den effektive pris følger det nye antal og afgør intet
        Object.assign(fake.sub("seats"), { discount, effective_price: null });
        fake.extraInvoices.push(
          paidPeriod(0, { invoice_lines: totals.map((t) => line(t)) }),
        );
        fake.invoices.set("seats", null);
        billProrationOnCancel(40);
      },
      promised,
    ]),
    [
      "prisen pr. plads er ikke oplyst",
      () => {
        seats({ quantity: 5 });
        Object.assign(fake.sub("seats"), { unit_price: null });
        fake.extraInvoices.push(paidPeriod(400));
        fake.invoices.set("seats", null);
        billProrationOnCancel(50);
      },
      0,
    ],
    [
      "grundpris med inkluderede pladser",
      () => {
        seats({ quantity: 5 });
        Object.assign(fake.sub("seats"), {
          base_price: 250,
          included_quantity: 2,
        });
        fake.extraInvoices.push(paidPeriod(450));
        fake.invoices.set("seats", null);
        billProrationOnCancel(50);
      },
      4,
    ],
    [
      "en forkortet første periode siger ikke, hvor mange der er betalt",
      () => {
        seats();
        fake.extraInvoices.push(
          paidPeriod(0, {
            invoice_lines: [
              line(200, { period_start: "2027-01-19T00:00:00.000000Z" }),
            ],
          }),
        );
        fake.invoices.set("seats", null);
      },
      0,
    ],
    [
      "perioden er krediteret og faktureret igen",
      () => {
        seats();
        fake.extraInvoices.push(
          paidPeriod(400, { status: "credited" }),
          paidPeriod(-400, { status: "creditnote" }),
          paidPeriod(400),
        );
        fake.invoices.set("seats", null);
      },
      4,
    ],
    [
      "perioden er krediteret",
      () => {
        seats();
        fake.invoices.set("seats", { status: "credited" });
      },
      0,
    ],
  ];
  it.each(cases)("%s", async (_n, setup, promised, change) => {
    const who = { ...owner, ...change };
    fake.add("base", { plan: BASE_PLAN, paidDays: 20 });
    await setup();
    const preview = await previewCancellation(db, who, "base");
    const promisedSeats = preview.seats
      .filter((s) => s.usableAfterPlan)
      .map(({ quantity, endsAt }) => ({
        quantity,
        endsAt: endsAt?.toISOString(),
      }));
    expect(promisedSeats.reduce((sum, s) => sum + s.quantity, 0)).toBe(
      promised,
    );

    await cancelPlanAndSeats(db, who, "base");
    // Attrappens ene række rummede sporet af opsigelsen
    stored = undefined;
    await syncPaidSeatsOnFree(db, who);
    const order = (list: { quantity: number }[]) =>
      list.sort((a, b) => a.quantity - b.quantity);
    expect(
      order(
        storedSeats().map(({ quantity, endsAt }) => ({ quantity, endsAt })),
      ),
    ).toEqual(order(promisedSeats));
    // Abonnementssiden siger det samme antal
    const page = await seatAddOnStatus(db, who, new Date());
    expect(page.ending.reduce((sum, s) => sum + (s.paid ?? 0), 0)).toBe(
      promised,
    );
    advance(30);
    expect(await usable()).toBe(promised);
  });

  it("kan fakturaerne ikke læses, loves intet, og opsigelsen kan fortsætte", async () => {
    fake.add("base", { plan: BASE_PLAN, paidDays: 20 });
    seats();
    fake.failOnce("invoices");
    const preview = await previewCancellation(db, owner, "base");
    expect(preview.seats).toMatchObject([
      { quantity: 4, usableAfterPlan: false },
    ]);
  });

  it("kendes planen ikke hos Alunta, er retten uklar", async () => {
    seats();
    await fake.api.cancel("seats");
    expect(await syncPaidSeatsOnFree(db, owner)).toBe("unclear");
    expect(stored).toBeUndefined();
  });

  it("en ubetalt fornyelse tælles som uklar", async () => {
    fake.add("base", { plan: BASE_PLAN, paidDays: 20 });
    seats();
    fake.invoices.set("seats", { status: "issued", outstanding: 100 });
    await cancelPlanAndSeats(db, owner, "base");
    expect(await syncPaidSeatsOnFree(db, owner)).toBe("unclear");
  });
});

describe("en givet ret, når tilstanden senere bliver uklar", () => {
  beforeEach(async () => {
    fake.add("base", { plan: BASE_PLAN, paidDays: 20 });
    fake.add("seats", { quantity: 8, paidDays: 200, months: 12 });
    await cancelPlanAndSeats(db, owner, "base");
    expect(await syncPaidSeatsOnFree(db, owner)).toBe("granted");
    // Et nyt køb fornyes stadig, efter at planen er slut
    fake.add("new", { quantity: 2, replaces: ["seats"] });
  });

  it("det betalte beholdes, men aldrig længere og ikke flere", async () => {
    const before = stored?.value;
    fake.sub("seats").end_date = fake.inDays(400);
    expect(await syncPaidSeatsOnFree(db, owner)).toBe("unclear");
    expect(stored?.value).toBe(before);
    expect(await usable()).toBe(8);
    // En tidligere slutdato slår igennem
    fake.sub("seats").end_date = fake.inDays(50);
    await syncPaidSeatsOnFree(db, owner);
    advance(51);
    expect(await usable()).toBe(0);
  });

  it.each([
    ["krediteret", () => fake.invoices.set("seats", { status: "credited" })],
    [
      "refunderet",
      () =>
        Object.assign(fake.sub("seats"), {
          credit_settlement: { status: "completed" },
        }),
    ],
    [
      "sluttet før tid",
      () =>
        Object.assign(fake.sub("seats"), {
          status: "cancelled",
          end_date: fake.inDays(-1),
        }),
    ],
  ])("bortfalder, når pladserne er %s", async (_n, change) => {
    change();
    expect(await syncPaidSeatsOnFree(db, owner)).toBe("unclear");
    expect(stored).toBeUndefined();
  });
});

describe("retten følger det antal, der er betalt", () => {
  /** Fire er betalt for hele perioden; den femte er kommet til undervejs. */
  beforeEach(async () => {
    fake.add("base", { plan: BASE_PLAN, paidDays: 20 });
    fake.add("seats", { quantity: 5, paidDays: 200, months: 12 });
    Object.assign(fake.sub("seats"), { unit_price: 100 });
    fake.invoices.set("seats", null);
    fake.extraInvoices = [paidPeriod(400)];
    await cancelPlanAndSeats(db, owner, "base");
    stored = undefined;
  });

  it("slutfakturaen for reguleringen fjerner ikke de betalte", async () => {
    fake.extraInvoices.push(proration("issued", 50));
    expect(await syncPaidSeatsOnFree(db, owner)).toBe("granted");
    expect(await usable()).toBe(4);
    // Når den bliver betalt, følger den sidste plads med
    fake.extraInvoices[1] = proration("paid", 50);
    expect(await syncPaidSeatsOnFree(db, owner)).toBe("granted");
    expect(await usable()).toBe(5);
  });

  it("en ret, der er givet, består, når reguleringen faktureres bagefter", async () => {
    await syncPaidSeatsOnFree(db, owner);
    expect(await usable()).toBe(4);
    for (const status of ["issued", "partially_paid", "overdue"]) {
      fake.extraInvoices[1] = proration(status, 50);
      expect(await syncPaidSeatsOnFree(db, owner)).toBe("granted");
      expect(await usable()).toBe(4);
    }
  });

  it.each([
    ["med markeringen", { is_proration: true }],
    [
      "kun med henvisning til reguleringen",
      { is_proration: false, original_invoice_line_uuid: "regulering" },
    ],
  ])("en kreditnota for reguleringen %s rører ikke perioden", async (_n, l) => {
    fake.extraInvoices.push(proration("credited", 50), {
      status: "creditnote",
      invoice_lines: [line(-50, { uuid: "kredit", ...l })],
    });
    expect(await syncPaidSeatsOnFree(db, owner)).toBe("granted");
    expect(await usable()).toBe(4);
  });

  it("uden en pris pr. plads gives intet nyt, og en given ret består", async () => {
    await syncPaidSeatsOnFree(db, owner);
    Object.assign(fake.sub("seats"), { unit_price: null });
    fake.extraInvoices.push(proration("issued", 50));
    expect(await syncPaidSeatsOnFree(db, owner)).toBe("unclear");
    expect(await usable()).toBe(4);
    stored = undefined;
    expect(await syncPaidSeatsOnFree(db, owner)).toBe("unclear");
    expect(stored).toBeUndefined();
  });

  it("en betalt regulering med rabat giver den femte plads", async () => {
    Object.assign(fake.sub("seats"), {
      discount: { name: "Rabat", type: "percent", value: 20 },
    });
    fake.extraInvoices = [paidPeriod(320), proration("paid", 40)];
    await syncPaidSeatsOnFree(db, owner);
    expect(await usable()).toBe(5);
  });

  it("en annulleret nulfaktura ændrer intet", async () => {
    fake.extraInvoices.push(
      paidPeriod(0, {
        status: "issued",
        is_cancelled: true,
        cancellation_reason: "zero_amount_unexported",
      }),
    );
    expect(await syncPaidSeatsOnFree(db, owner)).toBe("granted");
    expect(await usable()).toBe(4);
  });

  it("restkredit for reguleringer er ikke en refusion af perioden", async () => {
    Object.assign(fake.sub("seats"), {
      credit_settlement: { method: "credit_note", status: "completed" },
    });
    expect(await syncPaidSeatsOnFree(db, owner)).toBe("granted");
    expect(await usable()).toBe(4);
  });

  it("kun en betalt regulering giver ingen ret", async () => {
    fake.extraInvoices = [proration("paid", 50)];
    expect(await syncPaidSeatsOnFree(db, owner)).toBe("unclear");
    expect(stored).toBeUndefined();
  });

  it.each([
    ["tomt", () => fake.subs.clear()],
    ["uden planen", () => fake.subs.delete("base")],
    ["uden pladserne", () => fake.subs.delete("seats")],
    [
      "med en åben faktura for perioden",
      () => fake.extraInvoices.push(paidPeriod(400, { status: "issued" })),
    ],
    [
      "med en delvis kreditering",
      () =>
        fake.extraInvoices.push({
          status: "creditnote",
          invoice_lines: [line(-100)],
        }),
    ],
    [
      "med en refusion, der ikke er gennemført",
      () =>
        Object.assign(fake.sub("seats"), {
          credit_settlement: { method: "original_payment", status: "pending" },
        }),
    ],
  ])("et svar %s fjerner ikke en ret, der er givet", async (_n, change) => {
    await syncPaidSeatsOnFree(db, owner);
    const before = stored?.value;
    change();
    expect(await syncPaidSeatsOnFree(db, owner)).toBe("unclear");
    expect(stored?.value).toBe(before);
    expect(await usable()).toBe(4);
  });

  it.each([
    [
      "en ny rabat",
      () => {
        // Beløbet passer tilfældigvis med to pladser uden rabat
        fake.extraInvoices = [paidPeriod(150)];
        return { discount: { name: "Ny", type: "percent", value: 25 } };
      },
    ],
    ["en dobbelt pris", () => ({ unit_price: 200 })],
    [
      "en rabat, der ikke længere vises",
      () => {
        fake.extraInvoices = [paidPeriod(200)];
        return { discount: null };
      },
    ],
  ])("%s sænker ikke en ret, der er givet", async (_n, change) => {
    await syncPaidSeatsOnFree(db, owner);
    Object.assign(fake.sub("seats"), change());
    await syncPaidSeatsOnFree(db, owner);
    expect(await usable()).toBe(4);
    // Heller ikke, når tilstanden samtidig er uklar
    fake.add("new", { quantity: 2, replaces: [] });
    expect(await syncPaidSeatsOnFree(db, owner)).toBe("unclear");
    expect(await usable()).toBe(4);
  });

  it("en krediteret og betalt regulering sænker retten igen", async () => {
    fake.extraInvoices.push(proration("paid", 50));
    await syncPaidSeatsOnFree(db, owner);
    expect(await usable()).toBe(5);
    fake.extraInvoices[1] = proration("credited", 50);
    await syncPaidSeatsOnFree(db, owner);
    expect(await usable()).toBe(4);
  });

  it("en ny periode får ikke antallet fra den gamle", async () => {
    await syncPaidSeatsOnFree(db, owner);
    fake.sub("seats").end_date = "2028-07-20T22:00:00.000Z";
    fake.extraInvoices = [
      paidPeriod(200, {
        invoice_lines: [
          line(200, {
            period_start: "2027-07-21T00:00:00.000000Z",
            period_end: "2028-07-20T00:00:00.000000Z",
          }),
        ],
      }),
    ];
    await syncPaidSeatsOnFree(db, owner);
    expect(await usable()).toBe(2);
  });

  it("krediteres perioden, og faktureres den igen, består retten hele vejen", async () => {
    await syncPaidSeatsOnFree(db, owner);
    const credit = [
      paidPeriod(400, { status: "credited" }),
      paidPeriod(-400, { status: "creditnote" }),
    ];
    for (const status of ["issued", "paid"]) {
      fake.extraInvoices = [...credit, paidPeriod(400, { status })];
      await syncPaidSeatsOnFree(db, owner);
      expect(await usable()).toBe(4);
    }
    // Uden en ny faktura er pengene givet tilbage
    fake.extraInvoices = credit;
    await syncPaidSeatsOnFree(db, owner);
    expect(await usable()).toBe(0);
  });

  it("et tomt svar giver heller ingen ny ret", async () => {
    fake.subs.clear();
    expect(await syncPaidSeatsOnFree(db, owner)).toBe("unclear");
    expect(stored).toBeUndefined();
  });

  it("hele perioden er krediteret: retten bortfalder", async () => {
    await syncPaidSeatsOnFree(db, owner);
    fake.extraInvoices.push({
      status: "creditnote",
      invoice_lines: [line(-400)],
    });
    await syncPaidSeatsOnFree(db, owner);
    expect(stored).toBeUndefined();
  });
});
