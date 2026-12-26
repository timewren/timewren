/**
 * Betalingsopfølgning mod en rigtig database: låsen på `updated_at`,
 * gentagne og samtidige leveringer, og tællingen af glemte Stripe-id'er.
 */

import { createHmac, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.ALUNTA_API_KEY = "alunta-test";
  process.env.ALUNTA_WEBHOOK_SECRET = "alunta-test";
});
vi.mock("@/lib/notifications/admin", () => ({ notifyAdmin: vi.fn() }));
vi.mock("@/lib/cron/log-cron-run", () => ({
  withCronLogging: (_name: string, handler: (req: Request) => unknown) =>
    handler,
}));

import { GET as duplicateSubs } from "@/app/api/cron/alunta-duplicate-subs/route";
import { type AluntaSubscription, alunta } from "@/lib/alunta";
import { claimStoreOverlap } from "@/lib/billing/store-overlap";
import { db } from "@/lib/db";
import {
  organizations,
  subscriptions,
  users,
  webhookEvents,
} from "@/lib/db/schema";
import { notifyAdmin } from "@/lib/notifications/admin";
import { seedAccount } from "@/lib/trpc/routers/ext/__tests__/fixture";
import { POST } from "../route";

const enabled = process.env.TT_DB_TESTS === "1";
const DAY = 86_400_000;
const endDate = new Date(Date.now() + 20 * DAY).toISOString();

function deliver(
  event: string,
  subscription: Record<string, unknown>,
  timestamp = new Date().toISOString(),
) {
  const body = JSON.stringify({
    event,
    test_mode: false,
    timestamp,
    data: { subscription },
  });
  return POST(
    new Request("http://localhost/api/alunta/webhook", {
      method: "POST",
      body,
      headers: {
        Signature: createHmac("sha256", "alunta-test")
          .update(body)
          .digest("hex"),
      },
    }),
  );
}

async function seedCancelled() {
  const { orgId } = await seedAccount();
  const uuid = randomUUID();
  await db
    .update(subscriptions)
    .set({
      status: "active",
      aluntaSubscriptionId: uuid,
      cancelAtPeriodEnd: true,
      canceledAt: new Date(Date.now() - 30 * DAY),
      updatedAt: new Date(Date.now() - 30 * DAY),
    })
    .where(eq(subscriptions.organizationId, orgId));
  const read = async () => {
    const [row] = await db
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.aluntaSubscriptionId, uuid));
    return row;
  };
  return { uuid, read };
}

/** Alunta svarer `data`; `before` kører, mens webhooken venter på svaret. */
function aluntaAnswers(
  data: Record<string, unknown>,
  before?: () => Promise<unknown>,
) {
  return vi
    .spyOn(alunta.subscriptions, "get")
    .mockImplementation(async (uuid) => {
      await before?.();
      return { data: { uuid, ...data } as unknown as AluntaSubscription };
    });
}

describe.skipIf(!enabled)("betalingsopfølgning", () => {
  beforeEach(() => {
    vi.mocked(notifyAdmin).mockClear();
    for (const level of ["log", "warn", "error"] as const) {
      vi.spyOn(console, level).mockImplementation(() => {});
    }
  });
  afterEach(() => vi.restoreAllMocks());

  const running = { status: "active", end_date: null };

  it("rydder et gammelt opsagt-flag", async () => {
    const { uuid, read } = await seedCancelled();
    aluntaAnswers(running);
    await deliver("subscription.updated", { uuid, ...running });
    expect(await read()).toMatchObject({
      status: "active",
      cancelAtPeriodEnd: false,
      canceledAt: null,
    });
  });

  it("beholder en opsigelse, der gemmes, mens webhooken spørger Alunta", async () => {
    const { uuid, read } = await seedCancelled();
    const now = new Date();
    aluntaAnswers(running, () =>
      db
        .update(subscriptions)
        .set({ cancelAtPeriodEnd: true, canceledAt: now, updatedAt: now })
        .where(eq(subscriptions.aluntaSubscriptionId, uuid)),
    );
    await deliver("subscription.updated", { uuid, ...running });
    expect(await read()).toMatchObject({
      cancelAtPeriodEnd: true,
      canceledAt: now,
    });
  });

  it("forsinket fejlet betaling: fejler opslaget, kan samme besked komme igen", async () => {
    const { uuid, read } = await seedCancelled();
    const timestamp = new Date(Date.now() - 2 * DAY).toISOString();
    const eventId = `subscription.payment_failed-${timestamp}-${uuid}`;
    await db.insert(webhookEvents).values({
      eventId,
      source: "alunta",
      eventType: "subscription.payment_failed",
      status: "error",
    });
    const ending = { status: "under_cancellation", end_date: endDate };
    const again = () =>
      deliver("subscription.payment_failed", { uuid, ...ending }, timestamp);

    vi.spyOn(alunta.subscriptions, "get").mockRejectedValueOnce(
      new Error("503"),
    );
    expect((await again()).status).toBe(503);
    expect((await read()).status).toBe("active");

    // En betaling, der gemmes imens, vinder over den gamle besked.
    aluntaAnswers({ ...ending, end_reason: "payment_failure" }, () =>
      db
        .update(subscriptions)
        .set({ updatedAt: new Date() })
        .where(eq(subscriptions.aluntaSubscriptionId, uuid)),
    );
    expect((await again()).status).toBe(503);
    expect((await read()).status).toBe("active");

    // Løber abonnementet stadig, lukkes intet, og der gives besked én gang.
    aluntaAnswers({ ...ending, end_reason: "customer_cancellation" });
    expect((await again()).status).toBe(200);
    expect((await again()).status).toBe(200);
    expect((await read()).status).toBe("active");
    expect(notifyAdmin).toHaveBeenCalledTimes(1);
  });

  it("Stripe og butik: samtidige og gentagne events giver én besked pr. konto", async () => {
    const rowId = randomUUID();
    const claims = await Promise.all(
      [1, 2, 3].map(() => claimStoreOverlap(db, rowId)),
    );
    expect(claims.filter(Boolean)).toHaveLength(1);
    expect(await claimStoreOverlap(db, rowId)).toBe(false);
    expect(await claimStoreOverlap(db, randomUUID())).toBe(true);
  });

  it("tæller kun løbende TimeTrack-rækker, der alene har et Stripe-id", async () => {
    vi.spyOn(alunta.subscriptions, "listAll").mockResolvedValue([]);
    const total = async () => {
      const result = (await (
        duplicateSubs as unknown as (r: Request) => Promise<unknown>
      )(new Request("http://localhost"))) as {
        metadata: { stripeOnlyTimetrackRows: number };
      };
      return result.metadata.stripeOnlyTimetrackRows;
    };
    const seed = async (
      set: Partial<typeof subscriptions.$inferInsert>,
      brand: { org?: string; user?: string } = {},
    ) => {
      const { orgId, userId } = await seedAccount();
      if (brand.org) {
        await db
          .update(organizations)
          .set({ brand: brand.org })
          .where(eq(organizations.id, orgId));
      }
      if (brand.user) {
        await db
          .update(users)
          .set({ brand: brand.user })
          .where(eq(users.id, userId));
      }
      await db
        .update(subscriptions)
        .set({
          status: "active",
          stripeSubscriptionId: `sub_${randomUUID()}`,
          ...set,
        })
        .where(eq(subscriptions.organizationId, orgId));
    };
    const before = await total();
    await seed({ status: "canceled" });
    await seed({ aluntaSubscriptionId: randomUUID() });
    await seed({ storeProvider: "app_store", storeStatus: "active" });
    await seed({ stripeSubscriptionId: null });
    await seed({}, { org: "timewren" });
    await seed({}, { user: "timewren" });
    expect(await total()).toBe(before);
    await seed({});
    await seed({ status: "past_due", organizationId: null });
    await seed({ storeProvider: "app_store", storeStatus: "expired" });
    expect(await total()).toBe(before + 3);
  });
});
