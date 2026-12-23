/**
 * Asking for something the subscription does not allow is an expected answer,
 * not a server fault: it must not reach error reporting as a 500.
 *
 * Runs only with TT_DB_TESTS=1 (see docs/testing/timer-model-tests.md).
 */
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { tr } from "@/i18n/server-text";
import { db } from "@/lib/db";
import { subscriptions } from "@/lib/db/schema";
import { type Account, seedAccount, webCaller } from "../ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";

describe.skipIf(!enabled)("subscription: expected errors", () => {
  let acc: Account;
  let api: ReturnType<typeof webCaller>["subscription"];
  beforeEach(async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("no network in tests");
      }),
    );
    acc = await seedAccount();
    api = webCaller(acc).subscription;
    return () => vi.unstubAllGlobals();
  });

  // seedAccount's subscription is active, but not bought through Alunta
  it.each([
    ["createPortalSession", undefined, "noActiveAddPayment"],
    ["changePlan", { billingCycle: "yearly" }, "noActive"],
    ["cancel", undefined, "noActive"],
    ["reactivate", undefined, "none"],
    [
      "purchaseExtraSeats",
      { totalExtraSeats: 1 },
      "extraSeatsNeedSubscription",
    ],
  ] as const)("%s without a paid subscription", async (name, input, key) => {
    const call = api[name] as (input: unknown) => Promise<unknown>;
    await expect(call(input)).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: await tr("serverErrors", `subscription.${key}`),
    });
  });

  it("a new checkout for the plan the account already has", async () => {
    await db
      .update(subscriptions)
      .set({ aluntaSubscriptionId: `sub-${acc.userId}` })
      .where(eq(subscriptions.userId, acc.userId));
    await expect(
      api.createCheckoutSession({ billingCycle: "monthly", planTier: "solo" }),
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: await tr("serverErrors", "subscription.alreadyActive"),
    });
  });
});
