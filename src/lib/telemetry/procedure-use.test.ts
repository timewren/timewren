import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: {} }));

import { publicProcedure, router } from "@/lib/trpc/trpc";

const caller = router({
  used: publicProcedure.query(() => "ok"),
  broken: publicProcedure.query(() => {
    throw new Error("boom");
  }),
}).createCaller({ session: null, db: {}, headers: null } as never);

describe("first use of a procedure", () => {
  let info: { mock: { calls: unknown[][] } };
  beforeEach(() => {
    info = vi.spyOn(console, "info").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("logs nothing by default", async () => {
    await caller.used();
    expect(info.mock.calls).toEqual([]);
  });

  it("logs each name once, also when the call fails", async () => {
    vi.stubEnv("TRPC_LOG_FIRST_USE", "1");
    await caller.used();
    await caller.used();
    await expect(caller.broken()).rejects.toThrow();
    expect(info.mock.calls).toEqual([
      ["[trpc-first-use] used"],
      ["[trpc-first-use] broken"],
    ]);
  });
});
