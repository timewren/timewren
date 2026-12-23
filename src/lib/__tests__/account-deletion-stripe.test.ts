import { beforeEach, describe, expect, it, vi } from "vitest";

// TimeWren Cloud betaler med Stripe. Sletter kunden sin konto, og forsvinder
// arbejdsområdet med (solo-org), skal Stripe-abonnementet stoppes, ellers
// bliver kortet ved med at blive trukket, og kunden må skrive til os.

const mocks = vi.hoisted(() => ({
  retrieve: vi.fn(async (_id: string) => ({ status: "active" })),
  cancel: vi.fn(async (_id: string, _opts?: unknown) => ({})),
  calls: [] as string[],
  openCheckouts: [] as { id: string; metadata: Record<string, string> }[],
  stripeSubs: [] as {
    id: string;
    status: string;
    metadata: Record<string, string>;
  }[],
}));

vi.mock("@/lib/integrations/google-calendar-revoke", () => ({
  lockGoogleCalendarRows: vi.fn(async () => []),
  planGoogleCalendarRevokes: vi.fn(async () => []),
  executeGoogleCalendarRevokes: vi.fn(async () => undefined),
}));
vi.mock("@/lib/alunta", () => ({
  alunta: {
    subscriptions: { cancel: vi.fn(), listAll: vi.fn(async () => []) },
  },
}));
vi.mock("@/lib/storage/user-uploads", () => ({
  purgeUserUploads: vi.fn(async () => 0),
  collectUserStorageKeys: vi.fn(async () => []),
  purgeStorageKeys: vi.fn(async () => 0),
}));
vi.mock("@/lib/stripe", () => ({
  getStripe: () => ({
    checkout: {
      sessions: {
        list: async ({ customer }: { customer: string }) => {
          mocks.calls.push(`checkouts:${customer}`);
          return { data: mocks.openCheckouts };
        },
        expire: async (id: string) => {
          mocks.calls.push(`expire:${id}`);
          return {};
        },
      },
    },
    subscriptions: {
      list: async ({ customer }: { customer: string }) => {
        mocks.calls.push(`subs:${customer}`);
        return { data: mocks.stripeSubs };
      },
      retrieve: (id: string) => {
        mocks.calls.push(`retrieve:${id}`);
        return mocks.retrieve(id);
      },
      cancel: (id: string, opts?: unknown) => {
        mocks.calls.push(`cancel:${id}`);
        return mocks.cancel(id, opts);
      },
    },
  }),
}));

const { deleteUserAccountCompletely } = await import("@/lib/account-deletion");

type SubRow = {
  userId: string;
  organizationId: string | null;
  status: string;
  stripeSubscriptionId?: string | null;
  stripeCustomerId?: string | null;
  storeProvider?: string | null;
};

function fakeDb(
  subs: SubRow[],
  members = [{ userId: "user_1", organizationId: "org_1", role: "owner" }],
  { failDeletion = false } = {},
) {
  const executed: string[] = [];
  const execute = vi.fn(async (q: unknown) => {
    const text = JSON.stringify(q);
    executed.push(text);
    if (failDeletion && text.includes("DO $deletion$")) {
      throw new Error("afbrudt");
    }
    return undefined;
  });
  const selection = {
    from: () => selection,
    innerJoin: () => selection,
    where: async () => [],
  };
  const query = {
    members: { findMany: vi.fn(async () => members) },
    subscriptions: { findMany: vi.fn(async () => subs) },
    accounts: { findMany: vi.fn(async () => []) },
  };
  return {
    query,
    execute,
    executed,
    select: () => selection,
    // Som Drizzle: commit først, når callbacken er færdig; kaster den, rulles
    // der tilbage, og transaktionen kaster videre.
    async transaction(run: (tx: unknown) => Promise<void>) {
      await run({ query, execute, select: () => selection });
      mocks.calls.push("commit");
    },
  };
}

describe("deleteUserAccountCompletely: TimeWren-abonnement i Stripe", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.calls.length = 0;
    mocks.openCheckouts = [];
    mocks.stripeSubs = [];
    mocks.retrieve.mockImplementation(async () => ({ status: "active" }));
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});
  });

  it("opsiger solo-org'ens abonnement straks, efter sletningen", async () => {
    const db = fakeDb([
      {
        userId: "user_1",
        organizationId: "org_1",
        status: "trialing",
        stripeSubscriptionId: "sub_tw_1",
      },
    ]);
    await expect(
      deleteUserAccountCompletely(db as never, "user_1"),
    ).resolves.toEqual({ outcome: "deleted" });
    expect(mocks.calls).toEqual([
      "commit",
      "retrieve:sub_tw_1",
      "cancel:sub_tw_1",
    ]);
    expect(mocks.cancel).toHaveBeenCalledWith("sub_tw_1", {
      invoice_now: false,
      prorate: false,
    });
  });

  it("en sletning, der rulles tilbage, opsiger intet", async () => {
    const db = fakeDb(
      [
        {
          userId: "user_1",
          organizationId: "org_1",
          status: "active",
          stripeSubscriptionId: "sub_tw_1",
          stripeCustomerId: "cus_1",
        },
      ],
      undefined,
      { failDeletion: true },
    );
    await expect(
      deleteUserAccountCompletely(db as never, "user_1"),
    ).rejects.toThrow("afbrudt");
    expect(mocks.calls).toEqual([]);
    expect(mocks.cancel).not.toHaveBeenCalled();
  });

  it("finder abonnementer, Stripe kender, men den lokale række mangler, og udløber åbne checkouts", async () => {
    mocks.openCheckouts = [
      { id: "cs_open", metadata: { brand: "timewren" } },
      { id: "cs_other", metadata: { brand: "desktop" } },
    ];
    mocks.stripeSubs = [
      // Betalt i en anden fane; webhooken har ikke skrevet den endnu
      { id: "sub_new", status: "trialing", metadata: { brand: "timewren" } },
      { id: "sub_gone", status: "canceled", metadata: { brand: "timewren" } },
      { id: "sub_x", status: "active", metadata: { brand: "other" } },
    ];
    const db = fakeDb([
      {
        userId: "user_1",
        organizationId: "org_1",
        status: "free",
        stripeSubscriptionId: null,
        stripeCustomerId: "cus_1",
      },
    ]);
    await deleteUserAccountCompletely(db as never, "user_1");
    expect(mocks.calls).toEqual([
      "commit",
      "checkouts:cus_1",
      "expire:cs_open",
      "subs:cus_1",
      "retrieve:sub_new",
      "cancel:sub_new",
    ]);
  });

  it("rører ikke et teams abonnement, når et medlem sletter sig", async () => {
    const db = fakeDb(
      [
        {
          userId: "owner_2",
          organizationId: "org_team",
          status: "active",
          stripeSubscriptionId: "sub_team",
        },
      ],
      [
        { userId: "user_1", organizationId: "org_team", role: "member" },
        { userId: "owner_2", organizationId: "org_team", role: "owner" },
      ],
    );
    await deleteUserAccountCompletely(db as never, "user_1");
    expect(mocks.cancel).not.toHaveBeenCalled();
  });

  it("springer et allerede opsagt abonnement over", async () => {
    mocks.retrieve.mockImplementation(async () => ({ status: "canceled" }));
    const db = fakeDb([
      {
        userId: "user_1",
        organizationId: "org_1",
        status: "free",
        stripeSubscriptionId: "sub_old",
      },
    ]);
    await deleteUserAccountCompletely(db as never, "user_1");
    expect(mocks.cancel).not.toHaveBeenCalled();
  });

  it("fejler Stripe, er kontoen stadig slettet, og id'et logges til afstemningen", async () => {
    mocks.cancel.mockRejectedValue(
      Object.assign(new Error("kunde@example.dk"), { name: "StripeAPIError" }),
    );
    const db = fakeDb([
      {
        userId: "user_1",
        organizationId: "org_1",
        status: "active",
        stripeSubscriptionId: "sub_tw_2",
      },
    ]);
    await expect(
      deleteUserAccountCompletely(db as never, "user_1"),
    ).resolves.toEqual({ outcome: "deleted" });
    const logged = JSON.stringify(vi.mocked(console.error).mock.calls);
    expect(logged).toContain("timewren-orphan-subs");
    expect(logged).toContain("sub_tw_2");
    expect(logged).not.toContain("kunde@example.dk");
  });
});
