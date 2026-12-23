import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Privatlivsteksten lover, at købsdata slettes sammen med kontoen. Appen
// logger ind i RevenueCat med kontoens id, så kunden skal slettes i begge
// brands' projekter, efter at kontoen er væk. En fejl hos RevenueCat må aldrig
// vælte sletningen.

vi.mock("@/lib/auth/apple", () => ({
  exchangeAppleAuthorizationCode: vi.fn(async () => null),
  collectAppleTokens: vi.fn(async () => []),
  revokeAppleTokens: vi.fn(async () => undefined),
}));
vi.mock("@/lib/integrations/google-calendar-revoke", () => ({
  lockGoogleCalendarRows: vi.fn(async () => []),
  planGoogleCalendarRevokes: vi.fn(async () => []),
  executeGoogleCalendarRevokes: vi.fn(async () => undefined),
}));
vi.mock("@/lib/alunta", () => ({
  alunta: { subscriptions: { cancel: vi.fn() } },
}));
vi.mock("@/lib/storage/user-uploads", () => ({
  purgeUserUploads: vi.fn(async () => 0),
  collectUserStorageKeys: vi.fn(async () => []),
  purgeStorageKeys: vi.fn(async () => 0),
}));

const { deleteUserAccountCompletely } = await import("@/lib/account-deletion");

function fakeDb() {
  const db = {
    query: {
      members: {
        findMany: vi.fn(async () => [
          { userId: "user_1", organizationId: "org_1" },
        ]),
      },
      subscriptions: { findMany: vi.fn(async () => []) },
      accounts: { findMany: vi.fn(async () => []) },
    },
    execute: vi.fn(async () => undefined),
  };
  return {
    ...db,
    async transaction(run: (tx: unknown) => Promise<void>) {
      const selection = {
        from: () => selection,
        innerJoin: () => selection,
        where: () => selection,
      };
      await run({
        execute: db.execute,
        query: db.query,
        select: () => selection,
        insert: () => ({
          select: () => ({ onConflictDoNothing: async () => {} }),
        }),
      });
    },
  };
}

function logged(spy: { mock: { calls: unknown[][] } }): string[] {
  return spy.mock.calls.map((c) => c.map(String).join(" "));
}

describe("deleteUserAccountCompletely: RevenueCat-kunden", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let error: { mock: { calls: unknown[][] } };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("REVENUECAT_TIMETRACK_API_KEY", "sk_tt_hemmelig");
    vi.stubEnv("REVENUECAT_TIMETRACK_PROJECT_ID", "proj39641274");
    vi.stubEnv("REVENUECAT_TIMEWREN_API_KEY", "sk_tw_hemmelig");
    vi.stubEnv("REVENUECAT_TIMEWREN_PROJECT_ID", "proj5e8178ec");
    fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("sletter kunden i begge projekter, efter at kontoen er slettet", async () => {
    const db = fakeDb();
    await expect(
      deleteUserAccountCompletely(db as never, "user_1"),
    ).resolves.toEqual({ outcome: "deleted" });

    const calls = fetchMock.mock.calls.map(([url, init]) => [
      String(url),
      (init as RequestInit).method,
      ((init as RequestInit).headers as Record<string, string>).Authorization,
    ]);
    expect(calls).toEqual([
      [
        "https://api.revenuecat.com/v2/projects/proj39641274/customers/user_1",
        "DELETE",
        "Bearer sk_tt_hemmelig",
      ],
      [
        "https://api.revenuecat.com/v2/projects/proj5e8178ec/customers/user_1",
        "DELETE",
        "Bearer sk_tw_hemmelig",
      ],
    ]);
    const lastExecute = db.execute.mock.invocationCallOrder.at(-1);
    const [firstFetch] = fetchMock.mock.invocationCallOrder;
    expect(lastExecute).toBeLessThan(firstFetch);
    expect(error).not.toHaveBeenCalled();
  });

  it("en kunde, der ikke findes (404), er ingen fejl", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 404 }));
    await deleteUserAccountCompletely(fakeDb() as never, "user_1");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(error).not.toHaveBeenCalled();
  });

  it("svarer RevenueCat med en fejl, gennemføres sletningen, og fejlen logges uden nøglen", async () => {
    fetchMock.mockResolvedValue(
      new Response("intern fejl med detaljer", { status: 500 }),
    );
    const db = fakeDb();
    await expect(
      deleteUserAccountCompletely(db as never, "user_1"),
    ).resolves.toEqual({ outcome: "deleted" });
    expect(db.execute).toHaveBeenCalledTimes(3); // checkout-lås + sletning + udfald
    const lines = logged(error);
    expect(
      lines.filter((l) => l.includes("MANUEL OPFØLGNING") && l.includes("500")),
    ).toHaveLength(2);
    expect(lines.some((l) => l.includes("sk_"))).toBe(false);
    expect(lines.some((l) => l.includes("intern fejl"))).toBe(false);
  });

  it("kaster kaldet (netværk/timeout), gennemføres sletningen alligevel", async () => {
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));
    await expect(
      deleteUserAccountCompletely(fakeDb() as never, "user_1"),
    ).resolves.toEqual({ outcome: "deleted" });
    expect(logged(error).some((l) => l.includes("TypeError"))).toBe(true);
  });

  it("demo-oprydningen (skipRevenueCat) kalder ikke RevenueCat", async () => {
    await expect(
      deleteUserAccountCompletely(fakeDb() as never, "user_1", {
        skipRevenueCat: true,
      }),
    ).resolves.toEqual({ outcome: "deleted" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("uden nøgle springes RevenueCat over, og det logges, når webhooken er sat op", async () => {
    vi.stubEnv("REVENUECAT_TIMETRACK_API_KEY", "");
    vi.stubEnv("REVENUECAT_TIMEWREN_API_KEY", "");
    vi.stubEnv("REVENUECAT_TIMETRACK_WEBHOOK_SECRET", "whsec");
    vi.stubEnv("REVENUECAT_TIMETRACK_IOS_APP_ID", "app_ios");
    vi.stubEnv("REVENUECAT_TIMETRACK_ANDROID_APP_ID", "app_android");
    await expect(
      deleteUserAccountCompletely(fakeDb() as never, "user_1"),
    ).resolves.toEqual({ outcome: "deleted" });
    expect(fetchMock).not.toHaveBeenCalled();
    const lines = logged(error).filter((l) => l.includes("MANUEL OPFØLGNING"));
    expect(
      lines.filter((l) => l.includes("REVENUECAT_TIMETRACK")),
    ).toHaveLength(1);
    expect(lines.some((l) => l.includes("REVENUECAT_TIMEWREN"))).toBe(false);
  });

  it("en blokeret sletning rører ikke RevenueCat", async () => {
    const db = fakeDb();
    db.query.subscriptions.findMany.mockResolvedValue([
      {
        userId: "user_1",
        organizationId: "org_1",
        status: "active",
        storeProvider: "apple",
        storeStatus: "active",
      },
    ] as never);
    await expect(
      deleteUserAccountCompletely(db as never, "user_1"),
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
