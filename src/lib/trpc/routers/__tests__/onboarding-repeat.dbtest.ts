/** onboarding.createSubscription må kunne gentages uden at ændre en betalt plan eller forlænge en prøve. */
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { subscriptions } from "@/lib/db/schema";
import {
  type Account,
  seedAccount,
  webCaller,
} from "@/lib/trpc/routers/ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";
const DAY = 86_400_000;

const start = (
  acc: Account,
  planTier: "solo" | "business",
  promoCode?: string,
) =>
  webCaller(acc).onboarding.createSubscription({
    billingCycle: "monthly",
    planTier,
    promoCode,
  });

async function subscriptionOf(acc: Account) {
  const [row] = await db
    .select()
    .from(subscriptions)
    .where(eq(subscriptions.userId, acc.userId));
  return row;
}

async function patch(
  acc: Account,
  values: Partial<typeof subscriptions.$inferInsert>,
) {
  await db
    .update(subscriptions)
    .set(values)
    .where(eq(subscriptions.userId, acc.userId));
}

describe.runIf(enabled)("gentaget onboarding", () => {
  it.each(["active", "past_due", "cancelled"] as const)(
    "lader et abonnement med status %s stå urørt",
    async (status) => {
      const acc = await seedAccount("solo");
      await patch(acc, { status });
      const before = await subscriptionOf(acc);

      await start(acc, "business");

      expect(await subscriptionOf(acc)).toEqual(before);
    },
  );

  it("lader en prøve med tilknyttet betaling stå urørt", async () => {
    const acc = await seedAccount("solo");
    await patch(acc, {
      status: "trialing",
      aluntaSubscriptionId: `sub-${acc.userId}`,
    });
    const before = await subscriptionOf(acc);

    await start(acc, "business");

    expect(await subscriptionOf(acc)).toEqual(before);
  });

  it("skifter plan i en ubetalt prøve uden at flytte slutdatoen", async () => {
    const acc = await seedAccount("solo");
    const trialEndsAt = new Date(Date.now() + 3 * DAY);
    await patch(acc, {
      status: "trialing",
      trialEndsAt,
      createdAt: new Date(Date.now() - 27 * DAY),
    });

    await start(acc, "business");
    await start(acc, "business");

    const after = await subscriptionOf(acc);
    expect(after.planTier).toBe("business");
    expect(after.trialEndsAt?.getTime()).toBe(trialEndsAt.getTime());
  });

  it("genåbner ikke en udløbet prøve", async () => {
    const acc = await seedAccount("solo");
    const trialEndsAt = new Date(Date.now() - 5 * DAY);
    await patch(acc, {
      status: "trialing",
      trialEndsAt,
      createdAt: new Date(Date.now() - 35 * DAY),
    });

    await start(acc, "business");

    expect((await subscriptionOf(acc)).trialEndsAt?.getTime()).toBe(
      trialEndsAt.getTime(),
    );
  });

  it.each([undefined, "MGS-DIGITAL"])(
    "forkorter ikke en kampagneprøve, når den gentages med koden %s efter udløb",
    async (promoCode) => {
      const acc = await seedAccount("solo");
      const now = new Date("2027-04-10T12:00:00Z");
      vi.useFakeTimers({ now, toFake: ["Date"] });
      try {
        const trialEndsAt = new Date(now.getTime() + 20 * DAY);
        await patch(acc, {
          status: "trialing",
          trialEndsAt,
          promoCode: "MGS-DIGITAL",
          createdAt: new Date(now.getTime() - 40 * DAY),
        });

        await start(acc, "business", promoCode);

        expect((await subscriptionOf(acc)).trialEndsAt?.getTime()).toBe(
          trialEndsAt.getTime(),
        );
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("giver en ny konto 30 dages prøve", async () => {
    const acc = await seedAccount("solo");
    await db.delete(subscriptions).where(eq(subscriptions.userId, acc.userId));

    await start(acc, "solo");

    const row = await subscriptionOf(acc);
    const days = ((row.trialEndsAt?.getTime() ?? 0) - Date.now()) / DAY;
    expect(row.status).toBe("trialing");
    expect(Math.round(days)).toBe(30);
  });
});
