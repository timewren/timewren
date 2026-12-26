/**
 * INTEGRATION: ét varsel pr. TimeWren-prøve via email_delivery_logs (#1291).
 * Kører kun med TEST_DATABASE_URL sat.
 */
import { drizzle } from "drizzle-orm/postgres-js";
import type Stripe from "stripe";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import * as schema from "@/lib/db/schema";
import {
  emailDeliveryLogs,
  members,
  organizations,
  users,
} from "@/lib/db/schema";
import { connectTestDb, testPostgres } from "@/test/test-db";
import {
  handleTimewrenStripeEvent,
  timewrenWebhookDatabase,
} from "../timewren-stripe-webhook";
import {
  claimTrialEndingNotice,
  finishTrialEndingNotice,
  TRIAL_ENDING_STALE_MS,
} from "../trial-ending-notice";

describe.skipIf(!process.env.TEST_DATABASE_URL)(
  "varsel før TimeWren-prøven trækker kortet (integration)",
  () => {
    const scratch = `tw_trial_ending_it_${Date.now()}`;
    const admin = testPostgres({ max: 1 });
    // Flere forbindelser, så kravene faktisk kan køre samtidig.
    const client = testPostgres({
      max: 4,
      connection: { search_path: scratch },
    });
    const db = drizzle(client, { schema });
    const now = new Date("2027-01-10T12:00:00.123Z");
    const later = (ms: number) => new Date(now.getTime() + ms);
    const notice = {
      trialKey: "sub_1/1798632000",
      subscriptionId: "sub_1",
      organizationId: "org_1",
      userId: "user_1",
      to: "owner@example.com",
    };
    const claim = (at = now, over: Partial<typeof notice> = {}) =>
      claimTrialEndingNotice(db, { ...notice, ...over }, at);
    async function claimed(at = now) {
      const c = await claim(at);
      if (c.outcome !== "claimed") throw new Error(c.outcome);
      return c;
    }
    const rows = () => db.select().from(emailDeliveryLogs);

    beforeAll(async () => {
      await connectTestDb(admin, client);
      await admin.unsafe(`CREATE SCHEMA ${scratch}`);
      for (const table of [
        "email_delivery_logs",
        "sent_emails",
        "subscriptions",
        "organizations",
        "members",
        "user",
      ]) {
        await admin.unsafe(
          `CREATE TABLE ${scratch}."${table}" (LIKE public."${table}" INCLUDING ALL)`,
        );
      }
    });
    beforeEach(async () => {
      await db.delete(emailDeliveryLogs);
    });
    afterAll(async () => {
      await admin.unsafe(`DROP SCHEMA ${scratch} CASCADE`);
      await client.end();
      await admin.end();
    });

    it("samtidige krav for samme prøve: kun ét må sende", async () => {
      const results = await Promise.all(
        Array.from({ length: 4 }, () => claim()),
      );
      expect(results.map((r) => r.outcome).sort()).toEqual([
        "claimed",
        "in_progress",
        "in_progress",
        "in_progress",
      ]);
      expect(await rows()).toHaveLength(1);
    });

    it("sendt: rækken har modtager og Resend-id, og et senere krav afvises", async () => {
      await finishTrialEndingNotice(db, await claimed(), {
        status: "sent",
        messageId: "re_1",
      });
      expect(await rows()).toMatchObject([
        {
          templateType: "trial_ending",
          status: "sent",
          to: "owner@example.com",
          userId: "user_1",
          messageId: "re_1",
          metadata: {
            subscriptionId: "sub_1",
            organizationId: "org_1",
            trialKey: "sub_1/1798632000",
          },
        },
      ]);
      expect(await claim(later(30 * 86_400_000))).toEqual({
        outcome: "already_sent",
      });
    });

    it("en anden prøve har sin egen række", async () => {
      await finishTrialEndingNotice(db, await claimed(), { status: "sent" });
      const other = await claim(now, { trialKey: "sub_1/1799000000" });
      expect(other.outcome).toBe("claimed");
      expect(await rows()).toHaveLength(2);
    });

    it.each(["failed", "skipped"] as const)(
      "%s: et nyt event må prøve igen, også med en ny modtager",
      async (status) => {
        await finishTrialEndingNotice(db, await claimed(), { status });
        const again = await claim(later(1000), {
          userId: "user_2",
          to: "new@example.com",
        });
        expect(again.outcome).toBe("claimed");
        expect(await rows()).toMatchObject([
          { status: "sending", userId: "user_2", to: "new@example.com" },
        ]);
      },
    );

    it("en død handler: kravet kan først overtages, når det er forældet", async () => {
      const dead = await claimed();
      const early = await claim(later(TRIAL_ENDING_STALE_MS));
      expect(early.outcome).toBe("in_progress");
      const takeover = await claimed(later(TRIAL_ENDING_STALE_MS + 1));
      // Den gamle handler vågner og må ikke overskrive overtagelsen.
      await finishTrialEndingNotice(db, dead, { status: "failed" });
      expect(await rows()).toMatchObject([{ status: "sending" }]);
      await finishTrialEndingNotice(db, takeover, { status: "sent" });
      expect(await rows()).toMatchObject([{ status: "sent" }]);
    });

    it("webhooken logger den faktiske modtager og sender kun én gang", async () => {
      vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_unit");
      vi.stubEnv("MULTIBRAND_ENABLED", "1");
      vi.stubEnv("TIMEWREN_APP_ENABLED", "1");
      await db.insert(organizations).values({
        id: "org_1",
        name: "TW",
        slug: scratch,
        brand: "timewren",
      });
      await db
        .insert(users)
        .values({ id: "owner_1", email: "owner@example.com", name: "Owner" });
      await db.insert(members).values({
        id: "member_1",
        organizationId: "org_1",
        userId: "owner_1",
        role: "owner",
      });
      const trialStart = Math.floor(Date.now() / 1000) - 11 * 86_400;
      const sub = {
        id: "sub_1",
        status: "trialing",
        customer: "cus_1",
        trial_start: trialStart,
        trial_end: trialStart + 14 * 86_400,
        // Checkout-aktøren er ikke længere medlem; ejeren varsles.
        metadata: {
          brand: "timewren",
          organizationId: "org_1",
          userId: "former_admin",
          planTier: "solo",
        },
      } as unknown as Stripe.Subscription;
      const sendTrialEnding = vi.fn(async () => ({ data: { id: "re_1" } }));
      const fire = (id: string) =>
        handleTimewrenStripeEvent(
          {
            id,
            type: "customer.subscription.trial_will_end",
            data: { object: sub },
          } as Stripe.Event,
          {
            ...timewrenWebhookDatabase(db),
            retrieveSubscription: async () => sub,
            retrieveInvoice: vi.fn(),
            cancelSubscription: vi.fn(),
            sendCancellation: vi.fn(),
            sendPaymentFailed: vi.fn(),
            previewNextInvoiceAmount: async () => 1375,
            sendTrialEnding,
            appUrl: "https://timewren.com",
            formatAmount: String,
            notifyStoreOverlap: vi.fn(),
          },
        );
      try {
        await fire("evt_1");
        await fire("evt_2");
      } finally {
        vi.unstubAllEnvs();
      }
      expect(sendTrialEnding).toHaveBeenCalledTimes(1);
      expect(await rows()).toMatchObject([
        {
          status: "sent",
          to: "owner@example.com",
          userId: "owner_1",
          messageId: "re_1",
          metadata: {
            subscriptionId: "sub_1",
            organizationId: "org_1",
            trialKey: `sub_1/${trialStart}`,
          },
        },
      ]);
    });
  },
);
