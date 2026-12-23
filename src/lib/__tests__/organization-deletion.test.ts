import { beforeEach, describe, expect, it, vi } from "vitest";

// Selvbetjening: ejeren sletter en hel organisation. Data slettes i én
// transaktion med samme FK-drevne blok som kontosletning, og Stripe-betalingen
// lukkes EFTER commit. Selve SQL-adfærden bevises mod Postgres i
// organization-deletion.integration.test.ts.

const mocks = vi.hoisted(() => ({
  calls: [] as string[],
  closeStripe: vi.fn(
    async (opts: {
      subscriptionIds: readonly string[];
      customerIds: readonly string[];
      context: string;
    }) => ({ canceled: [...opts.subscriptionIds], failed: [] as string[] }),
  ),
  aluntaCancel: vi.fn(async (_id: string) => ({})),
  purge: vi.fn(async (_keys: string[]) => 0),
}));

vi.mock("@/lib/billing/timewren-cancel", async (orig) => ({
  ...(await orig<typeof import("@/lib/billing/timewren-cancel")>()),
  closeTimewrenBillingForDeletedOrgs: (
    opts: Parameters<typeof mocks.closeStripe>[0],
  ) => {
    mocks.calls.push(`stripe:${opts.subscriptionIds.join(",")}`);
    return mocks.closeStripe(opts);
  },
}));
vi.mock("@/lib/alunta", () => ({
  alunta: { subscriptions: { cancel: mocks.aluntaCancel } },
}));
vi.mock("@/lib/storage/user-uploads", () => ({
  collectUserStorageKeys: vi.fn(async () => ["org/a.png"]),
  purgeStorageKeys: (keys: string[]) => {
    mocks.calls.push("purge");
    return mocks.purge(keys);
  },
}));

const { deleteOrganizationCompletely, buildOrganizationDeletionSql } =
  await import("@/lib/organization-deletion");

type Sub = {
  status: string;
  stripeSubscriptionId?: string | null;
  stripeCustomerId?: string | null;
  aluntaSubscriptionId?: string | null;
  storeProvider?: string | null;
  storeStatus?: string | null;
  storeOriginalTransactionId?: string | null;
};

function fakeDb({
  role = "owner",
  name = "Acme ApS",
  subs = [] as Sub[],
  failDeletion = false,
}: {
  role?: string | null;
  name?: string;
  subs?: Sub[];
  /** Sletnings-SQL'en fejler (fx ejerskifte under låsen): rollback. */
  failDeletion?: boolean;
} = {}) {
  const executed: string[] = [];
  return {
    executed,
    db: {
      query: {
        organizations: {
          findFirst: vi.fn(async () => ({ id: "org_1", name })),
        },
        members: {
          findFirst: vi.fn(async () => (role ? { role } : undefined)),
        },
        subscriptions: { findMany: vi.fn(async () => subs) },
      },
      // Som Drizzle: commit først, når callbacken er færdig; kaster den, rulles
      // der tilbage, og transaktionen kaster videre.
      async transaction(run: (tx: unknown) => Promise<void>) {
        await run({
          query: { subscriptions: { findMany: vi.fn(async () => subs) } },
          execute: async (q: unknown) => {
            const text = JSON.stringify(q);
            executed.push(text);
            if (failDeletion && text.includes("DO $orgdeletion$")) {
              throw new Error("Brugeren er ikke ejer af org");
            }
          },
        });
        mocks.calls.push("commit");
      },
    },
  };
}

const input = {
  organizationId: "org_1",
  userId: "user_1",
  confirmName: "Acme ApS",
};

describe("deleteOrganizationCompletely", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.calls.length = 0;
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});
  });

  it("sletter i én transaktion og lukker Stripe-betalingen efter commit", async () => {
    const { db } = fakeDb({
      subs: [
        {
          status: "trialing",
          stripeSubscriptionId: "sub_tw",
          stripeCustomerId: "cus_tw",
        },
      ],
    });
    await expect(
      deleteOrganizationCompletely(db as never, input),
    ).resolves.toEqual({ outcome: "deleted" });
    expect(mocks.calls).toEqual(["commit", "stripe:sub_tw", "purge"]);
    // Kunden slås også op i Stripe (også på organisations-id, når der ingen
    // lokal række er): et checkout fra en anden fane kan være betalt uden at
    // være skrevet lokalt endnu.
    expect(mocks.closeStripe).toHaveBeenCalledWith({
      subscriptionIds: ["sub_tw"],
      customerIds: ["cus_tw"],
      organizationIds: ["org_1"],
      context: "Organization Deletion",
    });
  });

  it("en sletning, der rulles tilbage, opsiger intet og sletter ingen filer", async () => {
    const { db } = fakeDb({
      subs: [{ status: "active", stripeSubscriptionId: "sub_tw" }],
      failDeletion: true,
    });
    await expect(
      deleteOrganizationCompletely(db as never, input),
    ).rejects.toThrow("ikke ejer");
    expect(mocks.calls).toEqual([]);
    expect(mocks.closeStripe).not.toHaveBeenCalled();
    expect(mocks.purge).not.toHaveBeenCalled();
  });

  it("kun en ejer kan slette", async () => {
    for (const role of ["admin", "member", null]) {
      const { db } = fakeDb({ role });
      await expect(
        deleteOrganizationCompletely(db as never, input),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    expect(mocks.calls).toEqual([]);
  });

  it("navnet skal passe", async () => {
    const { db } = fakeDb();
    await expect(
      deleteOrganizationCompletely(db as never, {
        ...input,
        confirmName: "Acme",
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(mocks.calls).toEqual([]);
  });

  it.each([
    ["active", "active"],
    // billing_retry og paused gemmes som canceled, men butikken prøver
    // stadig at trække betalingen.
    ["billing_retry", "canceled"],
    ["paused", "canceled"],
    ["grace_period", "active"],
  ])(
    "et butiksabonnement i %s skal være udløbet først",
    async (storeStatus, status) => {
      const { db } = fakeDb({
        subs: [
          {
            status,
            storeProvider: "apple",
            storeStatus,
            storeOriginalTransactionId: "tx_1",
          },
        ],
      });
      await expect(
        deleteOrganizationCompletely(db as never, input),
      ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
      expect(mocks.calls).toEqual([]);
    },
  );

  it.each(["expired", "revoked"])(
    "et butiksabonnement i %s blokerer ikke",
    async (storeStatus) => {
      const { db } = fakeDb({
        subs: [{ status: "canceled", storeProvider: "google", storeStatus }],
      });
      await expect(
        deleteOrganizationCompletely(db as never, input),
      ).resolves.toEqual({ outcome: "deleted" });
    },
  );

  it("Alunta-abonnementer (TimeTrack) annulleres også", async () => {
    const { db } = fakeDb({
      subs: [{ status: "active", aluntaSubscriptionId: "al_1" }],
    });
    await deleteOrganizationCompletely(db as never, input);
    expect(mocks.aluntaCancel).toHaveBeenCalledWith("al_1");
  });
});

describe("buildOrganizationDeletionSql", () => {
  it("afviser id'er, der ikke er sikre at indsætte", () => {
    expect(() => buildOrganizationDeletionSql("org'1", "user_1")).toThrow();
    expect(() => buildOrganizationDeletionSql("org_1", "u;--")).toThrow();
  });
});
