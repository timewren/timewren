/**
 * Alle token-mutationer i extension-routeren skal gennem skrivegrænsen, så et
 * lækket token ikke kan masse-redigere eller slette registreringer (#1305).
 * Testen gennemløber routeren selv: en ny mutation på `publicProcedure` fejler.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const check = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/utils/rate-limiter", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/utils/rate-limiter")>()),
  rateLimiter: { check },
}));

import { extensionRouter } from "../extension";

/** Kræver web-session, ikke extension-token. */
const SESSION_MUTATIONS = ["generateToken", "revokeToken"];

const mutations = Object.entries(extensionRouter._def.procedures)
  .filter(([, p]) => (p._def as { type: string }).type === "mutation")
  .map(([name]) => name);
const tokenMutations = mutations.filter((n) => !SESSION_MUTATIONS.includes(n));

function setup(tokenRow: { id: string; userId: string } | undefined) {
  const write = vi.fn(() => {
    throw new Error("DB-skrivning trods afvist kald");
  });
  const caller = extensionRouter.createCaller({
    session: null,
    headers: null,
    db: {
      query: { extensionTokens: { findFirst: async () => tokenRow } },
      insert: write,
      update: write,
      delete: write,
      transaction: write,
    },
  } as never) as unknown as Record<
    string,
    (input: unknown) => Promise<unknown>
  >;
  return { caller, write };
}

beforeEach(() => {
  check.mockReset();
  check.mockResolvedValue({ allowed: false, remaining: 0, resetIn: 30_000 });
});

describe("skrivegrænse på extension-tokenets mutationer", () => {
  it("finder routerens mutationer", () => {
    expect(mutations).toEqual(expect.arrayContaining(SESSION_MUTATIONS));
    expect(tokenMutations).toContain("deleteTimeEntry");
  });

  it.each(tokenMutations)("%s afvises, når grænsen er nået", async (name) => {
    const { caller, write } = setup({ id: "ext-token-1", userId: "user-1" });
    await expect(caller[name]({ token: "tok" })).rejects.toMatchObject({
      code: "TOO_MANY_REQUESTS",
    });
    expect(check).toHaveBeenCalledExactlyOnceWith(
      "ext:write:ext-token-1",
      "extensionWrite",
    );
    expect(write).not.toHaveBeenCalled();
  });

  it.each(tokenMutations)("%s afviser et ugyldigt token", async (name) => {
    const { caller, write } = setup(undefined);
    await expect(caller[name]({ token: "tok" })).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    expect(check).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it.each(SESSION_MUTATIONS)(
    "%s kan ikke kaldes med et token",
    async (name) => {
      const { caller } = setup({ id: "ext-token-1", userId: "user-1" });
      await expect(caller[name]({ token: "tok" })).rejects.toMatchObject({
        code: "UNAUTHORIZED",
      });
    },
  );
});
