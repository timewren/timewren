/**
 * Betalings-webhooks mod en rigtig database: samtidige og gentagne
 * leveringer, en klippekort-levering der fejler én gang, og den daglige
 * sammenligning med Stripe.
 */

import { createHmac, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import Stripe from "stripe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.STRIPE_SECRET_KEY = "sk_test_dummy_not_a_real_key";
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
  process.env.ALUNTA_WEBHOOK_SECRET = "alunta-test";
});
vi.mock("@/lib/email/desktop-license", () => ({
  sendLicenseKeyEmail: vi.fn(async () => {
    await new Promise((r) => setTimeout(r, 100));
  }),
}));
vi.mock("@/lib/email/alunta-klippekort", () => ({
  sendAluntaKlippekortCreatedEmail: vi.fn(),
}));
vi.mock("@/lib/notifications/admin", () => ({ notifyAdmin: vi.fn() }));

import { POST as klippekortPost } from "@/app/api/alunta/klippekort/[token]/route";
import { POST as aluntaPost } from "@/app/api/alunta/webhook/route";
import { POST as stripePost } from "@/app/api/webhooks/stripe/route";
import { compareTimewrenSubscriptions } from "@/lib/billing/timewren-compare";
import { db } from "@/lib/db";
import {
  aluntaKlippekortTokens,
  aluntaPlanMappings,
  clients,
  desktopLicenses,
  organizations,
  prepaidPackages,
  subscriptions,
  webhookEvents,
} from "@/lib/db/schema";
import { notifyAdmin } from "@/lib/notifications/admin";
import { hashToken } from "@/lib/security/token-hash";
import {
  seedAccount,
  webCaller,
} from "@/lib/trpc/routers/ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";
const stripe = new Stripe("sk_test_dummy_not_a_real_key");

function stripeEvent(object: Record<string, unknown>) {
  const id = `evt_${randomUUID()}`;
  const payload = JSON.stringify({
    id,
    object: "event",
    type: "checkout.session.completed",
    data: { object },
  });
  return () =>
    stripePost(
      new Request("http://localhost/api/webhooks/stripe", {
        method: "POST",
        body: payload,
        headers: {
          "stripe-signature": stripe.webhooks.generateTestHeaderString({
            payload,
            secret: "whsec_test",
          }),
        },
      }),
    );
}

describe.skipIf(!enabled)("betalings-webhooks", () => {
  beforeEach(() => {
    vi.mocked(notifyAdmin).mockClear();
    for (const level of ["log", "warn", "error"] as const) {
      vi.spyOn(console, level).mockImplementation(() => {});
    }
  });
  afterEach(() => vi.restoreAllMocks());

  it("Stripe: to samtidige leveringer af et licenskøb giver én licens", async () => {
    const paymentIntent = `pi_${randomUUID()}`;
    const deliver = stripeEvent({
      id: `cs_${randomUUID()}`,
      object: "checkout.session",
      payment_status: "paid",
      customer_email: "koeber@kunde.test",
      payment_intent: paymentIntent,
      amount_total: 49_900,
      metadata: {},
    });
    const statuses = (await Promise.all([deliver(), deliver()])).map(
      (r) => r.status,
    );
    expect(statuses.sort()).toEqual([200, 409]);
    // Stripe leverer igen efter 409; så er eventet afsluttet.
    expect((await deliver()).status).toBe(200);
    const licenses = await db
      .select()
      .from(desktopLicenses)
      .where(eq(desktopLicenses.stripePaymentIntentId, paymentIntent));
    expect(licenses).toHaveLength(1);
  });

  it("Alunta: en levering, der kommer for sent, gemmes til gennemsyn med én alarm", async () => {
    const subscription = randomUUID();
    const deliver = () => {
      const body = JSON.stringify({
        event: "subscription.renewed",
        test_mode: false,
        timestamp: "2026-01-01T10:00:00Z",
        data: { subscription: { uuid: subscription, status: "active" } },
      });
      return aluntaPost(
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
    };
    await deliver();
    await deliver();
    const rows = await db
      .select()
      .from(webhookEvents)
      .where(
        eq(
          webhookEvents.eventId,
          `subscription.renewed-2026-01-01T10:00:00Z-${subscription}`,
        ),
      );
    expect(rows).toMatchObject([{ status: "needs_review", source: "alunta" }]);
    expect(notifyAdmin).toHaveBeenCalledTimes(1);
  });

  async function seedKlippekort() {
    const acc = await seedAccount();
    const secret = randomUUID();
    const [client] = await db
      .insert(clients)
      .values({
        userId: acc.userId,
        organizationId: acc.orgId,
        name: "Kortkunde ApS",
      } as never)
      .returning();
    const [token] = await db
      .insert(aluntaKlippekortTokens)
      .values({
        userId: acc.userId,
        organizationId: acc.orgId,
        tokenHash: hashToken(secret),
      })
      .returning();
    const plan = randomUUID();
    await db.insert(aluntaPlanMappings).values({
      userId: acc.userId,
      organizationId: acc.orgId,
      tokenId: token.id,
      aluntaPlanUuid: plan,
      aluntaPlanName: "10 timer",
      clientId: client.id,
      hoursPerPeriod: "10",
      hourlyRate: "800",
    } as never);
    const deliver = (invoice?: { uuid: string; status: string }) =>
      klippekortPost(
        new Request("http://localhost/api/alunta/klippekort/x", {
          method: "POST",
          body: JSON.stringify({
            event: "invoice.created",
            timestamp: "2026-12-01T10:00:00Z",
            data: { plan: { uuid: plan, name: "10 timer" }, invoice },
          }),
        }),
        { params: Promise.resolve({ token: secret }) },
      );
    const packages = () =>
      db
        .select()
        .from(prepaidPackages)
        .where(eq(prepaidPackages.clientId, client.id));
    return { acc, deliver, packages };
  }

  it("klippekort: fejler første levering, giver den næste præcis ét kort", async () => {
    const { acc, deliver, packages } = await seedKlippekort();
    const invoice = { uuid: randomUUID(), status: "paid" };
    vi.spyOn(db, "transaction").mockRejectedValueOnce(new Error("db nede"));
    expect((await deliver(invoice)).status).toBe(500);
    expect(await packages()).toHaveLength(0);

    expect((await deliver(invoice)).status).toBe(200);
    expect((await deliver(invoice)).status).toBe(200);
    expect(await packages()).toHaveLength(1);
    // Brugeren kan se leveringen i indstillingerne.
    const log = await webCaller(acc).aluntaKlippekort.getRecentWebhooks();
    expect(log.map((e) => e.status)).toEqual(["success"]);
  });

  it("klippekort: en faktura uden id prøves ikke igen blindt", async () => {
    const { deliver, packages } = await seedKlippekort();
    vi.spyOn(db, "transaction").mockRejectedValueOnce(new Error("db nede"));
    expect((await deliver()).status).toBe(200);
    await deliver();
    expect(await packages()).toHaveLength(0);
  });

  it("sammenligningen finder betaling uden adgang og adgang uden betaling", async () => {
    const seedSub = async (status: string) => {
      const acc = await seedAccount();
      await db
        .update(organizations)
        .set({ brand: "timewren" })
        .where(eq(organizations.id, acc.orgId));
      const stripeId = `sub_${randomUUID()}`;
      await db
        .update(subscriptions)
        .set({ status, stripeSubscriptionId: stripeId })
        .where(eq(subscriptions.organizationId, acc.orgId));
      return stripeId;
    };
    const fine = await seedSub("active");
    const noAccess = await seedSub("free");
    const ended = await seedSub("active");
    const unknown = `sub_${randomUUID()}`;
    const justCreated = `sub_${randomUUID()}`;
    const now = Date.now() / 1000;
    const inStripe = [
      { id: fine, status: "active", created: now - 86_400 },
      { id: noAccess, status: "active", created: now - 86_400 },
      { id: ended, status: "canceled", created: now - 86_400 },
      { id: unknown, status: "trialing", created: now - 86_400 },
      { id: justCreated, status: "active", created: now - 60 },
    ].map((s) => ({ ...s, metadata: { brand: "timewren" } }));
    const result = await compareTimewrenSubscriptions(db, {
      subscriptions: {
        async *list() {
          yield* inStripe;
          yield {
            id: "sub_other",
            status: "active",
            created: 0,
            metadata: {},
          };
        },
      },
    });
    expect(result.paidWithoutAccess.sort()).toEqual([noAccess, unknown].sort());
    expect(result.accessWithoutPayment).toContain(ended);
    expect(result.accessWithoutPayment).not.toContain(fine);
  });
});
