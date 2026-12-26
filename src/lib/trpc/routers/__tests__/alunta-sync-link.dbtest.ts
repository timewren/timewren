/**
 * Admin-sync fra Alunta: et opsagt eller andet abonnement må ikke overtage
 * den række, kundens levende abonnement styrer.
 */
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { subscriptions, users } from "@/lib/db/schema";

const listed = vi.hoisted(() => ({ data: [] as unknown[] }));
vi.mock("@/lib/alunta", async (original) => ({
  ...(await original<typeof import("@/lib/alunta")>()),
  alunta: {
    subscriptions: {
      list: async () => ({ data: listed.data, meta: { last_page: 1 } }),
    },
  },
}));

import {
  seedAccount,
  webCaller,
} from "@/lib/trpc/routers/ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";

async function rowFor(userId: string) {
  const [row] = await db
    .select({
      aluntaSubscriptionId: subscriptions.aluntaSubscriptionId,
      status: subscriptions.status,
    })
    .from(subscriptions)
    .where(eq(subscriptions.userId, userId));
  return row;
}

describe.skipIf(!enabled)("admin.syncFromAlunta", () => {
  beforeEach(() => {
    listed.data = [];
  });

  it("lader det levende abonnement stå, men følger et nyt efter et opsagt", async () => {
    const admin = await seedAccount();
    await db
      .update(users)
      .set({ role: "admin" })
      .where(eq(users.id, admin.userId));
    const live = await seedAccount();
    const ended = await seedAccount();
    const id = (name: string) => `${name}-${live.userId}`;
    await db
      .update(subscriptions)
      .set({ aluntaSubscriptionId: id("live"), status: "active" })
      .where(eq(subscriptions.userId, live.userId));
    await db
      .update(subscriptions)
      .set({ aluntaSubscriptionId: id("ended"), status: "canceled" })
      .where(eq(subscriptions.userId, ended.userId));
    listed.data = [
      {
        uuid: id("old"),
        status: "cancelled",
        interval: 1,
        customer: { external_customer_id: live.userId },
      },
      {
        uuid: id("new"),
        status: "active",
        interval: 1,
        customer: { external_customer_id: ended.userId },
      },
    ];
    await webCaller(admin).admin.syncFromAlunta();
    expect(await rowFor(live.userId)).toEqual({
      aluntaSubscriptionId: id("live"),
      status: "active",
    });
    expect(await rowFor(ended.userId)).toEqual({
      aluntaSubscriptionId: id("new"),
      status: "active",
    });
  });

  it.each([
    ["lukket her, løber igen", "canceled", "active", null],
    ["løber her og hos Alunta", "active", "active", "too_expensive"],
    [
      "lukket her, opsagt og løber til slutdatoen",
      "canceled",
      "under_cancellation",
      "too_expensive",
    ],
  ] as const)(
    "samme abonnement, %s: opsigelsen ryddes kun, når den ikke gælder",
    async (_, localStatus, status, reason) => {
      const admin = await seedAccount();
      await db
        .update(users)
        .set({ role: "admin" })
        .where(eq(users.id, admin.userId));
      const { userId } = await seedAccount();
      await db
        .update(subscriptions)
        .set({
          aluntaSubscriptionId: `same-${userId}`,
          status: localStatus,
          cancelAtPeriodEnd: true,
          canceledAt: new Date(),
          cancellationReason: "too_expensive",
          cancellationReasonAt: new Date(),
        })
        .where(eq(subscriptions.userId, userId));
      listed.data = [
        {
          uuid: `same-${userId}`,
          status,
          end_date:
            status === "active"
              ? null
              : new Date(Date.now() + 9 * 864e5).toISOString(),
          interval: 1,
          customer: { external_customer_id: userId },
        },
      ];
      await webCaller(admin).admin.syncFromAlunta();
      const [row] = await db
        .select({
          pending: subscriptions.cancelAtPeriodEnd,
          reason: subscriptions.cancellationReason,
        })
        .from(subscriptions)
        .where(eq(subscriptions.userId, userId));
      expect(row).toEqual({ pending: reason !== null, reason });
    },
  );

  it("et levende og et opsagt hos en kunde uden række giver én række og ingen fejl", async () => {
    const admin = await seedAccount();
    await db
      .update(users)
      .set({ role: "admin" })
      .where(eq(users.id, admin.userId));
    const { userId } = await seedAccount();
    await db.delete(subscriptions).where(eq(subscriptions.userId, userId));
    listed.data = ["old", "new"].map((name) => ({
      uuid: `${name}-${userId}`,
      status: name === "old" ? "cancelled" : "active",
      interval: 1,
      customer: { external_customer_id: userId },
    }));
    const result = await webCaller(admin).admin.syncFromAlunta();
    expect(result).toMatchObject({ created: 1, skipped: 1, errors: [] });
    expect(await rowFor(userId)).toEqual({
      aluntaSubscriptionId: `new-${userId}`,
      status: "active",
    });
  });

  it.each([
    ["opsagt først", ["old", "new"]],
    ["nyt først", ["new", "old"]],
  ])(
    "følger det nye, når et planskift ikke nåede frem (%s)",
    async (_, order) => {
      const admin = await seedAccount();
      await db
        .update(users)
        .set({ role: "admin" })
        .where(eq(users.id, admin.userId));
      const { userId } = await seedAccount();
      const id = (name: string) => `${name}-${userId}`;
      await db
        .update(subscriptions)
        .set({ aluntaSubscriptionId: id("old"), status: "active" })
        .where(eq(subscriptions.userId, userId));
      listed.data = order.map((name) => ({
        uuid: id(name),
        status: name === "old" ? "cancelled" : "active",
        interval: 1,
        customer: { external_customer_id: userId },
      }));
      // Anden kørsel må ikke flytte rækken tilbage.
      for (let run = 0; run < 2; run++) {
        await webCaller(admin).admin.syncFromAlunta();
        expect(await rowFor(userId)).toEqual({
          aluntaSubscriptionId: id("new"),
          status: "active",
        });
      }
    },
  );
});
