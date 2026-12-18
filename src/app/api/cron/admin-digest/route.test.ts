import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { subscriptions } from "@/lib/db/schema";

vi.mock("@/lib/cron/log-cron-run", () => ({
  withCronLogging: (_name: string, handler: (req: Request) => unknown) =>
    handler,
}));

const state = vi.hoisted(() => ({
  tables: [] as unknown[],
  mails: [] as {
    billingEnabled: boolean;
    prepaidIntegrityOrphans: number;
    cancellations: {
      reason: string | null;
      feedback: string | null;
      label: string;
    }[];
    pauseRequests: { label: string; months: number }[];
  }[],
  execute: vi.fn(),
  subscriptionCount: 1,
  extraRow: {} as Record<string, unknown>,
}));

// Kædbar, afventbar db-stub der husker hvilke tabeller der blev læst.
vi.mock("@/lib/db", () => {
  const chain = (table?: unknown) => {
    if (table) state.tables.push(table);
    const rows = Array.from(
      { length: table === subscriptions ? state.subscriptionCount : 1 },
      () => ({ count: 0, email: "admin@example.test", ...state.extraRow }),
    );
    const c: Promise<unknown> & Record<string, unknown> = Object.assign(
      Promise.resolve(rows),
      { from: (t: unknown) => chain(t) } as Record<string, unknown>,
    );
    for (const m of ["where", "orderBy", "innerJoin"]) c[m] = () => c;
    c.limit = (n: number) => Promise.resolve(rows.slice(0, n));
    return c;
  };
  return {
    db: {
      select: () => chain(),
      execute: state.execute,
      query: { adminSettings: { findFirst: async () => undefined } },
    },
  };
});
vi.mock("@/lib/email/admin-digest", () => ({
  sendAdminDigest: vi.fn(async (p: { stats: (typeof state.mails)[number] }) => {
    state.mails.push(p.stats);
  }),
}));

import { GET } from "./route";

const run = () =>
  (GET as unknown as (r: Request) => Promise<{ itemsProcessed: number }>)(
    new Request("http://localhost/api/cron/admin-digest"),
  );

describe("admin-digest cron", () => {
  beforeEach(() => {
    state.tables = [];
    state.mails = [];
    state.execute.mockReset();
    state.execute.mockResolvedValue([{ count: 0 }]);
    state.subscriptionCount = 1;
    state.extraRow = {};
    vi.stubEnv("ALUNTA_API_KEY", "");
    vi.stubEnv("STRIPE_SECRET_KEY", "");
    vi.stubEnv("STORE_BILLING_ENABLED", "");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("uden betalingsudbyder: sender driftsrapporten uden abonnementstal", async () => {
    const res = await run();
    expect(res.itemsProcessed).toBe(1);
    expect(state.mails).toHaveLength(1);
    expect(state.mails[0].billingEnabled).toBe(false);
    expect(state.tables).not.toContain(subscriptions);
  });

  it("med betalingsudbyder (Cloud-env): læser abonnementer og sender fuld rapport", async () => {
    vi.stubEnv("ALUNTA_API_KEY", "cloud-key");
    await run();
    expect(state.mails).toHaveLength(1);
    expect(state.mails[0].billingEnabled).toBe(true);
    expect(state.tables).toContain(subscriptions);
  });

  it.each([0, 7])(
    "videregiver det aktuelle antal klippekort-poster uden forbrugsrække (%i)",
    async (count) => {
      state.execute.mockResolvedValue([{ count }]);
      await run();
      expect(state.execute).toHaveBeenCalledOnce();
      expect(state.mails).toHaveLength(1);
      expect(state.mails[0].prepaidIntegrityOrphans).toBe(count);
    },
  );

  it("sender ikke en falsk rask rapport, når integritetstjekket fejler", async () => {
    state.execute.mockRejectedValue(new Error("synthetic database failure"));
    await expect(run()).rejects.toThrow("synthetic database failure");
    expect(state.mails).toHaveLength(0);
  });

  it("includes the 51st cancellation and pause request in weekly totals", async () => {
    vi.stubEnv("ALUNTA_API_KEY", "cloud-key");
    state.subscriptionCount = 51;
    const result = await run();
    expect(result).toMatchObject({
      metadata: { cancellations: 51, pauseRequests: 51 },
    });
    expect(state.mails[0].cancellations).toHaveLength(51);
    expect(state.mails[0].pauseRequests).toHaveLength(51);
  });

  it("ugens opsigelser og pause-anmodninger kommer med; fritekst kun i mailen (#1292)", async () => {
    vi.stubEnv("ALUNTA_API_KEY", "cloud-key");
    state.extraRow = {
      reason: "unused",
      feedback: "hemmelig fritekst",
      months: 2,
      name: "Anna",
    };
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await run();
    expect(state.mails[0].cancellations).toEqual([
      {
        reason: "unused",
        feedback: "hemmelig fritekst",
        label: "admin@example.test",
      },
    ]);
    expect(state.mails[0].pauseRequests).toEqual([
      { label: "admin@example.test", months: 2 },
    ]);
    // Cron-loggens metadata får tal, aldrig kundens egne ord.
    expect(JSON.stringify(res)).not.toContain("hemmelig");
    expect(res).toMatchObject({
      metadata: { cancellations: 1, pauseRequests: 1 },
    });
    for (const spy of [log, err]) {
      expect(JSON.stringify(spy.mock.calls)).not.toContain("hemmelig");
    }
    log.mockRestore();
    err.mockRestore();
  });

  it("uden betalingsudbyder: ingen opsigelser slås op", async () => {
    state.extraRow = { reason: "unused", feedback: "x", months: 1 };
    await run();
    expect(state.mails[0].cancellations).toEqual([]);
    expect(state.mails[0].pauseRequests).toEqual([]);
  });
});
