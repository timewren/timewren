import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import type Stripe from "stripe";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  handleTimewrenStripeEvent,
  timewrenWebhookDatabase,
} from "@/lib/billing/timewren-stripe-webhook";
import * as schema from "@/lib/db/schema";
import { organizations, subscriptions, webhookEvents } from "@/lib/db/schema";
import { testPostgres } from "@/test/test-db";

afterEach(() => vi.unstubAllEnvs());

describe.skipIf(!process.env.TEST_DATABASE_URL)(
  "TimeWren webhook concurrency",
  () => {
    it("rejects a stale Stripe read without holding a database connection during the read", async () => {
      vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_unit");
      vi.stubEnv("MULTIBRAND_ENABLED", "1");
      vi.stubEnv("TIMEWREN_APP_ENABLED", "1");
      const orgId = randomUUID();
      const scratch = `tw_sync_${orgId.replaceAll("-", "")}`;
      const client = testPostgres({
        max: 1,
        connection: { search_path: scratch },
      });
      const db = drizzle(client, { schema });
      const readEntered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      let first: Promise<unknown> | undefined;

      const stripeSubscription = (status: Stripe.Subscription.Status) =>
        ({
          id: "sub_tw_sync",
          status,
          metadata: {
            brand: "timewren",
            organizationId: orgId,
            userId: "user_tw_sync",
            planTier: "solo",
          },
        }) as unknown as Stripe.Subscription;
      const event = {
        id: "evt_tw_sync",
        type: "customer.subscription.updated",
        data: { object: stripeSubscription("active") },
      } as Stripe.Event;

      try {
        await client.unsafe(`CREATE SCHEMA ${scratch}`);
        for (const table of [organizations, subscriptions]) {
          await db.execute(
            sql`create table ${table} (like public.${table} including all)`,
          );
        }
        await db.insert(organizations).values({
          id: orgId,
          name: "TimeWren test",
          slug: orgId,
          createdAt: new Date(),
          brand: "timewren",
        });
        const deps = {
          ...timewrenWebhookDatabase(db),
          retrieveInvoice: vi.fn(),
          cancelSubscription: vi.fn(),
          sendCancellation: vi.fn(),
          sendPaymentFailed: vi.fn(),
          previewNextInvoiceAmount: vi.fn(),
          sendTrialEnding: vi.fn(),
          appUrl: "https://timewren.com",
          formatAmount: String,
          notifyStoreOverlap: vi.fn(),
        };

        const delayed = handleTimewrenStripeEvent(event, {
          ...deps,
          retrieveSubscription: async () => {
            readEntered.resolve();
            await release.promise;
            return stripeSubscription("active");
          },
        });
        first = expect(delayed).rejects.toThrow("changed during Stripe read");
        await readEntered.promise;
        await expect(
          handleTimewrenStripeEvent(
            { ...event, id: "evt_tw_sync_newer" },
            {
              ...deps,
              retrieveSubscription: async () => stripeSubscription("past_due"),
            },
          ),
        ).resolves.toMatchObject({ outcome: "applied" });
        release.resolve();
        await first;
        await expect(
          db.query.subscriptions.findFirst({
            where: eq(subscriptions.organizationId, orgId),
            columns: { status: true },
          }),
        ).resolves.toEqual({ status: "past_due" });
      } finally {
        release.resolve();
        await first?.catch(() => undefined);
        try {
          await client.unsafe(`drop schema if exists ${scratch} cascade`);
        } finally {
          await client.end();
        }
      }
    });

    it("does not overwrite a row a store took over after it was read (#1497)", async () => {
      vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_unit");
      vi.stubEnv("MULTIBRAND_ENABLED", "1");
      vi.stubEnv("TIMEWREN_APP_ENABLED", "1");
      const orgId = randomUUID();
      const scratch = `tw_store_${orgId.replaceAll("-", "")}`;
      const connect = () =>
        testPostgres({ max: 1, connection: { search_path: scratch } });
      const client = connect();
      // RevenueCat skriver på sin egen forbindelse og uden Stripe-låsene.
      const storeClient = connect();
      const db = drizzle(client, { schema });
      const storeDb = drizzle(storeClient, { schema });
      const stripeSubscription = {
        id: "sub_tw_store",
        status: "past_due",
        metadata: {
          brand: "timewren",
          organizationId: orgId,
          userId: "user_tw_store",
          planTier: "solo",
        },
      } as unknown as Stripe.Subscription;

      try {
        await client.unsafe(`CREATE SCHEMA ${scratch}`);
        for (const table of [organizations, subscriptions, webhookEvents]) {
          await db.execute(
            sql`create table ${table} (like public.${table} including all)`,
          );
        }
        await db.insert(organizations).values({
          id: orgId,
          name: "TimeWren test",
          slug: orgId,
          createdAt: new Date(),
          brand: "timewren",
        });
        await db.insert(subscriptions).values({
          userId: "user_tw_store",
          organizationId: orgId,
          billingCycle: "monthly",
          status: "active",
          planTier: "solo",
          stripeSubscriptionId: stripeSubscription.id,
          trialEndsAt: new Date(0),
          updatedAt: new Date(0),
        });
        const database = timewrenWebhookDatabase(db);
        let takenOver = false;
        const notifyStoreOverlap = vi.fn();

        await expect(
          handleTimewrenStripeEvent(
            {
              id: "evt_tw_store",
              type: "customer.subscription.updated",
              data: { object: stripeSubscription },
            } as Stripe.Event,
            {
              ...database,
              // Butikken tager rækken lige efter webhookens læsning.
              withSubscriptionLock: (subscriptionId, organizationId, fn) =>
                database.withSubscriptionLock(
                  subscriptionId,
                  organizationId,
                  (tx) => {
                    const rows = tx.query.subscriptions;
                    const findFirst = rows.findFirst.bind(rows);
                    vi.spyOn(rows, "findFirst").mockImplementation((async (
                      args: Parameters<typeof findFirst>[0],
                    ) => {
                      const row = await findFirst(args);
                      await storeDb
                        .update(subscriptions)
                        .set({
                          storeProvider: "google",
                          storeStatus: "active",
                        })
                        .where(eq(subscriptions.organizationId, orgId));
                      takenOver = true;
                      return row;
                    }) as unknown as typeof rows.findFirst);
                    return fn(tx);
                  },
                ),
              retrieveSubscription: async () => stripeSubscription,
              retrieveInvoice: vi.fn(),
              cancelSubscription: vi.fn(),
              sendCancellation: vi.fn(),
              sendPaymentFailed: vi.fn(),
              previewNextInvoiceAmount: vi.fn(),
              sendTrialEnding: vi.fn(),
              appUrl: "https://timewren.com",
              formatAmount: String,
              notifyStoreOverlap,
            },
          ),
        ).resolves.toEqual({ outcome: "ignored", reason: "store-managed" });
        expect(takenOver).toBe(true);
        expect(notifyStoreOverlap).toHaveBeenCalledTimes(1);
        await expect(
          db.query.subscriptions.findFirst({
            where: eq(subscriptions.organizationId, orgId),
            columns: { status: true, storeProvider: true, updatedAt: true },
          }),
        ).resolves.toEqual({
          status: "active",
          storeProvider: "google",
          updatedAt: new Date(0),
        });
      } finally {
        try {
          await client.unsafe(`drop schema if exists ${scratch} cascade`);
        } finally {
          await Promise.all([client.end(), storeClient.end()]);
        }
      }
    });
  },
);
