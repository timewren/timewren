import { PgDialect } from "drizzle-orm/pg-core";
import Stripe from "stripe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const WEBHOOK_SECRET = "whsec_unit_test_secret";

const inserts: Array<{ table: unknown; values: Record<string, unknown> }> = [];
const conflicts: Array<{
  table: unknown;
  values: Record<string, unknown>;
  opts: unknown;
}> = [];
const claims: Array<Record<string, unknown>> = [];
let claimRows: Array<{ id: string }> = [{ id: "claim_1" }];
const updates: Array<Record<string, unknown>> = [];
const deletes: unknown[] = [];
let existingLicense: Record<string, unknown> | undefined;

vi.mock("@/lib/db", () => ({
  db: {
    query: {
      webhookEvents: {
        findFirst: vi.fn(async (_arg: unknown) => undefined),
      },
      users: { findFirst: vi.fn(async () => undefined) },
      desktopLicenses: {
        findFirst: vi.fn(async () => existingLicense),
        findMany: vi.fn(async ({ where }) => {
          const query = new PgDialect().sqlToQuery(where);
          if (
            query.sql.includes('"stripe_subscription_id"') &&
            query.params[0] === "sub_test_1"
          )
            return [{ id: "annual" }];
          return [{ id: "annual" }, { id: "lifetime" }];
        }),
      },
    },
    insert: (table: unknown) => ({
      values: (values: Record<string, unknown>) => {
        inserts.push({ table, values });
        return Object.assign(Promise.resolve(), {
          returning: async () => [{ id: "lic_new" }],
          // Awaited: registrér udfaldet. .returning(): TimeWrens krav på
          // eventet før behandling (claimWebhookEvent).
          onConflictDoUpdate: (opts: unknown) => ({
            // biome-ignore lint/suspicious/noThenProperty: drizzle-builder er thenable
            then: (
              resolve: (v: unknown) => unknown,
              reject: (e: unknown) => unknown,
            ) => {
              conflicts.push({ table, values, opts });
              return Promise.resolve().then(resolve, reject);
            },
            returning: async () => {
              claims.push(values);
              return claimRows;
            },
          }),
        });
      },
    }),
    update: () => ({
      set: (values: Record<string, unknown>) => ({
        where: async () => {
          updates.push(values);
        },
      }),
    }),
    delete: (table: unknown) => ({
      where: async () => {
        deletes.push(table);
      },
    }),
  },
}));

const sendLicenseKeyEmail = vi.fn(async () => undefined);
vi.mock("@/lib/email/desktop-license", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/email/desktop-license")>()),
  sendLicenseKeyEmail: (...args: unknown[]) =>
    (sendLicenseKeyEmail as (...a: unknown[]) => unknown)(...args),
}));
vi.mock("@/lib/utils/sentry", () => ({ captureRouteError: vi.fn() }));
vi.mock("@/lib/notifications/admin", () => ({ notifyAdmin: vi.fn() }));

// Hvad Stripe svarer lige nu, uanset hvad beskeden siger.
const currentSubscription = vi.fn(
  async (_id: string): Promise<Record<string, unknown>> => ({
    status: "active",
  }),
);
const currentPayment = vi.fn(
  async (_id: string): Promise<Record<string, unknown>> => ({
    latest_charge: { refunded: false },
  }),
);
const stripeOptions = vi.fn();
vi.mock("@/lib/stripe", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/stripe")>();
  return {
    ...original,
    createStripe: (...args: Parameters<typeof original.createStripe>) => {
      stripeOptions(args[1]);
      const client = original.createStripe(...args);
      client.subscriptions.retrieve = ((id: string) =>
        currentSubscription(id)) as never;
      client.paymentIntents.retrieve = ((id: string) =>
        currentPayment(id)) as never;
      return client;
    },
  };
});

// TimeWren-handleren testes for sig (timewren-stripe-webhook.test.ts); her
// kun at route'en sender brandede events dertil og ikke til desktop-flowet.
const handleTimewren = vi.fn(
  async (..._args: unknown[]): Promise<Record<string, unknown>> => ({
    outcome: "applied",
    subscriptionRowId: "row_1",
  }),
);
vi.mock("@/lib/billing/timewren-stripe-webhook", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/billing/timewren-stripe-webhook")
  >()),
  handleTimewrenStripeEvent: (...args: unknown[]) => handleTimewren(...args),
}));

import { db } from "@/lib/db";
import { notifyAdmin } from "@/lib/notifications/admin";
import { captureRouteError } from "@/lib/utils/sentry";
import { POST } from "../route";

const stripe = new Stripe("sk_test_dummy_not_a_real_key");

function signedRequest(payload: object, opts: { timestamp?: number } = {}) {
  const body = JSON.stringify(payload);
  const header = stripe.webhooks.generateTestHeaderString({
    payload: body,
    secret: WEBHOOK_SECRET,
    timestamp: opts.timestamp,
  });
  return new Request("http://localhost/api/webhooks/stripe", {
    method: "POST",
    headers: { "stripe-signature": header },
    body,
  });
}

const checkoutCompleted = {
  id: "evt_test_checkout",
  object: "event",
  type: "checkout.session.completed",
  data: {
    object: {
      id: "cs_test_1",
      object: "checkout.session",
      mode: "payment",
      customer: "cus_test_1",
      customer_email: "buyer@example.com",
      customer_details: { email: "buyer@example.com" },
      subscription: null,
      payment_intent: "pi_test_1",
      amount_total: 49900,
      metadata: {
        tier: "lifetime",
        license_tier: "lifetime",
        max_devices: "3",
      },
    },
  },
};

const chargeRefunded = (refunded: boolean) => ({
  id: "evt_test_refund",
  object: "event",
  type: "charge.refunded",
  data: {
    object: {
      id: "ch_test_1",
      object: "charge",
      refunded,
      payment_intent: "pi_test_1",
    },
  },
});

describe("POST /api/webhooks/stripe", () => {
  beforeEach(() => {
    inserts.length = 0;
    conflicts.length = 0;
    claims.length = 0;
    claimRows = [{ id: "claim_1" }];
    updates.length = 0;
    deletes.length = 0;
    existingLicense = undefined;
    sendLicenseKeyEmail.mockClear();
    currentSubscription.mockReset().mockResolvedValue({ status: "active" });
    currentPayment
      .mockReset()
      .mockResolvedValue({ latest_charge: { refunded: false } });
    process.env.STRIPE_SECRET_KEY = "sk_test_dummy_not_a_real_key";
    process.env.STRIPE_WEBHOOK_SECRET = WEBHOOK_SECRET;
  });

  // Restore console spies even when an assertion fails mid-test.
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("afviser kald uden stripe-signature", async () => {
    const res = await POST(
      new Request("http://localhost/api/webhooks/stripe", {
        method: "POST",
        body: "{}",
      }),
    );
    expect(res.status).toBe(401);
  });

  it("afviser en payload signeret med en forkert secret", async () => {
    const body = JSON.stringify(checkoutCompleted);
    const header = stripe.webhooks.generateTestHeaderString({
      payload: body,
      secret: "whsec_wrong",
    });
    const res = await POST(
      new Request("http://localhost/api/webhooks/stripe", {
        method: "POST",
        headers: { "stripe-signature": header },
        body,
      }),
    );
    expect(res.status).toBe(401);
    expect(inserts).toHaveLength(0);
  });

  it("afviser en korrekt signeret payload med for gammelt tidsstempel (tolerance)", async () => {
    const tenMinutesAgo = Math.floor(Date.now() / 1000) - 600;
    const res = await POST(
      signedRequest(checkoutCompleted, { timestamp: tenMinutesAgo }),
    );
    expect(res.status).toBe(401);
    expect(inserts).toHaveLength(0);
  });

  it.each(["updated", "deleted"])(
    "ændrer kun licensen knyttet til det konkrete abonnement (%s)",
    async (action) => {
      currentSubscription.mockResolvedValueOnce({ status: "canceled" });
      const res = await POST(
        signedRequest({
          id: `evt_desktop_${action}`,
          object: "event",
          type: `customer.subscription.${action}`,
          data: {
            object: {
              id: "sub_test_1",
              object: "subscription",
              customer: "cus_test_1",
              status: "canceled",
              metadata: {},
            },
          },
        }),
      );
      expect(res.status).toBe(200);
      expect(updates).toEqual([{ isActive: false }]);
    },
  );

  describe("beskeder, der kommer for sent", () => {
    const event = (type: string, object: Record<string, unknown>) =>
      signedRequest({
        id: `evt_late_${type}`,
        object: "event",
        type,
        data: { object: { metadata: {}, ...object } },
      });
    const subscriptionUpdated = () =>
      event("customer.subscription.updated", {
        id: "sub_test_1",
        object: "subscription",
        status: "active",
        items: { data: [{ current_period_end: 4_000_000_000 }] },
      });
    const subscriptionCheckout = () =>
      event("checkout.session.completed", {
        ...checkoutCompleted.data.object,
        mode: "subscription",
        subscription: "sub_test_1",
        payment_intent: null,
      });

    beforeEach(() => {
      vi.mocked(captureRouteError).mockClear();
      vi.spyOn(console, "warn").mockImplementation(() => {});
    });

    it("en gammel 'aktiv' gør ikke en afsluttet licens aktiv igen", async () => {
      currentSubscription.mockResolvedValue({ status: "canceled" });
      expect((await POST(subscriptionUpdated())).status).toBe(200);
      expect(updates).toEqual([{ isActive: false }]);
    });

    it("slutter abonnementet, mens beskeden behandles, ender licensen slukket", async () => {
      currentSubscription
        .mockResolvedValueOnce({ status: "active" })
        .mockResolvedValueOnce({ status: "canceled" });
      await POST(subscriptionUpdated());
      expect(updates).toEqual([{ isActive: true }, { isActive: false }]);
    });

    it("et løbende abonnement får den udløbsdato, Stripe har nu", async () => {
      currentSubscription.mockResolvedValue({
        status: "active",
        items: { data: [{ current_period_end: 4_100_000_000 }] },
      });
      await POST(subscriptionUpdated());
      expect(updates).toEqual([
        { isActive: true, expiresAt: new Date(4_100_000_000_000) },
      ]);
    });

    it("kan Stripe ikke svare, ændres intet, og beskeden prøves igen", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      currentSubscription.mockRejectedValue(new Error("Stripe nede"));
      expect((await POST(subscriptionUpdated())).status).toBe(500);
      expect(updates).toEqual([]);
    });

    it("et køb, der allerede er refunderet, giver ingen aktiv licens", async () => {
      currentPayment.mockResolvedValue({ latest_charge: { refunded: true } });
      const res = await POST(signedRequest(checkoutCompleted));
      expect(res.status).toBe(200);
      expect(currentPayment).toHaveBeenCalledWith("pi_test_1");
      expect(updates).toEqual([{ isActive: false }]);
      expect(sendLicenseKeyEmail).not.toHaveBeenCalled();
    });

    it("et gentaget køb efter en refundering sender ikke nøglen igen", async () => {
      existingLicense = { id: "lic_1", licenseKey: "TT-A", isActive: false };
      currentPayment.mockResolvedValue({ latest_charge: { refunded: true } });
      await POST(signedRequest(checkoutCompleted));
      expect(updates).toEqual([{ isActive: false }]);
      expect(sendLicenseKeyEmail).not.toHaveBeenCalled();
    });

    it("et abonnement, der allerede er slut, giver ingen aktiv licens", async () => {
      currentSubscription.mockResolvedValue({ status: "canceled" });
      await POST(subscriptionCheckout());
      expect(updates).toEqual([{ isActive: false }]);
      expect(sendLicenseKeyEmail).not.toHaveBeenCalled();
    });

    it("en delvis refundering ændrer ikke købet", async () => {
      currentPayment.mockResolvedValue({
        latest_charge: { refunded: false, amount_refunded: 100 },
      });
      await POST(signedRequest(checkoutCompleted));
      expect(updates).toEqual([]);
      expect(sendLicenseKeyEmail).toHaveBeenCalledTimes(1);
    });

    it("et opslag hos Stripe har en tidsgrænse", async () => {
      await POST(signedRequest(checkoutCompleted));
      const options = stripeOptions.mock.lastCall?.[0];
      expect(options?.timeout ?? 80_000).toBeLessThanOrEqual(10_000);
      expect(options?.maxNetworkRetries ?? 2).toBeLessThanOrEqual(1);
    });

    it("kan betalingen ikke slås op, får køberen stadig sin licens", async () => {
      currentPayment.mockRejectedValue(new Error("Stripe nede"));
      const res = await POST(signedRequest(checkoutCompleted));
      expect(res.status).toBe(200);
      expect(updates).toEqual([]);
      expect(sendLicenseKeyEmail).toHaveBeenCalledTimes(1);
      expect(captureRouteError).toHaveBeenCalledTimes(1);
    });
  });

  it("opretter licens og sender mail på signeret checkout.session.completed", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await POST(signedRequest(checkoutCompleted));
    expect(res.status).toBe(200);

    const license = inserts.find((i) => "licenseKey" in i.values)?.values;
    expect(license).toMatchObject({
      email: "buyer@example.com",
      tier: "lifetime",
      maxDevices: 3,
      isActive: true,
      stripeCustomerId: "cus_test_1",
      stripeSubscriptionId: null,
      stripePaymentIntentId: "pi_test_1",
      amountPaidDkk: 499,
      expiresAt: null,
    });
    expect(sendLicenseKeyEmail).toHaveBeenCalledTimes(1);
    expect(
      inserts.findLast((i) => i.values.eventId === "evt_test_checkout")?.values,
    ).toMatchObject({ source: "stripe", status: "success" });

    // Licensnøglen og kundens mail må aldrig havne i loggen.
    const key = String(license?.licenseKey);
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).not.toContain(key);
    expect(logged).not.toContain("buyer@example.com");
  });

  it("udsteder en TimeTrack-licens med TT-nøgle", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await POST(signedRequest(checkoutCompleted));
    const license = inserts.find((i) => "licenseKey" in i.values)?.values;
    expect(String(license?.licenseKey)).toMatch(/^TT-/);
  });

  describe("TimeWren Desktop-licens (EUR, metadata.desktop_brand)", () => {
    const timewrenCheckout = {
      ...checkoutCompleted,
      id: "evt_test_tw_desktop",
      data: {
        object: {
          ...checkoutCompleted.data.object,
          id: "cs_test_tw",
          payment_intent: "pi_test_tw",
          currency: "eur",
          amount_total: 6900,
          metadata: {
            ...checkoutCompleted.data.object.metadata,
            desktop_brand: "timewren",
            locale: "de",
          },
        },
      },
    };

    it("udsteder en TW-nøgle uden DKK-beløb og sender TimeWren-mailen", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      handleTimewren.mockClear();
      const res = await POST(signedRequest(timewrenCheckout));
      expect(res.status).toBe(200);

      const license = inserts.find((i) => "licenseKey" in i.values)?.values;
      expect(String(license?.licenseKey)).toMatch(
        /^TW-[A-HJ-NP-Z2-9]{4}(-[A-HJ-NP-Z2-9]{4}){3}$/,
      );
      expect(license).toMatchObject({
        email: "buyer@example.com",
        tier: "lifetime",
        maxDevices: 3,
        isActive: true,
        stripePaymentIntentId: "pi_test_tw",
        expiresAt: null,
        // 6900 cent er ikke 69 kr.: intet DKK-beløb gemmes for et EUR-køb.
        amountPaidDkk: null,
      });
      expect(sendLicenseKeyEmail).toHaveBeenCalledTimes(1);
      expect(sendLicenseKeyEmail).toHaveBeenCalledWith(
        expect.objectContaining({
          licenseKey: license?.licenseKey,
          locale: "de",
        }),
      );
      // Licensen udstedes af desktop-vejen, ikke af Cloud-handleren.
      expect(handleTimewren).not.toHaveBeenCalled();
    });

    it("sender den eksisterende TW-nøgle igen ved et gentaget event", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      existingLicense = {
        licenseKey: "TW-AAAA-BBBB-CCCC-DDDD",
        tier: "lifetime",
        maxDevices: 3,
      };
      await POST(signedRequest(timewrenCheckout));
      expect(inserts.find((i) => "licenseKey" in i.values)).toBeUndefined();
      expect(sendLicenseKeyEmail).toHaveBeenCalledWith(
        expect.objectContaining({ licenseKey: "TW-AAAA-BBBB-CCCC-DDDD" }),
      );
    });
  });

  it("behandler et event igen, når den tidligere kørsel fejlede", async () => {
    const res = await POST(signedRequest(checkoutCompleted));
    expect(res.status).toBe(200);

    // Kravet (claimWebhookEvent) overtager en 'error'-række; se
    // payment-webhooks.dbtest.ts for det samme mod en rigtig database.
    expect(claims[0]).toMatchObject({ eventId: "evt_test_checkout" });

    // Registreringen er en upsert, så eventId's unique-constraint holder.
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].values).toMatchObject({
      eventId: "evt_test_checkout",
      status: "success",
    });
  });

  it("registrerer fejl som upsert og svarer 500", async () => {
    sendLicenseKeyEmail.mockRejectedValueOnce(new Error("Resend nede"));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await POST(signedRequest(checkoutCompleted));
    expect(error).toHaveBeenCalled();
    expect(res.status).toBe(500);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].values).toMatchObject({
      eventId: "evt_test_checkout",
      status: "error",
      errorMessage: "Resend nede",
    });
  });

  it("genbruger eksisterende licens ved gentaget checkout-event", async () => {
    existingLicense = {
      licenseKey: "TT-TEST-TEST-TEST-TEST",
      tier: "lifetime",
      maxDevices: 3,
      email: "buyer@example.com",
    };
    const res = await POST(signedRequest(checkoutCompleted));
    expect(res.status).toBe(200);
    expect(inserts.find((i) => "licenseKey" in i.values)).toBeUndefined();
    expect(sendLicenseKeyEmail).toHaveBeenCalledTimes(1);
    expect(sendLicenseKeyEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "buyer@example.com",
        licenseKey: "TT-TEST-TEST-TEST-TEST",
        tier: "lifetime",
        maxDevices: 3,
      }),
    );
  });

  it("genbruger eksisterende abonnementslicens (opslag på subscription-id)", async () => {
    const findFirst = vi.mocked(db.query.desktopLicenses.findFirst);
    findFirst.mockClear();
    existingLicense = {
      licenseKey: "TT-SUBS-SUBS-SUBS-SUBS",
      tier: "solo",
      maxDevices: 2,
      email: "buyer@example.com",
    };
    const subscriptionCheckout = {
      ...checkoutCompleted,
      id: "evt_test_subscription_checkout",
      data: {
        object: {
          ...checkoutCompleted.data.object,
          mode: "subscription",
          subscription: "sub_test_1",
          payment_intent: null,
        },
      },
    };
    const res = await POST(signedRequest(subscriptionCheckout));
    expect(res.status).toBe(200);
    expect(inserts.find((i) => "licenseKey" in i.values)).toBeUndefined();
    expect(sendLicenseKeyEmail).toHaveBeenCalledWith(
      expect.objectContaining({ licenseKey: "TT-SUBS-SUBS-SUBS-SUBS" }),
    );

    // The lookup must go through stripe_subscription_id with the session's id.
    const seen = new WeakSet<object>();
    const whereJson = JSON.stringify(
      (findFirst.mock.calls[0]?.[0] as { where: unknown } | undefined)?.where,
      (_k, v) => {
        if (typeof v === "object" && v !== null) {
          if (seen.has(v)) return undefined;
          seen.add(v);
        }
        return v;
      },
    );
    expect(whereJson).toContain("stripe_subscription_id");
    expect(whereJson).toContain("sub_test_1");
  });

  describe("betalingsstatus på licenskøb", () => {
    const withSession = (
      type: string,
      session: Record<string, unknown>,
      id = "evt_async",
    ) => ({
      ...checkoutCompleted,
      id,
      type,
      data: { object: { ...checkoutCompleted.data.object, ...session } },
    });

    it("et ubetalt køb giver ingen licens, før betalingen er gennemført", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      await POST(
        signedRequest(
          withSession("checkout.session.completed", {
            payment_status: "unpaid",
          }),
        ),
      );
      expect(inserts.find((i) => "licenseKey" in i.values)).toBeUndefined();
      expect(sendLicenseKeyEmail).not.toHaveBeenCalled();

      await POST(
        signedRequest(
          withSession(
            "checkout.session.async_payment_succeeded",
            { payment_status: "paid" },
            "evt_async_2",
          ),
        ),
      );
      expect(inserts.filter((i) => "licenseKey" in i.values)).toHaveLength(1);
    });

    it("en fejlet forsinket betaling giver ingen licens", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const res = await POST(
        signedRequest(
          withSession("checkout.session.async_payment_failed", {
            payment_status: "unpaid",
          }),
        ),
      );
      expect(res.status).toBe(200);
      expect(sendLicenseKeyEmail).not.toHaveBeenCalled();
    });

    it("et betalt køb uden mail alarmeres og gemmes som fejl", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const res = await POST(
        signedRequest(
          withSession("checkout.session.completed", {
            payment_status: "paid",
            customer_email: null,
            customer_details: null,
          }),
        ),
      );
      expect(res.status).toBe(200);
      expect(conflicts[0].values).toMatchObject({ status: "error" });
      expect(notifyAdmin).toHaveBeenCalledTimes(1);
    });
  });

  it("deaktiverer licensen og frigør devices på fuld refundering", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    existingLicense = { id: "lic_1", licenseKey: "TT-TEST-KEY-NOT-LOGGED" };
    const res = await POST(signedRequest(chargeRefunded(true)));
    expect(res.status).toBe(200);
    expect(updates).toEqual([{ isActive: false }]);
    expect(deletes).toHaveLength(1);
    // Refund logging identifies the license by id, never by key.
    expect(warn).toHaveBeenCalled();
    expect(JSON.stringify(warn.mock.calls)).not.toContain(
      "TT-TEST-KEY-NOT-LOGGED",
    );
  });

  describe("TimeWren Cloud (metadata.brand)", () => {
    const twCheckout = {
      ...checkoutCompleted,
      id: "evt_tw_checkout",
      data: {
        object: {
          ...checkoutCompleted.data.object,
          mode: "subscription",
          subscription: "sub_tw_1",
          payment_intent: null,
          metadata: {
            brand: "timewren",
            organizationId: "org_tw_1",
            userId: "user_tw_1",
            planTier: "solo",
          },
        },
      },
    };

    beforeEach(() => handleTimewren.mockClear());

    it("sendes til TimeWren-handleren, aldrig til desktop-licensen", async () => {
      const res = await POST(signedRequest(twCheckout));
      expect(res.status).toBe(200);
      expect(handleTimewren).toHaveBeenCalledTimes(1);
      expect((handleTimewren.mock.calls[0][0] as { id: string }).id).toBe(
        "evt_tw_checkout",
      );
      expect(inserts.find((i) => "licenseKey" in i.values)).toBeUndefined();
      expect(sendLicenseKeyEmail).not.toHaveBeenCalled();
      expect(conflicts[0].values).toMatchObject({
        eventId: "evt_tw_checkout",
        status: "success",
      });
    });

    it.each([
      "customer.subscription.created",
      "customer.subscription.updated",
      "customer.subscription.deleted",
    ])("%s med brand=timewren går til handleren", async (type) => {
      const res = await POST(
        signedRequest({
          id: `evt_${type}`,
          object: "event",
          type,
          data: {
            object: {
              id: "sub_tw_1",
              object: "subscription",
              customer: "cus_tw_1",
              metadata: { brand: "timewren" },
            },
          },
        }),
      );
      expect(res.status).toBe(200);
      expect(handleTimewren).toHaveBeenCalledTimes(1);
      expect(updates).toHaveLength(0);
    });

    it.each(["invoice.paid", "invoice.payment_failed"])(
      "%s med abonnementets brand går til handleren",
      async (type) => {
        const res = await POST(
          signedRequest({
            id: `evt_${type}`,
            object: "event",
            type,
            data: {
              object: {
                id: "in_1",
                object: "invoice",
                parent: {
                  subscription_details: {
                    subscription: "sub_tw_1",
                    metadata: { brand: "timewren" },
                  },
                },
              },
            },
          }),
        );
        expect(res.status).toBe(200);
        expect(handleTimewren).toHaveBeenCalledTimes(1);
      },
    );

    it("idempotens: et allerede behandlet event springes over", async () => {
      claimRows = [];
      vi.mocked(db.query.webhookEvents.findFirst).mockResolvedValueOnce({
        status: "success",
      } as never);
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const res = await POST(signedRequest(twCheckout));
      expect(res.status).toBe(200);
      expect(handleTimewren).not.toHaveBeenCalled();
    });

    it("idempotens: et forældet 'processing'-krav overtages og behandles", async () => {
      // claimWebhookEvent overtager error-rækker og forældede krav; det
      // tidligere tjek på status != error svarede 200 uden at nå kravet.
      vi.mocked(db.query.webhookEvents.findFirst).mockResolvedValue({
        status: "processing",
      } as never);
      const res = await POST(signedRequest(twCheckout));
      vi.mocked(db.query.webhookEvents.findFirst).mockResolvedValue(
        undefined as never,
      );
      expect(res.status).toBe(200);
      expect(claims).toHaveLength(1);
      expect(handleTimewren).toHaveBeenCalledTimes(1);
    });

    it("idempotens: eventet kræves før behandling, så en samtidig levering springes over", async () => {
      const res = await POST(signedRequest(twCheckout));
      expect(res.status).toBe(200);
      expect(claims[0]).toMatchObject({
        eventId: "evt_tw_checkout",
        status: "processing",
      });
      expect(handleTimewren).toHaveBeenCalledTimes(1);

      // Anden levering, mens den første stadig kører: kravet giver ingen række,
      // og udfaldet er ukendt, så Stripe skal prøve igen (ikke 200).
      claimRows = [];
      vi.mocked(db.query.webhookEvents.findFirst).mockResolvedValueOnce({
        status: "processing",
      } as never);
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const dup = await POST(signedRequest(twCheckout));
      expect(dup.status).toBe(409);
      expect(handleTimewren).toHaveBeenCalledTimes(1);
    });

    it("afvist (brand-mismatch): logges som fejl, svar 200 uden nyt forsøg", async () => {
      handleTimewren.mockResolvedValueOnce({
        outcome: "rejected",
        reason: "organization-brand-mismatch",
      });
      vi.spyOn(console, "error").mockImplementation(() => {});
      const res = await POST(signedRequest(twCheckout));
      expect(res.status).toBe(200);
      expect(conflicts[0].values).toMatchObject({
        eventId: "evt_tw_checkout",
        status: "error",
        errorMessage: "rejected: organization-brand-mismatch",
      });
      expect(captureRouteError).toHaveBeenCalledTimes(1);
      expect(notifyAdmin).toHaveBeenCalledWith("webhook_rejected", {
        reason: expect.stringContaining("organization-brand-mismatch"),
      });
    });

    it("ukendt brand afvises uden at nå nogen handler", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const res = await POST(
        signedRequest({
          ...twCheckout,
          id: "evt_other_brand",
          data: {
            object: {
              ...twCheckout.data.object,
              metadata: { brand: "otherbrand" },
            },
          },
        }),
      );
      expect(res.status).toBe(200);
      expect(handleTimewren).not.toHaveBeenCalled();
      expect(sendLicenseKeyEmail).not.toHaveBeenCalled();
      expect(conflicts[0].values).toMatchObject({ status: "error" });
    });

    it("fejl i handleren giver 500, så Stripe prøver igen", async () => {
      handleTimewren.mockRejectedValueOnce(
        new Error("Stripe error for owner@example.test"),
      );
      vi.spyOn(console, "error").mockImplementation(() => {});
      const res = await POST(signedRequest(twCheckout));
      expect(res.status).toBe(500);
      expect(conflicts[0].values).toMatchObject({
        status: "error",
        errorMessage: "TimeWren event processing failed",
      });
      expect(console.error).toHaveBeenCalledWith(
        "[Stripe Webhook] TimeWren event processing failed",
        "evt_tw_checkout",
      );
    });
  });

  it("lader licensen stå ved delvis refundering", async () => {
    existingLicense = { id: "lic_1", licenseKey: "TT-TEST" };
    const res = await POST(signedRequest(chargeRefunded(false)));
    expect(res.status).toBe(200);
    expect(updates).toHaveLength(0);
    expect(deletes).toHaveLength(0);
  });
});
