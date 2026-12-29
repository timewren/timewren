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
/** Mailudbyderen. Selve mailen bygges af den rigtige kode. */
type Mail = { to: string; text: string };
const sendMail = vi.hoisted(() =>
  vi.fn(
    async (
      _mail: { to: string; text: string },
      _options?: { idempotencyKey?: string },
    ): Promise<{ data: unknown; error: unknown }> => {
      await new Promise((r) => setTimeout(r, 100));
      return { data: { id: "mail" }, error: null };
    },
  ),
);
vi.mock("@/lib/resend", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/resend")>()),
  resend: { emails: { send: sendMail } },
}));
vi.mock("@/lib/email/transport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/email/transport")>()),
  isMailAvailable: () => true,
}));
const refunded = vi.hoisted(() => new Set<string>());
/** Abonnementer hos Stripe, og hvad der sker, mens opslag nr. `n` er på vej. */
const stripeSubs = vi.hoisted(
  () =>
    new Map<
      string,
      {
        status: string;
        lookups: number;
        duringLookup: (n: number) => Promise<void>;
      }
    >(),
);
vi.mock("@/lib/stripe", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/stripe")>();
  return {
    ...original,
    createStripe: (...args: Parameters<typeof original.createStripe>) => {
      const client = original.createStripe(...args);
      client.paymentIntents.retrieve = (async (id: string) => ({
        latest_charge: { refunded: refunded.has(id) },
      })) as never;
      client.subscriptions.retrieve = (async (id: string) => {
        const sub = stripeSubs.get(id);
        if (!sub) throw new Error("ukendt abonnement");
        const answer = { id, status: sub.status, items: { data: [] } };
        sub.lookups++;
        await sub.duringLookup(sub.lookups);
        return answer;
      }) as never;
      return client;
    },
  };
});
vi.mock("@/lib/email/alunta-klippekort", () => ({
  sendAluntaKlippekortCreatedEmail: vi.fn(),
}));
vi.mock("@/lib/notifications/admin", () => ({
  notifyAdmin: vi.fn(async () => true),
}));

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
  users,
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

function stripeEvent(
  object: Record<string, unknown>,
  type = "checkout.session.completed",
) {
  const id = `evt_${randomUUID()}`;
  const payload = JSON.stringify({
    id,
    object: "event",
    type,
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
    vi.mocked(notifyAdmin).mockReset();
    sendMail.mockReset();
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

  it.each([
    ["betalt", 49_900],
    ["til 0 kr.", 0],
  ])(
    "Stripe: et nyt køb (%s) giver én licens og én mail, også når mailen fejler første gang",
    async (_name, amount) => {
      const buy = async (failFirst: boolean) => {
        sendMail.mockClear();
        const customer = `cus_${randomUUID()}`;
        const deliver = stripeEvent({
          id: `cs_${randomUUID()}`,
          object: "checkout.session",
          payment_status: amount ? "paid" : "no_payment_required",
          customer,
          customer_email: "koeber@kunde.test",
          payment_intent: amount ? `pi_${randomUUID()}` : null,
          amount_total: amount,
          metadata: {},
        });
        if (failFirst) {
          sendMail.mockResolvedValueOnce({
            data: null,
            error: { name: "internal_server_error", message: "nede" },
          });
          expect((await deliver()).status).toBe(500);
        }
        expect((await deliver()).status).toBe(200);
        // En gentaget besked om et afsluttet køb sender ikke mailen igen.
        expect((await deliver()).status).toBe(200);
        const licenses = await db
          .select()
          .from(desktopLicenses)
          .where(eq(desktopLicenses.stripeCustomerId, customer));
        expect(licenses).toHaveLength(1);
        expect(licenses[0].isActive).toBe(true);
        const [mail] = sendMail.mock.lastCall as [Mail];
        expect(mail.to).toBe("koeber@kunde.test");
        expect(mail.text).toContain(licenses[0].licenseKey);
        // Samme nøgle ved hvert forsøg, så udbyderen højst sender én mail.
        const keys = sendMail.mock.calls.map(([, o]) => o?.idempotencyKey);
        expect(keys[0]).toBeTruthy();
        expect(new Set(keys).size).toBe(1);
        // Og samme indhold: ellers afviser udbyderen det nye forsøg.
        const mails = sendMail.mock.calls.map(([m]) => JSON.stringify(m));
        expect(new Set(mails).size).toBe(1);
        return keys.length;
      };
      expect(await buy(false)).toBe(1);
      expect(await buy(true)).toBe(2);
    },
  );

  /** Et licenskøb, der kan leveres igen og igen. */
  function licensePurchase(session: Record<string, unknown> = {}) {
    const customer = `cus_${randomUUID()}`;
    const email = `${randomUUID()}@kunde.test`;
    const deliver = stripeEvent({
      id: `cs_${randomUUID()}`,
      object: "checkout.session",
      payment_status: "paid",
      customer,
      customer_email: email,
      payment_intent: `pi_${randomUUID()}`,
      amount_total: 49_900,
      metadata: {},
      ...session,
    });
    const licenses = () =>
      db
        .select()
        .from(desktopLicenses)
        .where(eq(desktopLicenses.stripeCustomerId, customer));
    return { customer, email, deliver, licenses };
  }

  /**
   * En mailudbyder, der husker nøglen, også når svaret går tabt, og afviser den
   * med et andet indhold. Giver de mails, køberen faktisk har fået.
   */
  function rememberingProvider(lostAnswers: number): Mail[] {
    const seen = new Map<string, string>();
    const delivered: Mail[] = [];
    sendMail.mockImplementation(async (mail, options) => {
      const key = String(options?.idempotencyKey);
      const content = JSON.stringify(mail);
      const known = seen.get(key);
      if (known !== undefined && known !== content)
        return { data: null, error: { name: "invalid_idempotent_request" } };
      if (known === undefined) delivered.push(mail);
      seen.set(key, content);
      if (lostAnswers-- > 0) throw new Error("svaret gik tabt");
      return { data: { id: "mail" }, error: null };
    });
    return delivered;
  }

  it("Stripe: mange forsøg med samme indhold giver én mail og én licens", async () => {
    const delivered = rememberingProvider(4);
    const { deliver, licenses } = licensePurchase();
    for (const status of [500, 500, 500, 500, 200, 200]) {
      expect((await deliver()).status).toBe(status);
    }
    expect(sendMail).toHaveBeenCalledTimes(5);
    expect(delivered).toHaveLength(1);
    const [license, ...more] = await licenses();
    expect(more).toEqual([]);
    expect(delivered[0].text).toContain(license.licenseKey);
  });

  it("Stripe: køberen får den samme nøgle, selv om mailen ændrer sig mellem forsøgene", async () => {
    const delivered = rememberingProvider(2);
    const { email, deliver, licenses } = licensePurchase();
    expect((await deliver()).status).toBe(500);
    // Nu opretter køberen en konto, så mailen får et navn.
    await db
      .insert(users)
      .values({ id: randomUUID(), name: "Ny Konto", email });
    expect((await deliver()).status).toBe(500);
    expect((await deliver()).status).toBe(200);
    expect(sendMail).toHaveBeenCalledTimes(3);
    const [license, ...more] = await licenses();
    expect(more).toEqual([]);
    expect(delivered).toHaveLength(2);
    expect(delivered[1].text).toContain("Ny Konto");
    for (const mail of delivered) {
      expect(mail.to).toBe(email);
      expect(mail.text).toContain(license.licenseKey);
    }
  });

  it("Stripe: vi får besked én gang, når mailen med nøglen bliver ved med at fejle", async () => {
    const { email, deliver, licenses } = licensePurchase();
    for (const alerts of [0, 1, 1, 1]) {
      sendMail.mockResolvedValueOnce({ data: null, error: { name: "nede" } });
      expect((await deliver()).status).toBe(500);
      expect(notifyAdmin).toHaveBeenCalledTimes(alerts);
    }
    const [license, ...more] = await licenses();
    expect(more).toEqual([]);
    const [kind, { reason }] = vi.mocked(notifyAdmin).mock.calls[0] as [
      string,
      { reason: string },
    ];
    expect(kind).toBe("webhook_rejected");
    expect(reason).not.toContain(email);
    expect(reason).not.toContain(license.licenseKey);
    expect((await deliver()).status).toBe(200);
    expect((sendMail.mock.lastCall as [Mail])[0].text).toContain(
      license.licenseKey,
    );
    expect(notifyAdmin).toHaveBeenCalledTimes(1);
  });

  it("Stripe: en besked til os, der ikke kom afsted, prøves igen, og kun til den gør", async () => {
    vi.mocked(notifyAdmin)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(false);
    const { deliver, licenses } = licensePurchase();
    for (const alerts of [0, 1, 2, 3, 3, 3]) {
      sendMail.mockResolvedValueOnce({ data: null, error: { name: "nede" } });
      expect((await deliver()).status).toBe(500);
      expect(notifyAdmin).toHaveBeenCalledTimes(alerts);
    }
    expect((await deliver()).status).toBe(200);
    expect(notifyAdmin).toHaveBeenCalledTimes(3);
    const [license, ...more] = await licenses();
    expect(more).toEqual([]);
    expect(sendMail).toHaveBeenCalledTimes(7);
    for (const [mail] of sendMail.mock.calls)
      expect(mail.text).toContain(license.licenseKey);
  });

  it("Stripe: når mailen er sendt, svarer vi 200, selv om beskeden til os fejlede", async () => {
    vi.mocked(notifyAdmin).mockResolvedValue(false);
    const { deliver } = licensePurchase();
    sendMail
      .mockResolvedValueOnce({ data: null, error: { name: "nede" } })
      .mockResolvedValueOnce({ data: null, error: { name: "nede" } });
    for (const status of [500, 500, 200, 200]) {
      expect((await deliver()).status).toBe(status);
    }
    expect(sendMail).toHaveBeenCalledTimes(3);
    expect(notifyAdmin).toHaveBeenCalledTimes(1);
  });

  it("Stripe: et køb til 0 kr. får sin egen licens, selv om kunden har en betalt", async () => {
    const paid = licensePurchase();
    expect((await paid.deliver()).status).toBe(200);
    const free = licensePurchase({
      customer: paid.customer,
      payment_status: "no_payment_required",
      payment_intent: null,
      amount_total: 0,
    });
    sendMail.mockResolvedValueOnce({ data: null, error: { name: "nede" } });
    expect((await free.deliver()).status).toBe(500);
    expect((await free.deliver()).status).toBe(200);
    const licenses = await paid.licenses();
    expect(licenses).toHaveLength(2);
    const own = licenses.find((l) => l.stripePaymentIntentId === null);
    const [mail] = sendMail.mock.lastCall as [Mail];
    expect(mail.to).toBe(free.email);
    expect(mail.text).toContain(own?.licenseKey);
  });

  it.each(["køb først", "refundering først"])(
    "Stripe: et fuldt refunderet licenskøb ender slukket (%s)",
    async (order) => {
      const paymentIntent = `pi_${randomUUID()}`;
      const purchase = stripeEvent({
        id: `cs_${randomUUID()}`,
        object: "checkout.session",
        payment_status: "paid",
        customer_email: "koeber@kunde.test",
        payment_intent: paymentIntent,
        amount_total: 49_900,
        metadata: {},
      });
      const refund = stripeEvent(
        {
          id: `ch_${randomUUID()}`,
          object: "charge",
          refunded: true,
          payment_intent: paymentIntent,
          metadata: {},
        },
        "charge.refunded",
      );
      if (order === "køb først") await purchase();
      refunded.add(paymentIntent);
      expect((await refund()).status).toBe(200);
      if (order !== "køb først") expect((await purchase()).status).toBe(200);
      const licenses = await db
        .select({ isActive: desktopLicenses.isActive })
        .from(desktopLicenses)
        .where(eq(desktopLicenses.stripePaymentIntentId, paymentIntent));
      expect(licenses).toEqual([{ isActive: false }]);
    },
  );

  it.each([
    ["før licensen er gemt", 1, []],
    ["lige efter at licensen er gemt", 2, [{ isActive: false }]],
  ])(
    "Stripe: slutter abonnementet %s, ender licensen slukket",
    async (_name, lookup, found) => {
      sendMail.mockClear();
      const subscription = `sub_${randomUUID()}`;
      const licenses = () =>
        db
          .select({ isActive: desktopLicenses.isActive })
          .from(desktopLicenses)
          .where(eq(desktopLicenses.stripeSubscriptionId, subscription));
      const ended = stripeEvent(
        { id: subscription, object: "subscription", metadata: {} },
        "customer.subscription.deleted",
      );
      let duringPurchase: unknown[] | undefined;
      const state = {
        status: "active",
        lookups: 0,
        duringLookup: async (n: number) => {
          if (n !== lookup) return;
          state.status = "canceled";
          expect((await ended()).status).toBe(200);
          duringPurchase = await licenses();
        },
      };
      stripeSubs.set(subscription, state);
      const purchase = stripeEvent({
        id: `cs_${randomUUID()}`,
        object: "checkout.session",
        payment_status: "paid",
        customer_email: "koeber@kunde.test",
        subscription,
        metadata: {},
      });
      expect((await purchase()).status).toBe(200);
      // Første gang fandt afslutningen ingen licens at slukke.
      expect(duringPurchase).toEqual(found);
      expect(await licenses()).toEqual([{ isActive: false }]);
      if (lookup === 1) expect(sendMail).not.toHaveBeenCalled();
    },
  );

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
    // Sendt, efter at planen blev knyttet, og ens ved hver levering.
    const timestamp = new Date().toISOString();
    const deliver = (invoice?: { uuid: string; status: string }) =>
      klippekortPost(
        new Request("http://localhost/api/alunta/klippekort/x", {
          method: "POST",
          body: JSON.stringify({
            event: "invoice.created",
            timestamp,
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
