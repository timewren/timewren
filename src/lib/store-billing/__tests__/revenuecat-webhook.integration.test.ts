/**
 * RevenueCat-webhooken mod Postgres. Kører kun med TEST_DATABASE_URL sat.
 */
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as schema from "@/lib/db/schema";
import { members, subscriptions, users } from "@/lib/db/schema";
import { connectTestDb, testPostgres } from "@/test/test-db";
import { storeAccountTokenForUser } from "../account-token";

const scratchDb = vi.hoisted(() => ({ db: {} as Record<string, unknown> }));
vi.mock("@/lib/db", () => scratchDb);

const DAY = 24 * 60 * 60 * 1000;

describe.skipIf(!process.env.TEST_DATABASE_URL)(
  "RevenueCat-webhook: Google-køb fra ældre app-builds (#1497)",
  () => {
    const scratch = `revenuecat_it_${Date.now()}`;
    const admin = testPostgres({ max: 1 });
    // Flere forbindelser, så to hændelser kan køre samtidig.
    const client = testPostgres({
      max: 4,
      connection: { search_path: scratch },
    });
    const db = drizzle(client, { schema });

    beforeAll(async () => {
      await connectTestDb(admin, client);
      await admin.unsafe(`CREATE SCHEMA ${scratch}`);
      for (const table of [
        "subscriptions",
        "store_billing_events",
        "members",
        "invitations",
        "organizations",
        "user",
      ]) {
        await admin.unsafe(
          `CREATE TABLE ${scratch}."${table}" (LIKE public."${table}" INCLUDING ALL)`,
        );
      }
      scratchDb.db = db as unknown as Record<string, unknown>;
      vi.stubEnv("STORE_BILLING_ENABLED", "1");
      vi.stubEnv("REVENUECAT_TIMETRACK_WEBHOOK_SECRET", "secret");
      vi.stubEnv("REVENUECAT_TIMETRACK_IOS_APP_ID", "ios-app");
      vi.stubEnv("REVENUECAT_TIMETRACK_ANDROID_APP_ID", "android-app");
    });

    afterAll(async () => {
      vi.unstubAllEnvs();
      await admin.unsafe(`DROP SCHEMA ${scratch} CASCADE`);
      await client.end();
      await admin.end();
    });

    /** En række som RTDN-vejen skrev den: token, intet ordre-id. */
    async function legacyGoogleRow(userId: string, periodStart: Date | null) {
      await db.insert(users).values({
        id: userId,
        name: userId,
        email: `${userId}@example.test`,
      });
      await db.insert(members).values({
        id: `m-${userId}`,
        organizationId: `org-${userId}`,
        userId,
        role: "owner",
        createdAt: new Date(),
      });
      await db.insert(subscriptions).values({
        userId,
        organizationId: `org-${userId}`,
        billingCycle: "monthly",
        status: "active",
        isTrial: false,
        planTier: "solo",
        trialEndsAt: new Date(),
        currentPeriodStart: periodStart,
        storeProvider: "google",
        storeStatus: "active",
        storeEnvironment: "Production",
        storeProductId: "solo",
        storePurchaseToken: `old-${userId}`,
      });
    }

    async function deliver(
      userId: string,
      type: string,
      over: Record<string, unknown> = {},
    ) {
      const { POST } = await import("@/app/api/webhooks/revenuecat/route");
      const now = Date.now();
      const response = await POST(
        new Request("http://localhost/api/webhooks/revenuecat", {
          method: "POST",
          headers: { authorization: "Bearer secret" },
          body: JSON.stringify({
            event: {
              id: `${type}-${userId}`,
              type,
              app_id: "android-app",
              app_user_id: userId,
              store: "PLAY_STORE",
              environment: "PRODUCTION",
              product_id: "solo:monthly",
              original_transaction_id: `GPA.${userId}`,
              purchased_at_ms: now - 1000,
              expiration_at_ms: now + 30 * DAY,
              event_timestamp_ms: now,
              ...over,
            },
          }),
        }),
      );
      expect(response.status).toBe(204);
      return db.query.subscriptions.findFirst({
        where: eq(subscriptions.userId, userId),
      });
    }

    it.each([
      ["uden periodestart", null],
      ["med ældre periodestart", new Date(Date.now() - 40 * DAY)],
    ])(
      "et erstatningskøb (%s) arver ikke det gamle token",
      async (_, start) => {
        const userId = start ? "replace-dated" : "replace-undated";
        await legacyGoogleRow(userId, start);
        expect(await deliver(userId, "INITIAL_PURCHASE")).toMatchObject({
          status: "active",
          storeOriginalTransactionId: `play:GPA.${userId}`,
          storePurchaseToken: null,
        });
      },
    );

    it("et gammelt Stripe-id på en TimeTrack-konto blokerer ikke købet", async () => {
      await legacyGoogleRow("oldstripe", null);
      await db
        .update(subscriptions)
        .set({
          storeProvider: null,
          storeStatus: null,
          storePurchaseToken: null,
          stripeSubscriptionId: "sub-old",
        })
        .where(eq(subscriptions.userId, "oldstripe"));
      expect(await deliver("oldstripe", "INITIAL_PURCHASE")).toMatchObject({
        storeProvider: "google",
        storeStatus: "active",
      });
    });

    it("en fornyelse af det gamle køb beholder token til RTDN", async () => {
      await legacyGoogleRow("renew", null);
      expect(await deliver("renew", "RENEWAL")).toMatchObject({
        storeOriginalTransactionId: "play:GPA.renew",
        storePurchaseToken: "old-renew",
      });
    });

    it("en sen besked om det gamle token afslutter ikke erstatningskøbet", async () => {
      await legacyGoogleRow("late", null);
      const bought = await deliver("late", "INITIAL_PURCHASE");
      const { handleGooglePlayNotification } = await import("../service");
      const result = await handleGooglePlayNotification(
        db as unknown as Parameters<typeof handleGooglePlayNotification>[0],
        {
          message: {
            messageId: "late-old-token",
            data: Buffer.from(
              JSON.stringify({
                packageName: "dk.timetrack.app",
                subscriptionNotification: {
                  notificationType: 13,
                  purchaseToken: "old-late",
                },
              }),
            ).toString("base64"),
          },
        },
        {
          getSubscription: async () => ({
            subscriptionState: "SUBSCRIPTION_STATE_EXPIRED",
            externalAccountIdentifiers: {
              obfuscatedExternalAccountId: storeAccountTokenForUser("late"),
            },
            lineItems: [
              {
                productId: "solo",
                offerDetails: { basePlanId: "monthly" },
                expiryTime: new Date(Date.now() - DAY).toISOString(),
              },
            ],
          }),
          acknowledge: vi.fn(),
        },
      );
      expect(result.outcome).toBe("unknown_subscription");
      // Den samme købsbesked igen ændrer heller ikke noget.
      expect(await deliver("late", "INITIAL_PURCHASE")).toEqual(bought);
      expect(bought?.status).toBe("active");
    });

    it("det gamle købs udløb, meldt først, tager ikke det nye køb", async () => {
      await legacyGoogleRow("ended", null);
      await db
        .update(subscriptions)
        .set({
          status: "canceled",
          storeStatus: "expired",
          storeLastEventAt: new Date(Date.now() + 60_000),
        })
        .where(eq(subscriptions.userId, "ended"));
      expect(await deliver("ended", "INITIAL_PURCHASE")).toMatchObject({
        status: "active",
        storeStatus: "active",
        storeOriginalTransactionId: "play:GPA.ended",
        storePurchaseToken: null,
      });
    });

    it("det nye køb vinder, når det gamles udløb behandles samtidig", async () => {
      await legacyGoogleRow("both", null);
      const past = Date.now() - 40 * DAY;
      await Promise.all([
        deliver("both", "EXPIRATION", {
          original_transaction_id: "GPA.both-old",
          purchased_at_ms: past,
          expiration_at_ms: past + 30 * DAY,
        }),
        deliver("both", "INITIAL_PURCHASE"),
      ]);
      expect(
        await db.query.subscriptions.findFirst({
          where: eq(subscriptions.userId, "both"),
        }),
      ).toMatchObject({
        status: "active",
        storeOriginalTransactionId: "play:GPA.both",
        storePurchaseToken: null,
      });
    });
  },
);
