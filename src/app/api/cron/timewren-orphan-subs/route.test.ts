import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/cron/log-cron-run", () => ({
  withCronLogging: (_name: string, handler: (req: Request) => unknown) =>
    handler,
}));

const state = vi.hoisted(() => ({ runs: 0 }));

vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/stripe", () => ({ getStripe: vi.fn(() => ({})) }));
vi.mock("@/lib/utils/sentry", () => ({ captureRouteError: vi.fn() }));
vi.mock("@/lib/billing/timewren-cancel", () => ({
  cancelOrphanedTimewrenSubscriptions: vi.fn(async () => {
    state.runs++;
    return {
      checked: 3,
      orphaned: 1,
      canceled: ["sub_1"],
      failed: [],
      expiredCheckouts: [],
      failedCheckouts: [],
    };
  }),
}));

const compare = vi.hoisted(() => vi.fn());
vi.mock("@/lib/billing/timewren-compare", () => ({
  compareTimewrenSubscriptions: compare,
}));
vi.mock("@/lib/notifications/admin", () => ({ notifyAdmin: vi.fn() }));

import { notifyAdmin } from "@/lib/notifications/admin";
import { GET } from "./route";

type Result = { itemsProcessed: number; metadata?: Record<string, unknown> };
const run = () =>
  (GET as unknown as (r: Request) => Promise<Result>)(
    new Request("http://localhost/api/cron/timewren-orphan-subs"),
  );

describe("timewren-orphan-subs cron", () => {
  beforeEach(() => {
    state.runs = 0;
    vi.stubEnv("STRIPE_SECRET_KEY", "");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("er en no-op uden STRIPE_SECRET_KEY (selvhost): ingen Stripe-kald", async () => {
    const res = await run();
    expect(res.metadata).toEqual({ skipped: "stripe-disabled" });
    expect(state.runs).toBe(0);
  });

  it("afstemmer med Stripe slået til", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_x");
    vi.stubEnv("MULTIBRAND_ENABLED", "1");
    vi.stubEnv("TIMEWREN_APP_ENABLED", "1");
    const res = await run();
    expect(state.runs).toBe(1);
    expect(res.itemsProcessed).toBe(1);
  });

  it("sammenligner én gang i døgnet og alarmerer kun ved forskelle", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_x");
    vi.stubEnv("MULTIBRAND_ENABLED", "1");
    vi.stubEnv("TIMEWREN_APP_ENABLED", "1");
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      compare.mockResolvedValue({
        checked: 1,
        paidWithoutAccess: [],
        accessWithoutPayment: [],
      });
      vi.setSystemTime(new Date("2026-12-22T07:35:00Z"));
      await run();
      expect(compare).not.toHaveBeenCalled();

      vi.setSystemTime(new Date("2026-12-22T06:35:00Z"));
      await run();
      expect(compare).toHaveBeenCalledTimes(1);
      expect(notifyAdmin).not.toHaveBeenCalled();

      compare.mockResolvedValue({
        checked: 1,
        paidWithoutAccess: ["sub_lost"],
        accessWithoutPayment: [],
      });
      await run();
      expect(notifyAdmin).toHaveBeenCalledWith("subscription_mismatch", {
        reason: expect.stringContaining("sub_lost"),
      });
      // Fejler sammenligningen, kører opsigelserne stadig.
      compare.mockRejectedValue(new Error("Stripe nede"));
      expect((await run()).itemsProcessed).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
