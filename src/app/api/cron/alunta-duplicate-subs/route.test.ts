import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/cron/log-cron-run", () => ({
  withCronLogging: (_name: string, handler: (req: Request) => unknown) =>
    handler,
}));

const state = vi.hoisted(() => ({
  rows: [] as unknown[],
  stripeOnly: 0,
  orgs: [] as { id: string }[],
  users: [] as { id: string; email: string }[],
  aluntaSubs: [] as unknown[],
  aluntaCalls: 0,
  aluntaError: null as Error | null,
  networkError: null as Error | null,
  previousRun: undefined as
    | { metadata: unknown; errorMessage: string | null }
    | undefined,
}));

vi.mock("@/lib/db", () => ({
  db: {
    select: () => ({
      from: () => ({
        innerJoin: () => ({
          leftJoin: () => ({
            where: async () => [{ total: state.stripeOnly }],
          }),
        }),
      }),
    }),
    query: {
      subscriptions: { findMany: vi.fn(async () => state.rows) },
      users: { findMany: vi.fn(async () => state.users) },
      organizations: { findMany: vi.fn(async () => state.orgs) },
      cronJobLogs: { findFirst: vi.fn(async () => state.previousRun) },
    },
  },
}));
vi.mock("@/lib/alunta", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/alunta")>();
  return {
    AluntaApiError: actual.AluntaApiError,
    alunta: {
      subscriptions: {
        listAll: vi.fn(async () => {
          state.aluntaCalls++;
          if (state.aluntaError) throw state.aluntaError;
          return state.aluntaSubs;
        }),
      },
    },
    // Netværksfejl markeres inde i aluntaFetch; her står state.networkError
    // for en fejl, aluntaFetch har markeret.
    isAluntaUpstreamError: (err: unknown) =>
      (err !== null && err === state.networkError) ||
      actual.isAluntaUpstreamError(err),
  };
});

const { AluntaApiError } = await import("@/lib/alunta");

function aluntaError(status: number): Error {
  return new AluntaApiError(status, `Alunta API ${status}: Server Error`);
}
vi.mock("@/lib/notifications/admin", () => ({ notifyAdmin: vi.fn() }));

import { deletedUserEmail } from "@/lib/account-deletion";
import { notifyAdmin } from "@/lib/notifications/admin";
import { GET } from "./route";

type Result = {
  itemsProcessed: number;
  itemsFailed?: number;
  metadata?: Record<string, unknown>;
};
const run = () =>
  (GET as unknown as (r: Request) => Promise<Result>)(
    new Request("http://localhost/api/cron/alunta-duplicate-subs"),
  );

const liveRow = {
  id: "s1",
  userId: "u1",
  organizationId: null,
  aluntaCustomerId: "cust-1",
  aluntaSubscriptionId: "sub-1",
  status: "active",
  cancelAtPeriodEnd: false,
  currentPeriodEnd: null,
  storeProvider: null,
  storeStatus: null,
};

describe("alunta-duplicate-subs tæller opsagte uden for trit", () => {
  // db-mocken har ingen update: en skrivning ville få kørslen til at fejle.
  const ending = {
    uuid: "sub-1",
    status: "under_cancellation",
    end_date: new Date(Date.now() + 10 * 86_400_000).toISOString(),
    customer: { uuid: "cust-1" },
  };
  const none = {
    closedEarly: 0,
    pastDueWhileEnding: 0,
    endedStillOpen: 0,
    staleCancelFlag: 0,
  };

  beforeEach(() => {
    state.aluntaError = null;
    vi.stubEnv("ALUNTA_API_KEY", "cloud-key");
  });
  afterEach(() => {
    state.aluntaSubs = [];
    vi.unstubAllEnvs();
  });

  it.each([
    ["lukket for tidligt", { status: "canceled" }, {}, { closedEarly: 1 }],
    ["ubetalt", { status: "past_due" }, {}, { pastDueWhileEnding: 1 }],
    [
      "sluttet, men stadig åben",
      { cancelAtPeriodEnd: true },
      { status: "cancelled", end_date: "2026-01-01" },
      { endedStillOpen: 1 },
    ],
    [
      "slettet hos Alunta efter udløb",
      { cancelAtPeriodEnd: true, currentPeriodEnd: new Date("2026-01-01") },
      { uuid: "anden" },
      { endedStillOpen: 1 },
    ],
    [
      "gammelt flag på et løbende abonnement",
      { cancelAtPeriodEnd: true },
      { status: "active", end_date: null },
      { staleCancelFlag: 1 },
    ],
    ["løbende uden flag", {}, { status: "active", end_date: null }, {}],
    ["i trit", { cancelAtPeriodEnd: true }, {}, {}],
    [
      "slutdato passeret",
      { status: "canceled" },
      { end_date: "2026-01-01" },
      {},
    ],
    ["skiftet abonnement", { status: "canceled" }, { uuid: "gammel" }, {}],
    ["Gratis", { status: "free" }, {}, {}],
    [
      "købt i appen",
      { status: "canceled", storeProvider: "app_store", storeStatus: "active" },
      {},
      {},
    ],
  ])("%s", async (_n, row, remote, expected) => {
    state.rows = [{ ...liveRow, ...row }];
    state.aluntaSubs = [{ ...ending, ...remote }];
    vi.mocked(notifyAdmin).mockClear();
    expect((await run()).metadata?.cancellationDrift).toEqual({
      ...none,
      ...expected,
    });
    expect(notifyAdmin).toHaveBeenCalledTimes(
      "endedStillOpen" in expected ? 1 : 0,
    );
  });
});

describe("alunta-duplicate-subs tæller pladser uden plan (#1683)", () => {
  const customer = { uuid: "cust-1", external_customer_id: "org-1" };
  const base = {
    uuid: "sub-1",
    status: "active",
    end_date: null,
    plan: { uuid: "team" },
    customer,
  };
  const seats = {
    uuid: "seats-1",
    status: "active",
    end_date: null,
    plan: { uuid: "team-seats" },
    customer,
    currency: "DKK",
    interval: 1,
    effective_price: 9900,
  };
  const ending = { status: "under_cancellation", end_date: "2099-01-01" };
  const zero = {
    customers: 0,
    subscriptions: 0,
    monthlyMinorByCurrency: {},
    unpriced: 0,
  };
  const one = {
    ...zero,
    customers: 1,
    subscriptions: 1,
    monthlyMinorByCurrency: { DKK: 9900 },
  };

  beforeEach(() => {
    state.rows = [liveRow];
    state.orgs = [{ id: "org-1" }];
    state.users = [];
    state.aluntaError = null;
    vi.stubEnv("ALUNTA_API_KEY", "cloud-key");
    vi.stubEnv("ALUNTA_PLAN_TEAM_MONTHLY", "team");
    vi.stubEnv("ALUNTA_PLAN_TEAM_SEATS", "team-seats");
    vi.mocked(notifyAdmin).mockClear();
    for (const level of ["log", "warn", "error"] as const) {
      vi.spyOn(console, level).mockImplementation(() => {});
    }
  });
  afterEach(() => {
    state.aluntaSubs = [];
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });
  const count = async (...subs: unknown[]) => {
    state.aluntaSubs = subs;
    return (await run()).metadata?.seatsWithoutPlan;
  };
  const alerts = () =>
    vi.mocked(notifyAdmin).mock.calls.filter(([type]) => type === "seat_drift");

  it.each([
    ["planen løber", [base, seats]],
    ["planen starter senere", [{ ...base, status: "pending" }, seats]],
    [
      "pladserne er også opsagt",
      [
        { ...base, ...ending },
        { ...seats, ...ending },
      ],
    ],
    [
      "planen er slut, og de opsagte pladser løber ud",
      [
        { ...base, status: "cancelled" },
        { ...seats, ...ending },
      ],
    ],
    ["planen er slettet, og pladserne løber ud", [{ ...seats, ...ending }]],
    ["pladserne er sluttet", [{ ...seats, status: "cancelled" }]],
    [
      "pladserne kan kun kobles på external_customer_id",
      [
        { ...base, customer: undefined, external_customer_id: "org-1" },
        { ...seats, customer: { uuid: "x", external_customer_id: "org-1" } },
      ],
    ],
    [
      "en ukendt plan, vi selv er koblet til",
      [{ ...base, plan: { uuid: "gammel" } }, seats],
    ],
  ])("0, når %s", async (_n, subs) => {
    expect(await count(...subs)).toEqual(zero);
    expect(alerts()).toEqual([]);
  });

  it.each([
    ["under opsigelse", [{ ...base, ...ending }, seats]],
    ["sluttet", [{ ...base, status: "cancelled" }, seats]],
    ["slettet hos Alunta", [seats]],
    ["en anden kundes", [{ ...base, customer: { uuid: "cust-2" } }, seats]],
    ["et andet produkt", [{ ...base, uuid: "x", plan: { uuid: "x" } }, seats]],
  ])("tæller med, når planen er %s", async (_n, subs) => {
    expect(await count(...subs)).toEqual(one);
    expect(alerts()).toHaveLength(1);
  });

  describe("vores række er koblet direkte til pladserne (særaftale)", () => {
    const measure = async (row: Record<string, unknown>) => {
      state.rows = [{ ...liveRow, aluntaSubscriptionId: "seats-1", ...row }];
      state.aluntaSubs = [seats];
      return (await run()).metadata;
    };

    it.each([
      ["aktiv", {}],
      ["i restance", { status: "past_due" }],
      ["uden gemt kunde-id", { aluntaCustomerId: null }],
    ])("%s: tælles for sig og giver ingen besked", async (_n, row) => {
      expect(await measure(row)).toMatchObject({
        seatsLinkedToLiveRow: 1,
        seatsWithoutPlan: zero,
        seatsOfDeletedAccounts: zero,
      });
      expect(alerts()).toEqual([]);
    });

    it.each([
      ["lukket", { status: "canceled" }],
      ["Gratis", { status: "free" }],
      [
        "betalt i en butik",
        { storeProvider: "app_store", storeStatus: "active" },
      ],
    ])("%s: tælles som uden plan", async (_n, row) => {
      expect(await measure(row)).toMatchObject({
        seatsLinkedToLiveRow: 0,
        seatsWithoutPlan: one,
      });
      expect(alerts()).toHaveLength(1);
    });
  });

  it("tæller et abonnement, der står på to sider, én gang", async () => {
    expect(await count(seats, { ...seats })).toEqual(one);
    state.orgs = [];
    state.rows = [];
    await count(seats, { ...seats });
    expect((await run()).metadata?.seatsOfDeletedAccounts).toEqual(one);
    state.rows = [{ ...liveRow, aluntaSubscriptionId: "seats-1" }];
    expect((await run()).metadata?.seatsLinkedToLiveRow).toBe(1);
    state.rows = [];
    const { external_customer_id: _none, ...unknown } = customer;
    const byHand = { ...seats, customer: unknown };
    await count(byHand, { ...byHand });
    expect((await run()).metadata?.seatsWithUnknownOwner).toBe(1);
  });

  it("samler kunder og beløb pr. måned og valuta uden at nævne nogen", async () => {
    // Ingen lokale rækker: dublet-alarmen nævner selv abonnementernes id.
    state.rows = [];
    const other = {
      uuid: "cust-2",
      external_customer_id: "org-1",
      name: "Hemmelig ApS",
    };
    expect(
      await count(
        seats,
        { ...seats, uuid: "s2", interval: 12, effective_price: 100_000 },
        { ...seats, uuid: "s3", customer: other, currency: "EUR" },
        { ...seats, uuid: "s4", customer: other, effective_price: null },
      ),
    ).toEqual({
      customers: 2,
      subscriptions: 4,
      monthlyMinorByCurrency: { DKK: 18_233, EUR: 9900 },
      unpriced: 1,
    });
    const said = JSON.stringify([
      alerts(),
      ...(["log", "warn", "error"] as const).map(
        (level) => vi.mocked(console[level]).mock.calls,
      ),
    ]);
    expect(said).not.toMatch(/cust-|seats-1|org-1|Hemmelig/);
  });

  it("måler også, når ingen af vores rækker er aktive", async () => {
    state.rows = [];
    expect(await count(seats)).toEqual(one);
    expect(await count()).toEqual(zero);
  });

  it("står som ikke målt, når Alunta ikke svarer, eller planerne mangler", async () => {
    state.aluntaError = aluntaError(500);
    state.previousRun = undefined;
    expect(await count(seats)).toBe("ikke målt");
    state.aluntaError = null;
    vi.stubEnv("ALUNTA_PLAN_TEAM_SEATS", "");
    expect(await count(seats)).toBe("ikke målt");
    expect(alerts()).toEqual([]);
  });

  describe("kontoen er slettet hos os", () => {
    const measure = async (...subs: unknown[]) => {
      state.rows = [];
      await count(...subs);
      return (await run()).metadata;
    };
    const { external_customer_id: _none, ...noExternalId } = customer;

    it.each([
      ["organisationen er væk", [], []],
      [
        "brugeren er anonymiseret",
        [],
        [{ id: "org-1", email: deletedUserEmail("org-1") }],
      ],
    ])("%s: tælles, også når planen løber", async (_n, orgs, users) => {
      state.orgs = orgs;
      state.users = users;
      const yearly = { ...seats, interval: 12, effective_price: 118_800 };
      expect(await measure(base, yearly)).toMatchObject({
        seatsOfDeletedAccounts: one,
        seatsWithoutPlan: zero,
        seatsWithUnknownOwner: 0,
      });
      expect(alerts()[0][1].reason).toMatch(/^1 pladsabonnementer .* 1 kunder/);
      expect(JSON.stringify(alerts())).not.toMatch(/cust-|seats-1|org-1/);
    });

    it("en eksisterende bruger (ældre køb) er ikke slettet", async () => {
      state.orgs = [];
      state.users = [{ id: "org-1", email: "ejer@example.com" }];
      expect(await measure(base, seats)).toMatchObject({
        seatsOfDeletedAccounts: zero,
      });
    });

    it("uden vores id og med en ukendt kunde: ikke målt i stedet for 0", async () => {
      state.orgs = [];
      expect(
        await measure(base, { ...seats, customer: noExternalId }),
      ).toMatchObject({
        seatsOfDeletedAccounts: "ikke målt",
        seatsWithUnknownOwner: 1,
      });
      expect(alerts()).toEqual([]);
    });
  });
});

describe("alunta-duplicate-subs cron", () => {
  beforeEach(() => {
    state.rows = [liveRow];
    state.aluntaCalls = 0;
    state.aluntaError = null;
    state.networkError = null;
    state.previousRun = undefined;
    vi.stubEnv("ALUNTA_API_KEY", "");
    vi.stubEnv("STRIPE_SECRET_KEY", "");
    vi.stubEnv("STORE_BILLING_ENABLED", "");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("kalder aldrig Alunta uden ALUNTA_API_KEY, selv med live rækker", async () => {
    const res = await run();
    expect(res.itemsProcessed).toBe(0);
    expect(res.metadata).toMatchObject({ skipped: "alunta-disabled" });
    expect(state.aluntaCalls).toBe(0);
  });

  it("kalder aldrig Alunta når kun Stripe eller butikker er sat", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_x");
    vi.stubEnv("STORE_BILLING_ENABLED", "1");
    await run();
    expect(state.aluntaCalls).toBe(0);
  });

  it.each([
    ["ingen Alunta-rækker", [], null],
    ["almindelig kørsel", [liveRow], null],
    ["udfald hos Alunta", [liveRow], aluntaError(500)],
  ])("melder antallet med Stripe-id alene: %s", async (_n, rows, error) => {
    vi.stubEnv("ALUNTA_API_KEY", "cloud-key");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    state.rows = rows;
    state.aluntaError = error;
    state.stripeOnly = 2;
    expect((await run()).metadata?.stripeOnlyTimetrackRows).toBe(2);
  });

  it("afstemmer mod Alunta som i dag med Cloud-env", async () => {
    vi.stubEnv("ALUNTA_API_KEY", "cloud-key");
    const res = await run();
    expect(state.aluntaCalls).toBe(1);
    expect(res.itemsProcessed).toBe(1);
  });

  describe("når Alunta svarer 5xx/429 eller ikke svarer efter genforsøg (fejlspor 53)", () => {
    beforeEach(() => {
      vi.stubEnv("ALUNTA_API_KEY", "cloud-key");
      vi.spyOn(console, "warn").mockImplementation(() => {});
    });

    it("springer dagens afstemning over som partial uden at kaste", async () => {
      state.aluntaError = aluntaError(500);
      state.previousRun = { metadata: { duplicates: [] }, errorMessage: null };
      const res = await run();
      expect(res.itemsFailed).toBe(1);
      expect(res.metadata).toMatchObject({ upstreamError: 500 });
    });

    it("kaster (og når Sentry), når forrige kørsel også fejlede upstream", async () => {
      state.aluntaError = aluntaError(503);
      state.previousRun = {
        metadata: { upstreamError: 500 },
        errorMessage: null,
      };
      await expect(run()).rejects.toThrow("Alunta API 503");
    });

    it("kaster efter en eskaleret fejl dagen før", async () => {
      state.aluntaError = aluntaError(500);
      state.previousRun = {
        metadata: null,
        errorMessage: "Alunta API 500: Server Error",
      };
      await expect(run()).rejects.toThrow("Alunta API 500");
    });

    it("springer også over ved 429 efter genforsøg", async () => {
      state.aluntaError = aluntaError(429);
      const res = await run();
      expect(res.itemsFailed).toBe(1);
      expect(res.metadata).toMatchObject({ upstreamError: 429 });
    });

    it("springer også over, når Alunta slet ikke svarer", async () => {
      const err = new DOMException("The operation timed out.", "TimeoutError");
      state.aluntaError = err;
      state.networkError = err;
      const res = await run();
      expect(res.itemsFailed).toBe(1);
      expect(res.metadata).toMatchObject({ upstreamError: "TimeoutError" });
    });

    it("kaster, når forrige kørsel ikke fik svar fra Alunta", async () => {
      state.aluntaError = aluntaError(500);
      state.previousRun = {
        metadata: { upstreamError: "TypeError" },
        errorMessage: null,
      };
      await expect(run()).rejects.toThrow("Alunta API 500");
    });

    it("kaster efter en eskaleret 429 dagen før", async () => {
      state.aluntaError = aluntaError(500);
      state.previousRun = {
        metadata: null,
        errorMessage: "Alunta API 429: Too Many Attempts.",
      };
      await expect(run()).rejects.toThrow("Alunta API 500");
    });

    it("markerer en eskaleret netværksfejl, så næste kørsel genkender den", async () => {
      const err = new TypeError("fetch failed");
      state.aluntaError = err;
      state.networkError = err;
      state.previousRun = {
        metadata: { upstreamError: "TypeError" },
        errorMessage: null,
      };
      const thrown = await run().catch((e) => e);
      expect(thrown.cause).toBe(err);

      // Dagen efter: withCronLogging har kun gemt fejlbeskeden.
      const next = new DOMException("The operation timed out.", "TimeoutError");
      state.aluntaError = next;
      state.networkError = next;
      state.previousRun = { metadata: null, errorMessage: thrown.message };
      await expect(run()).rejects.toThrow("timed out");
    });

    it("kaster altid ved 4xx (fx forkert nøgle)", async () => {
      state.aluntaError = aluntaError(401);
      await expect(run()).rejects.toThrow("Alunta API 401");
    });
  });
});
