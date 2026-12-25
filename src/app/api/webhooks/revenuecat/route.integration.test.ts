/**
 * INTEGRATION: et køb i appen, der er betalt, men ikke giver adgang, skal give
 * én alarm uden noget om kunden. Kører webhooken mod Postgres, så udfaldet
 * kommer fra den rigtige binding og ikke fra en mock.
 *
 * Kører kun med TEST_DATABASE_URL sat.
 */
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import * as schema from "@/lib/db/schema";
import {
  members,
  organizations,
  storeBillingEvents,
  subscriptions,
  users,
} from "@/lib/db/schema";
import {
  connectTestDb,
  isolatedTestDatabase,
  testPostgres,
} from "@/test/test-db";

const h = vi.hoisted(() => ({
  db: undefined as unknown,
  captureException: vi.fn(),
}));
vi.mock("@/lib/db", () => ({
  db: new Proxy(
    {},
    {
      get(_t, prop) {
        const value = (h.db as Record<string | symbol, unknown>)[prop];
        return typeof value === "function" ? value.bind(h.db) : value;
      },
    },
  ),
}));
vi.mock("@sentry/nextjs", () => ({ captureException: h.captureException }));

import { POST } from "./route";

const DAY = 86_400_000;
const AMOUNT = 1234.56;

describe.skipIf(!process.env.TEST_DATABASE_URL)(
  "RevenueCat: betalt køb uden adgang giver en alarm (integration)",
  () => {
    const testDb = isolatedTestDatabase();
    const client = testPostgres({ max: 2, database: testDb.name });
    const db = drizzle(client, { schema });
    h.db = db;

    let n = 0;
    /** En ny bruger, medlem af én organisation pr. rolle. */
    async function user(...roles: string[]) {
      const id = `rcuser-${++n}`;
      await db
        .insert(users)
        .values({ id, email: `${id}@example.com`, name: id });
      const orgIds: string[] = [];
      for (const role of roles) {
        const orgId = `rcorg-${id}-${orgIds.length}`;
        await db
          .insert(organizations)
          .values({ id: orgId, name: orgId, slug: orgId });
        await db.insert(members).values({
          id: `m-${orgId}`,
          organizationId: orgId,
          userId: id,
          role,
        });
        orgIds.push(orgId);
      }
      return { id, orgIds };
    }

    const subscription = (
      userId: string,
      values: Partial<typeof subscriptions.$inferInsert>,
    ) =>
      db.insert(subscriptions).values({
        userId,
        billingCycle: "monthly",
        status: "active",
        planTier: "solo",
        trialEndsAt: new Date(),
        ...values,
      });

    function event(userId: string, over: Record<string, unknown> = {}) {
      const now = Date.now();
      return {
        id: `rcevent-${userId}`,
        type: "INITIAL_PURCHASE",
        app_id: "ios",
        app_user_id: userId,
        store: "APP_STORE",
        environment: "PRODUCTION",
        product_id: "dk.timetrack.app.solo.yearly",
        original_transaction_id: `rctx-${userId}`,
        transaction_id: `rctx2-${userId}`,
        price_in_purchased_currency: AMOUNT,
        subscriber_attributes: { $email: { value: `${userId}@example.com` } },
        purchased_at_ms: now - 1000,
        expiration_at_ms: now + DAY,
        event_timestamp_ms: now,
        ...over,
      };
    }

    const post = (body: unknown) =>
      POST(
        new Request("http://t/api/webhooks/revenuecat", {
          method: "POST",
          headers: { authorization: "Bearer fixture" },
          body: JSON.stringify({ event: body }),
        }),
      );

    const outcomeOf = async (eventId: string) =>
      (
        await db.query.storeBillingEvents.findFirst({
          where: eq(storeBillingEvents.eventId, `rc:${eventId}`),
        })
      )?.outcome;

    beforeAll(async () => {
      await testDb.create();
      await connectTestDb(client);
    });
    afterAll(async () => {
      await client.end();
      await testDb.drop();
    });
    beforeEach(() => {
      vi.stubEnv("STORE_BILLING_ENABLED", "1");
      vi.stubEnv("REVENUECAT_TIMETRACK_WEBHOOK_SECRET", "fixture");
      vi.stubEnv("REVENUECAT_TIMETRACK_IOS_APP_ID", "ios");
      vi.stubEnv("REVENUECAT_TIMETRACK_ANDROID_APP_ID", "android");
      h.captureException.mockReset();
    });
    afterEach(() => {
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
    });

    /** Hver opsætning returnerer brugerens id. */
    const blocked: [string, () => Promise<string>][] = [
      ["unknown_account", async () => "rcuser-missing"],
      ["ambiguous_org", async () => (await user("owner", "owner")).id],
      [
        "different_purchase",
        async () => {
          const { id, orgIds } = await user("owner");
          await subscription(id, {
            organizationId: orgIds[0],
            storeProvider: "apple",
            storeStatus: "active",
            storeEnvironment: "Production",
            storeOriginalTransactionId: `other-${id}`,
            storeLastEventAt: new Date(Date.now() - DAY),
          });
          return id;
        },
      ],
      [
        "web_subscription",
        async () => {
          const { id, orgIds } = await user("owner");
          await subscription(id, {
            organizationId: orgIds[0],
            stripeSubscriptionId: `stripe-${id}`,
          });
          return id;
        },
      ],
      ["not_owner", async () => (await user("member")).id],
      [
        "multi_member",
        async () => {
          const { id, orgIds } = await user("owner");
          const other = await user();
          await db.insert(members).values({
            id: `m-extra-${id}`,
            organizationId: orgIds[0],
            userId: other.id,
            role: "member",
          });
          return id;
        },
      ],
    ];

    it.each(blocked)(
      "%s: én alarm, også når hændelsen leveres igen",
      async (outcome, setup) => {
        const userId = await setup();
        const evt = event(userId);

        expect((await post(evt)).status).toBe(204);
        expect(h.captureException).toHaveBeenCalledOnce();
        expect(await outcomeOf(evt.id)).toBe(outcome);

        expect((await post(evt)).status).toBe(204);
        expect(h.captureException).toHaveBeenCalledOnce();

        const [error, context] = h.captureException.mock.calls[0];
        expect(error.message).toBe(
          `RevenueCat webhook: paid purchase without access (${outcome})`,
        );
        // Hele konteksten: et nyt felt skal vurderes, før det kan sendes.
        expect(context).toEqual({
          tags: { source: "webhook", route: "/api/webhooks/revenuecat" },
          user: undefined,
          extra: {
            outcome,
            eventType: "INITIAL_PURCHASE",
            store: "APP_STORE",
            brand: "timetrack",
          },
          fingerprint: ["revenuecat-paid-without-access", outcome],
        });
        const sent = JSON.stringify([
          error.message,
          error.stack,
          error.cause ?? null,
          context,
        ]);
        for (const secret of [
          userId,
          evt.id,
          evt.original_transaction_id,
          evt.transaction_id,
          evt.product_id,
          String(AMOUNT),
          "@example.com",
        ])
          expect(sent).not.toContain(secret);
      },
    );

    it("samler samme udfald på tværs af kunder, butik og hændelsestype", async () => {
      await post(event("rcuser-gone-a"));
      await post(
        event("rcuser-gone-b", {
          type: "RENEWAL",
          app_id: "android",
          store: "PLAY_STORE",
          product_id: "solo:yearly",
        }),
      );

      expect(h.captureException).toHaveBeenCalledTimes(2);
      const [a, b] = h.captureException.mock.calls;
      expect(b[1].extra).toMatchObject({
        eventType: "RENEWAL",
        store: "PLAY_STORE",
      });
      expect(b[1].fingerprint).toEqual(a[1].fingerprint);
      expect(b[0].message).toBe(a[0].message);
    });

    it("en betalingsfrist (grace_period) er også et levende køb", async () => {
      const now = Date.now();
      const evt = event("rcuser-gone-grace", {
        type: "BILLING_ISSUE",
        expiration_at_ms: now - 1000,
        grace_period_expiration_at_ms: now + DAY,
      });

      expect((await post(evt)).status).toBe(204);
      expect(h.captureException).toHaveBeenCalledOnce();
    });

    it("et udløbet køb uden konto giver ingen alarm", async () => {
      const evt = event("rcuser-gone-expired", {
        type: "EXPIRATION",
        expiration_at_ms: Date.now() - 1000,
      });

      expect((await post(evt)).status).toBe(204);
      expect(await outcomeOf(evt.id)).toBe("unknown_account");
      expect(h.captureException).not.toHaveBeenCalled();
    });

    it("applied, stale, past_period og unbound giver ingen alarm", async () => {
      const { id } = await user("owner");
      const now = Date.now();
      const steps: [string, Record<string, unknown>][] = [
        ["applied", {}],
        ["stale", { event_timestamp_ms: now - DAY }],
        [
          "past_period",
          { event_timestamp_ms: now + 5000, purchased_at_ms: now - DAY },
        ],
      ];
      for (const [outcome, over] of steps) {
        const evt = event(id, {
          purchased_at_ms: now - 1000,
          ...over,
          id: `rcevent-${outcome}`,
        });
        expect((await post(evt)).status).toBe(204);
        expect(await outcomeOf(evt.id)).toBe(outcome);
      }
      const ended = event((await user("owner")).id, { type: "EXPIRATION" });
      expect((await post(ended)).status).toBe(204);
      expect(await outcomeOf(ended.id)).toBe("unbound");

      expect(h.captureException).not.toHaveBeenCalled();
    });

    it("alarmen venter på, at transaktionen er gennemført", async () => {
      const evt = event("rcuser-gone-rollback");
      const transaction = db.transaction.bind(db);
      vi.spyOn(db, "transaction").mockImplementationOnce((run) =>
        transaction(async (tx) => {
          await run(tx);
          throw new Error("commit failed");
        }),
      );
      const messages = () =>
        h.captureException.mock.calls.map(([error]) => error.message);

      expect((await post(evt)).status).toBe(503);
      expect(await outcomeOf(evt.id)).toBeUndefined();
      expect(messages()).toEqual(["commit failed"]);

      // RevenueCat prøver igen: nu gemmes udfaldet, og alarmen sendes.
      expect((await post(evt)).status).toBe(204);
      expect(messages()).toEqual([
        "commit failed",
        "RevenueCat webhook: paid purchase without access (unknown_account)",
      ]);
    });

    it("en fejl i alarmen ændrer hverken svar eller lagring", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      h.captureException.mockImplementation(() => {
        throw new Error("Sentry is down");
      });
      const evt = event("rcuser-gone-sentry");

      expect((await post(evt)).status).toBe(204);
      expect(h.captureException).toHaveBeenCalledOnce();
      expect(await outcomeOf(evt.id)).toBe("unknown_account");
    });
  },
);
