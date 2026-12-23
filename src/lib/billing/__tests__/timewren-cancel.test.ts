import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  cancelOrphanedTimewrenSubscriptions,
  closeTimewrenBillingForDeletedOrgs,
} from "../timewren-cancel";

// Afstemningen er genforsøget for opsigelser ved sletning: Stripe er den
// varige kilde, og et løbende TimeWren-abonnement, hvis organisation ikke
// findes, opsiges, indtil Stripe bekræfter.

type Sub = { id: string; status: string; metadata: Record<string, string> };

function fakeStripe(subs: Sub[]) {
  const calls: string[] = [];
  const cancel = vi.fn(async (id: string, _opts?: unknown) => {
    calls.push(`cancel:${id}`);
    return {};
  });
  return {
    calls,
    cancel,
    stripe: {
      subscriptions: {
        list: () => ({
          async *[Symbol.asyncIterator]() {
            yield* subs;
          },
        }),
        retrieve: async (id: string) => subs.find((s) => s.id === id),
        cancel,
      },
    },
  };
}

function fakeDb(existingOrgs: string[]) {
  return {
    select: () => ({
      from: () => ({
        where: async () => existingOrgs.map((id) => ({ id })),
      }),
    }),
  };
}

describe("cancelOrphanedTimewrenSubscriptions", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});
  });

  it("opsiger kun løbende TimeWren-abonnementer for organisationer, der ikke findes", async () => {
    const { stripe, calls, cancel } = fakeStripe([
      {
        id: "sub_live",
        status: "active",
        metadata: { brand: "timewren", organizationId: "org_live" },
      },
      {
        id: "sub_orphan",
        status: "trialing",
        metadata: { brand: "timewren", organizationId: "org_gone" },
      },
      {
        id: "sub_orphan_unpaid",
        status: "past_due",
        metadata: { brand: "timewren", organizationId: "org_gone2" },
      },
      {
        id: "sub_done",
        status: "canceled",
        metadata: { brand: "timewren", organizationId: "org_gone" },
      },
      {
        id: "sub_other",
        status: "active",
        metadata: { brand: "desktop", organizationId: "org_gone" },
      },
      { id: "sub_nometa", status: "active", metadata: { brand: "timewren" } },
    ]);
    const res = await cancelOrphanedTimewrenSubscriptions(
      fakeDb(["org_live"]) as never,
      stripe as never,
    );
    expect(calls).toEqual(["cancel:sub_orphan", "cancel:sub_orphan_unpaid"]);
    expect(cancel).toHaveBeenCalledWith("sub_orphan", {
      invoice_now: false,
      prorate: false,
    });
    expect(res).toMatchObject({
      orphaned: 2,
      canceled: ["sub_orphan", "sub_orphan_unpaid"],
      failed: [],
    });
  });

  it("melder en fejlet opsigelse, så næste kørsel prøver igen", async () => {
    const { stripe, cancel } = fakeStripe([
      {
        id: "sub_orphan",
        status: "active",
        metadata: { brand: "timewren", organizationId: "org_gone" },
      },
    ]);
    cancel.mockRejectedValueOnce(new Error("503"));
    const res = await cancelOrphanedTimewrenSubscriptions(
      fakeDb([]) as never,
      stripe as never,
    );
    expect(res.failed).toEqual(["sub_orphan"]);
  });

  it("intet at gøre, når alle organisationer findes", async () => {
    const { stripe, cancel } = fakeStripe([
      {
        id: "sub_live",
        status: "active",
        metadata: { brand: "timewren", organizationId: "org_live" },
      },
    ]);
    const res = await cancelOrphanedTimewrenSubscriptions(
      fakeDb(["org_live"]) as never,
      stripe as never,
    );
    expect(cancel).not.toHaveBeenCalled();
    expect(res.orphaned).toBe(0);
  });

  it("udløber åbne TimeWren-checkouts for slettede organisationer og prøver et fejlet udløb igen ved næste kørsel", async () => {
    const { stripe } = fakeStripe([]);
    const expired: string[] = [];
    const sessions = [
      {
        id: "cs_gone",
        metadata: { brand: "timewren", organizationId: "org_gone" },
      },
      {
        id: "cs_live",
        metadata: { brand: "timewren", organizationId: "org_live" },
      },
      {
        id: "cs_other_brand",
        metadata: { brand: "desktop", organizationId: "org_gone" },
      },
      {
        id: "cs_503",
        metadata: { brand: "timewren", organizationId: "org_x" },
      },
    ];
    const checkout = {
      sessions: {
        list: (params: { status?: string }) => {
          expect(params.status).toBe("open");
          return {
            async *[Symbol.asyncIterator]() {
              yield* sessions;
            },
          };
        },
        expire: async (id: string) => {
          if (id === "cs_503") throw new Error("503");
          expired.push(id);
          return {};
        },
        // Stadig åben efter 503: tæller som fejlet.
        retrieve: async () => ({ status: "open" }),
      },
    };
    const res = await cancelOrphanedTimewrenSubscriptions(
      fakeDb(["org_live"]) as never,
      { ...stripe, checkout } as never,
    );
    expect(expired).toEqual(["cs_gone"]);
    expect(res.expiredCheckouts).toEqual(["cs_gone"]);
    expect(res.failedCheckouts).toEqual(["cs_503"]);
  });

  describe("de to opslag fejler uafhængigt af hinanden", () => {
    const orphanSub = {
      id: "sub_orphan",
      status: "active",
      metadata: { brand: "timewren", organizationId: "org_gone" },
    };
    const failingList = () => ({
      // biome-ignore lint/correctness/useYield: listen fejler før første side
      async *[Symbol.asyncIterator]() {
        throw new Error("503 list");
      },
    });
    function fakeCheckout(failList: boolean) {
      const expire = vi.fn(async (_id: string) => ({}));
      const checkout = {
        sessions: {
          list: () =>
            failList
              ? failingList()
              : {
                  async *[Symbol.asyncIterator]() {
                    yield {
                      id: "cs_gone",
                      metadata: { brand: "timewren", organizationId: "org_x" },
                    };
                  },
                },
          expire,
          retrieve: async () => ({ status: "open" }),
        },
      };
      return { checkout, expire };
    }

    it("checkout-listen fejler: abonnementet opsiges stadig, og fejlen kastes", async () => {
      const { stripe, cancel } = fakeStripe([orphanSub]);
      const { checkout, expire } = fakeCheckout(true);
      await expect(
        cancelOrphanedTimewrenSubscriptions(
          fakeDb([]) as never,
          { ...stripe, checkout } as never,
        ),
      ).rejects.toThrow(/1 opslag i Stripe fejlede/);
      expect(cancel).toHaveBeenCalledWith("sub_orphan", expect.anything());
      expect(expire).not.toHaveBeenCalled();
    });

    it("abonnementslisten fejler: checkoutet udløbes stadig, og fejlen kastes", async () => {
      const { stripe, cancel } = fakeStripe([]);
      stripe.subscriptions.list = failingList as never;
      const { checkout, expire } = fakeCheckout(false);
      await expect(
        cancelOrphanedTimewrenSubscriptions(
          fakeDb([]) as never,
          { ...stripe, checkout } as never,
        ),
      ).rejects.toThrow(/1 opslag i Stripe fejlede/);
      expect(expire).toHaveBeenCalledWith("cs_gone");
      expect(cancel).not.toHaveBeenCalled();
    });

    it("abonnementslisten fejler, og udløbet fejler: det fejlede checkout er med i den kastede fejl", async () => {
      const { stripe } = fakeStripe([]);
      stripe.subscriptions.list = failingList as never;
      const { checkout, expire } = fakeCheckout(false);
      expire.mockRejectedValueOnce(new Error("503 expire"));
      const err = await cancelOrphanedTimewrenSubscriptions(
        fakeDb([]) as never,
        { ...stripe, checkout } as never,
      ).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(AggregateError);
      const agg = err as AggregateError;
      expect(agg.message).toMatch(/0 opsigelse\(r\) og 1 udløb fejlede/);
      expect(agg.errors.map((e: Error) => e.message)).toEqual([
        "503 list",
        "1 checkout(s) kunne ikke udløbes: cs_gone",
      ]);
    });

    it("checkout-listen fejler, og opsigelsen fejler: det fejlede abonnement er med i den kastede fejl", async () => {
      const { stripe, cancel } = fakeStripe([orphanSub]);
      cancel.mockRejectedValueOnce(new Error("503 cancel"));
      const { checkout } = fakeCheckout(true);
      const err = await cancelOrphanedTimewrenSubscriptions(
        fakeDb([]) as never,
        { ...stripe, checkout } as never,
      ).catch((e: unknown) => e);
      const agg = err as AggregateError;
      expect(agg.message).toMatch(/1 opsigelse\(r\) og 0 udløb fejlede/);
      expect(agg.errors.map((e: Error) => e.message)).toEqual([
        "503 list",
        "1 TimeWren-abonnement(er) kunne ikke opsiges: sub_orphan",
      ]);
    });

    it("begge lykkes: begge handlinger udføres, og intet kastes", async () => {
      const { stripe, cancel } = fakeStripe([orphanSub]);
      const { checkout, expire } = fakeCheckout(false);
      const res = await cancelOrphanedTimewrenSubscriptions(
        fakeDb([]) as never,
        { ...stripe, checkout } as never,
      );
      expect(cancel).toHaveBeenCalledWith("sub_orphan", expect.anything());
      expect(expire).toHaveBeenCalledWith("cs_gone");
      expect(res).toMatchObject({
        canceled: ["sub_orphan"],
        failed: [],
        expiredCheckouts: ["cs_gone"],
        failedCheckouts: [],
      });
    });
  });
});

describe("closeTimewrenBillingForDeletedOrgs", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});
  });

  function billingStripe(opts: {
    searchFinds?: { id: string; metadata: Record<string, string> }[];
    expireFails?: boolean;
    statusAfterFailedExpire?: string;
  }) {
    const calls: string[] = [];
    return {
      calls,
      stripe: {
        customers: {
          search: async ({ query }: { query: string }) => {
            calls.push(`search:${query}`);
            return { data: opts.searchFinds ?? [] };
          },
        },
        checkout: {
          sessions: {
            list: async ({ customer }: { customer: string }) => {
              calls.push(`list:${customer}`);
              return {
                data: [
                  {
                    id: `cs_${customer}`,
                    metadata: { brand: "timewren" },
                  },
                ],
              };
            },
            expire: async (id: string) => {
              calls.push(`expire:${id}`);
              if (opts.expireFails) throw new Error("503");
              return {};
            },
            retrieve: async () => ({
              status: opts.statusAfterFailedExpire ?? "open",
            }),
          },
        },
        subscriptions: {
          list: async () => ({ data: [] }),
          retrieve: async () => ({ status: "canceled" }),
          cancel: async () => ({}),
        },
      },
    };
  }

  it("finder kunden på organisations-id, når der ingen lokal række er, og udløber dens checkout", async () => {
    const { stripe, calls } = billingStripe({
      searchFinds: [
        { id: "cus_new", metadata: { brand: "timewren" } },
        { id: "cus_desktop", metadata: { brand: "desktop" } },
      ],
    });
    const res = await closeTimewrenBillingForDeletedOrgs(
      {
        subscriptionIds: [],
        customerIds: [],
        organizationIds: ["org_1"],
        context: "Test",
      },
      stripe as never,
    );
    expect(calls).toEqual([
      "search:metadata['organizationId']:'org_1'",
      "list:cus_new",
      "expire:cs_cus_new",
    ]);
    expect(res.failedCheckouts).toEqual([]);
  });

  it("melder et udløb, der fejler og lader sessionen stå åben, som fejlet", async () => {
    const { stripe } = billingStripe({ expireFails: true });
    const res = await closeTimewrenBillingForDeletedOrgs(
      { subscriptionIds: [], customerIds: ["cus_1"], context: "Test" },
      stripe as never,
    );
    expect(res.failedCheckouts).toEqual(["cs_cus_1"]);
  });

  it("et udløb, der fejler, fordi sessionen allerede er gennemført, er ikke en fejl", async () => {
    const { stripe } = billingStripe({
      expireFails: true,
      statusAfterFailedExpire: "complete",
    });
    const res = await closeTimewrenBillingForDeletedOrgs(
      { subscriptionIds: [], customerIds: ["cus_1"], context: "Test" },
      stripe as never,
    );
    expect(res.failedCheckouts).toEqual([]);
  });

  it("slår aldrig et usikkert organisations-id op i søgningen", async () => {
    const { stripe, calls } = billingStripe({});
    await closeTimewrenBillingForDeletedOrgs(
      {
        subscriptionIds: [],
        customerIds: [],
        organizationIds: ["org' OR '1"],
        context: "Test",
      },
      stripe as never,
    );
    expect(calls).toEqual([]);
  });
});
