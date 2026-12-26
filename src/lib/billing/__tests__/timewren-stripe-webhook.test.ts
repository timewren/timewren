import type Stripe from "stripe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  handleTimewrenStripeEvent,
  type TimewrenWebhookDeps,
} from "../timewren-stripe-webhook";

/**
 * Webhook-mapping for TimeWren Cloud: alle events, brand-mismatch og
 * gamle abonnementer. Abonnementet "hentes" fra en falsk Stripe, og
 * databasen er en falsk med kendte svar, så intet rammer Stripe eller
 * Postgres. Idempotens (webhook_events) testes i route-testen.
 */

vi.mock("@/lib/db", () => ({ db: {} }));

const ENV_KEYS = [
  "STRIPE_SECRET_KEY",
  "MULTIBRAND_ENABLED",
  "TIMEWREN_APP_ENABLED",
] as const;
const saved: Record<string, string | undefined> = {};

type Row = {
  id: string;
  userId: string;
  organizationId: string | null;
  status: string;
  pastDueSince: Date | null;
  trialEndsAt: Date;
  cancelAtPeriodEnd: boolean | null;
  isTrial?: boolean;
  stripeSubscriptionId: string | null;
  storeProvider?: string;
  storeStatus?: string;
};

interface FakeState {
  org: { id: string; brand: string } | undefined;
  /** Svar på subscriptions.findFirst i kaldsrækkefølge: stripe-id, org, user. */
  lookups: Array<Row | undefined>;
  updates: Record<string, unknown>[];
  /** En butik tog rækken, efter den blev læst: UPDATE rammer intet. */
  storeTookRow?: boolean;
  inserts: Record<string, unknown>[];
  /** sent_emails-rækker; dedupe-forespørgslen evalueres mod dem. */
  sentEmails: Array<{
    id: string;
    userId: string;
    organizationId: string | null;
    emailType: string;
    sentAt: Date;
  }>;
  /** members-rækker; modtageren afgøres af det aktuelle medlemskab. */
  members: Array<{ organizationId: string; userId: string; role: string }>;
  users: Array<{ id: string; email: string; name: string }>;
}

/** email_delivery_logs i hukommelsen; SQL'en testes i integrationstesten. */
let noticeLog: Map<string, string>;

// Drizzles callback-form (`where: (t, ops) => …`) evalueres mod rækkerne, så
// testene fanger en forkert kolonne eller et forkert vindue i forespørgslen.
type Pred = (r: Record<string, unknown>) => boolean;
const ops = {
  and:
    (...ps: Pred[]): Pred =>
    (r) =>
      ps.every((p) => p(r)),
  eq:
    (c: string, v: unknown): Pred =>
    (r) =>
      r[c] === v,
  gte:
    (c: string, v: Date): Pred =>
    (r) =>
      (r[c] as Date).getTime() >= v.getTime(),
  inArray:
    (c: string, vs: unknown[]): Pred =>
    (r) =>
      vs.includes(r[c]),
};
const cols = new Proxy({}, { get: (_t, k) => k });
function table<T extends object>(rows: () => T[]) {
  const match = (where: (c: unknown, o: typeof ops) => Pred) =>
    rows().filter((r) => where(cols, ops)(r as Record<string, unknown>));
  return {
    findFirst: vi.fn(async ({ where }) => match(where)[0]),
    findMany: vi.fn(async ({ where }) => match(where)),
  };
}

function fakeDb(state: FakeState) {
  let call = 0;
  return {
    query: {
      organizations: { findFirst: vi.fn(async () => state.org) },
      subscriptions: {
        findFirst: vi.fn(async () => state.lookups[call++]),
      },
      sentEmails: table(() => state.sentEmails),
      members: table(() => state.members),
      users: table(() => state.users),
    },
    update: () => ({
      set: (values: Record<string, unknown>) => ({
        where: () => ({
          returning: async () => {
            if (state.storeTookRow) return [];
            state.updates.push(values);
            return [{ id: "row" }];
          },
        }),
      }),
    }),
    insert: () => ({
      values: (values: Record<string, unknown>) => ({
        returning: async () => {
          state.inserts.push(values);
          return [{ id: "row_new" }];
        },
      }),
    }),
  };
}

const MD = {
  brand: "timewren",
  organizationId: "org_tw_1",
  userId: "user_tw_1",
  planTier: "solo",
};

function stripeSub(over: Record<string, unknown> = {}): Stripe.Subscription {
  return {
    id: "sub_tw_1",
    object: "subscription",
    customer: "cus_tw_1",
    status: "active",
    metadata: MD,
    cancel_at_period_end: false,
    cancel_at: null,
    canceled_at: null,
    ended_at: null,
    trial_end: null,
    items: {
      data: [
        {
          id: "si_1",
          quantity: 1,
          current_period_start: 1_800_000_000,
          current_period_end: 1_802_592_000,
          price: {
            id: "price_tw_solo",
            lookup_key: "timewren_solo_monthly_eur",
            metadata: { brand: "timewren", plan_tier: "solo" },
          },
        },
      ],
    },
    ...over,
  } as unknown as Stripe.Subscription;
}

function event(type: string, object: unknown): Stripe.Event {
  return {
    id: `evt_${type}`,
    object: "event",
    type,
    data: { object },
  } as unknown as Stripe.Event;
}

const existingRow: Row = {
  id: "row_1",
  userId: "user_tw_1",
  organizationId: "org_tw_1",
  status: "free",
  pastDueSince: null,
  trialEndsAt: new Date("2027-01-01T00:00:00Z"),
  cancelAtPeriodEnd: false,
  stripeSubscriptionId: null,
};

let state: FakeState;
let current: Stripe.Subscription;
let deps: TimewrenWebhookDeps & {
  sendPaymentFailed: ReturnType<typeof vi.fn>;
  sendCancellation: ReturnType<typeof vi.fn>;
  queueTrialExpired: ReturnType<typeof vi.fn>;
  sendTrialEnding: ReturnType<typeof vi.fn>;
  claimTrialEnding: ReturnType<typeof vi.fn>;
  finishTrialEnding: ReturnType<typeof vi.fn>;
  previewNextInvoiceAmount: ReturnType<typeof vi.fn>;
  retrieveSubscription: ReturnType<typeof vi.fn>;
  retrieveInvoice: ReturnType<typeof vi.fn>;
  cancelSubscription: ReturnType<typeof vi.fn>;
};

beforeEach(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  process.env.STRIPE_SECRET_KEY = "sk_test_unit";
  process.env.MULTIBRAND_ENABLED = "1";
  process.env.TIMEWREN_APP_ENABLED = "1";
  state = {
    org: { id: "org_tw_1", brand: "timewren" },
    lookups: [undefined, { ...existingRow }],
    updates: [],
    inserts: [],
    sentEmails: [],
    members: [
      { organizationId: "org_tw_1", userId: "user_tw_1", role: "owner" },
    ],
    users: [
      { id: "user_tw_1", email: "owner@example.com", name: "Owner" },
      { id: "user_tw_2", email: "admin@example.com", name: "Admin" },
    ],
  };
  current = stripeSub();
  noticeLog = new Map();
  deps = {
    db: fakeDb(state) as unknown as TimewrenWebhookDeps["db"],
    readSyncStartedAt: async () => "2027-01-10 12:00:00",
    withSubscriptionLock: (_id, _orgId, fn) => fn(deps.db),
    retrieveSubscription: vi.fn(async () => current),
    cancelSubscription: vi.fn(async () => undefined),
    retrieveInvoice: vi.fn(
      async (id: string) =>
        ({ id, status: "open", amount_due: 1375 }) as Stripe.Invoice,
    ),
    sendPaymentFailed: vi.fn(async () => undefined),
    sendCancellation: vi.fn(async () => undefined),
    queueTrialExpired: vi.fn(async () => undefined),
    claimStoreOverlap: vi.fn(async () => true),
    notifyStoreOverlap: vi.fn(async () => undefined),
    sendTrialEnding: vi.fn(async () => ({ data: { id: "re_1" } })),
    claimTrialEnding: vi.fn(async ({ trialKey }) => {
      const status = noticeLog.get(trialKey);
      if (status === "sent") return { outcome: "already_sent" as const };
      if (status === "sending") return { outcome: "in_progress" as const };
      noticeLog.set(trialKey, "sending");
      return {
        outcome: "claimed" as const,
        id: trialKey,
        claimedAt: new Date(0),
      };
    }),
    finishTrialEnding: vi.fn(async (claim, result) => {
      noticeLog.set(claim.id, result.status);
    }),
    previewNextInvoiceAmount: vi.fn(async () => 1375),
    appUrl: "https://timewren.com",
    formatAmount: (c: number) => `€${(c / 100).toFixed(2)}`,
    now: () => new Date("2027-01-10T12:00:00Z"),
  };
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe("TimeWren Stripe-webhook", () => {
  it("checkout.session.completed: Gratis-rækken bliver Selvstændig (frisk fra Stripe)", async () => {
    const res = await handleTimewrenStripeEvent(
      event("checkout.session.completed", {
        object: "checkout.session",
        mode: "subscription",
        subscription: "sub_tw_1",
        metadata: MD,
      }),
      deps,
    );
    expect(res).toEqual({ outcome: "applied", subscriptionRowId: "row_1" });
    expect(deps.retrieveSubscription).toHaveBeenCalledWith("sub_tw_1");
    expect(state.updates).toHaveLength(1);
    expect(state.updates[0]).toMatchObject({
      status: "active",
      planTier: "solo",
      seatCount: 1,
      maxSeats: 1,
      stripeCustomerId: "cus_tw_1",
      stripeSubscriptionId: "sub_tw_1",
      stripePriceId: "price_tw_solo",
      organizationId: "org_tw_1",
      cancelAtPeriodEnd: false,
      pastDueSince: null,
    });
  });

  it("checkout i betalingstilstand (desktop-lignende) ignoreres", async () => {
    const res = await handleTimewrenStripeEvent(
      event("checkout.session.completed", {
        object: "checkout.session",
        mode: "payment",
        subscription: null,
        metadata: MD,
      }),
      deps,
    );
    expect(res.outcome).toBe("ignored");
    expect(state.updates).toHaveLength(0);
  });

  it.each(["customer.subscription.created", "customer.subscription.updated"])(
    "%s: Team med 3 sæder og prøve",
    async (type) => {
      current = stripeSub({
        status: "trialing",
        trial_end: 1_801_000_000,
        metadata: { ...MD, planTier: "team" },
        items: {
          data: [
            {
              id: "si_1",
              quantity: 3,
              current_period_start: 1,
              current_period_end: 2,
              price: {
                id: "price_tw_team",
                lookup_key: "timewren_team_monthly_eur",
                metadata: { brand: "timewren", plan_tier: "team" },
              },
            },
          ],
        },
      });
      const res = await handleTimewrenStripeEvent(event(type, current), deps);
      expect(res.outcome).toBe("applied");
      expect(state.updates[0]).toMatchObject({
        status: "trialing",
        planTier: "team",
        seatCount: 3,
        maxSeats: 3,
        isTrial: true,
        trialEndsAt: new Date(1_801_000_000 * 1000),
      });
    },
  );

  it("customer.subscription.deleted: lander på Gratis", async () => {
    state.lookups = [
      { ...existingRow, status: "active", stripeSubscriptionId: "sub_tw_1" },
    ];
    current = stripeSub({ status: "canceled", canceled_at: 1_801_000_000 });
    const res = await handleTimewrenStripeEvent(
      event("customer.subscription.deleted", current),
      deps,
    );
    expect(res.outcome).toBe("applied");
    expect(state.updates[0]).toMatchObject({
      status: "free",
      planTier: "free",
      seatCount: 1,
    });
  });

  // #1290: en opsagt prøve falder til Gratis her, ikke i trial-expire.
  it("en opsagt prøve, der lander på Gratis, sætter prøve-slut-mailen i kø", async () => {
    state.lookups = [
      {
        ...existingRow,
        status: "trialing",
        isTrial: true,
        stripeSubscriptionId: "sub_tw_1",
      },
    ];
    current = stripeSub({ status: "canceled", canceled_at: 1_801_000_000 });
    await handleTimewrenStripeEvent(
      event("customer.subscription.deleted", current),
      deps,
    );
    expect(state.updates[0]).toMatchObject({ status: "free" });
    expect(deps.queueTrialExpired).toHaveBeenCalledTimes(1);
    expect(deps.queueTrialExpired).toHaveBeenCalledWith(deps.db, {
      id: "row_1",
      userId: "user_tw_1",
    });
  });

  it.each([
    ["et betalt abonnement", { status: "active", isTrial: false }],
    ["manuel adgang", { status: "trialing", isTrial: false }],
  ])("ingen prøve-slut-mail, når %s slutter", async (_label, prev) => {
    state.lookups = [
      { ...existingRow, ...prev, stripeSubscriptionId: "sub_tw_1" },
    ];
    current = stripeSub({ status: "canceled", canceled_at: 1_801_000_000 });
    await handleTimewrenStripeEvent(
      event("customer.subscription.deleted", current),
      deps,
    );
    expect(state.updates[0]).toMatchObject({ status: "free" });
    expect(deps.queueTrialExpired).not.toHaveBeenCalled();
  });

  it("et gammelt abonnement, der slutter, rører ikke det nye", async () => {
    state.lookups = [
      undefined,
      { ...existingRow, status: "active", stripeSubscriptionId: "sub_new" },
    ];
    current = stripeSub({ status: "canceled" });
    const res = await handleTimewrenStripeEvent(
      event("customer.subscription.deleted", current),
      deps,
    );
    expect(res).toEqual({
      outcome: "ignored",
      reason: "superseded-subscription",
    });
    expect(state.updates).toHaveLength(0);
  });

  it("opsigelse ved periodens slutning sender TimeWren-mailen én gang", async () => {
    state.lookups = [
      { ...existingRow, status: "active", stripeSubscriptionId: "sub_tw_1" },
    ];
    current = stripeSub({ cancel_at_period_end: true });
    const cancellation = event("customer.subscription.updated", current);
    cancellation.data.previous_attributes = { cancel_at_period_end: false };
    await handleTimewrenStripeEvent(cancellation, deps);
    expect(state.updates[0]).toMatchObject({ cancelAtPeriodEnd: true });
    expect(deps.sendCancellation).toHaveBeenCalledWith({
      to: "owner@example.com",
      userName: "Owner",
      endDate: new Date(1_802_592_000 * 1000),
      userId: "user_tw_1",
      idempotencyKey: "timewren-cancellation/evt_customer.subscription.updated",
    });

    // Allerede opsagt: ingen ny mail.
    deps.sendCancellation.mockClear();
    state.lookups = [
      {
        ...existingRow,
        status: "active",
        stripeSubscriptionId: "sub_tw_1",
        cancelAtPeriodEnd: true,
      },
    ];
    deps.db = fakeDb(state) as unknown as TimewrenWebhookDeps["db"];
    await handleTimewrenStripeEvent(
      event("customer.subscription.updated", current),
      deps,
    );
    expect(deps.sendCancellation).not.toHaveBeenCalled();
  });

  it("retries cancellation delivery after the subscription update committed", async () => {
    current = stripeSub({ cancel_at_period_end: true });
    const cancellation = event("customer.subscription.updated", current);
    cancellation.data.previous_attributes = { cancel_at_period_end: false };
    deps.sendCancellation.mockRejectedValueOnce(new Error("mail unavailable"));

    await expect(handleTimewrenStripeEvent(cancellation, deps)).rejects.toThrow(
      "mail unavailable",
    );
    expect(state.updates[0]).toMatchObject({ cancelAtPeriodEnd: true });
    state.lookups.push({ ...existingRow, cancelAtPeriodEnd: true });

    await handleTimewrenStripeEvent(cancellation, deps);
    expect(deps.sendCancellation).toHaveBeenCalledTimes(2);
    expect(deps.sendCancellation.mock.calls[0]?.[0].idempotencyKey).toBe(
      deps.sendCancellation.mock.calls[1]?.[0].idempotencyKey,
    );
  });

  it("ignores a delayed cancellation event after reactivation", async () => {
    const cancellation = event(
      "customer.subscription.updated",
      stripeSub({ cancel_at: 1_802_592_000 }),
    );
    cancellation.data.previous_attributes = { cancel_at: null };
    await handleTimewrenStripeEvent(cancellation, deps);
    expect(state.updates[0]).toMatchObject({ cancelAtPeriodEnd: false });
    expect(deps.sendCancellation).not.toHaveBeenCalled();
  });

  it("invoice.paid: frisk status fra Stripe (past_due → active)", async () => {
    state.lookups = [
      {
        ...existingRow,
        status: "past_due",
        pastDueSince: new Date("2027-01-02T00:00:00Z"),
        stripeSubscriptionId: "sub_tw_1",
      },
    ];
    const res = await handleTimewrenStripeEvent(
      event("invoice.paid", {
        object: "invoice",
        amount_due: 1100,
        parent: {
          subscription_details: { subscription: "sub_tw_1", metadata: MD },
        },
      }),
      deps,
    );
    expect(res.outcome).toBe("applied");
    expect(state.updates[0]).toMatchObject({
      status: "active",
      pastDueSince: null,
    });
    expect(deps.sendPaymentFailed).not.toHaveBeenCalled();
  });

  it("invoice.payment_failed: past_due og mail med EUR-beløb på brandets host", async () => {
    state.lookups = [
      { ...existingRow, status: "active", stripeSubscriptionId: "sub_tw_1" },
    ];
    current = stripeSub({ status: "past_due" });
    const res = await handleTimewrenStripeEvent(
      event("invoice.payment_failed", {
        id: "in_a",
        object: "invoice",
        amount_due: 1375,
        parent: {
          subscription_details: { subscription: "sub_tw_1", metadata: MD },
        },
      }),
      deps,
    );
    expect(res.outcome).toBe("applied");
    expect(state.updates[0]).toMatchObject({
      status: "past_due",
      pastDueSince: new Date("2027-01-10T12:00:00Z"),
    });
    expect(deps.sendPaymentFailed).toHaveBeenCalledWith({
      to: "owner@example.com",
      userName: "Owner",
      amountDue: "€13.75",
      billingPortalUrl:
        "https://timewren.com/dashboard/settings/subscription?org=org_tw_1",
      userId: "user_tw_1",
    });
  });

  it("invoice.payment_failed ved Stripes genforsøg: status opdateres, ingen ny mail", async () => {
    state.lookups = [
      { ...existingRow, status: "past_due", stripeSubscriptionId: "sub_tw_1" },
    ];
    current = stripeSub({ status: "past_due" });
    const res = await handleTimewrenStripeEvent(
      event("invoice.payment_failed", {
        id: "in_a",
        object: "invoice",
        amount_due: 1100,
        attempt_count: 2,
        parent: {
          subscription_details: { subscription: "sub_tw_1", metadata: MD },
        },
      }),
      deps,
    );
    expect(res.outcome).toBe("applied");
    expect(state.updates[0]).toMatchObject({ status: "past_due" });
    expect(deps.sendPaymentFailed).not.toHaveBeenCalled();
  });

  it("invoice.payment_failed efter at fakturaen alligevel blev betalt: ingen mail", async () => {
    state.lookups = [
      { ...existingRow, status: "active", stripeSubscriptionId: "sub_tw_1" },
    ];
    current = stripeSub({ status: "active" });
    deps.retrieveInvoice.mockResolvedValueOnce({ id: "in_a", status: "paid" });
    const res = await handleTimewrenStripeEvent(
      event("invoice.payment_failed", {
        id: "in_a",
        object: "invoice",
        amount_due: 1100,
        attempt_count: 1,
        parent: {
          subscription_details: { subscription: "sub_tw_1", metadata: MD },
        },
      }),
      deps,
    );
    expect(res.outcome).toBe("applied");
    expect(state.updates[0]).toMatchObject({ status: "active" });
    expect(deps.sendPaymentFailed).not.toHaveBeenCalled();
  });

  it("forsinket fejl for betalt faktura A, mens nyere faktura B gør abonnementet past_due: ingen mail", async () => {
    state.lookups = [
      { ...existingRow, status: "past_due", stripeSubscriptionId: "sub_tw_1" },
    ];
    current = stripeSub({ status: "past_due" });
    deps.retrieveInvoice.mockResolvedValueOnce({
      id: "in_a",
      status: "paid",
      amount_due: 1100,
    });
    await handleTimewrenStripeEvent(
      event("invoice.payment_failed", {
        id: "in_a",
        object: "invoice",
        amount_due: 1100,
        attempt_count: 1,
        parent: {
          subscription_details: { subscription: "sub_tw_1", metadata: MD },
        },
      }),
      deps,
    );
    expect(deps.retrieveInvoice).toHaveBeenCalledWith("in_a");
    expect(deps.sendPaymentFailed).not.toHaveBeenCalled();
  });

  it("åben faktura, mens abonnementet stadig er active: mail med fakturaens aktuelle beløb", async () => {
    state.lookups = [
      { ...existingRow, status: "active", stripeSubscriptionId: "sub_tw_1" },
    ];
    current = stripeSub({ status: "active" });
    deps.retrieveInvoice.mockResolvedValueOnce({
      id: "in_b",
      status: "open",
      amount_due: 2200,
    });
    await handleTimewrenStripeEvent(
      event("invoice.payment_failed", {
        id: "in_b",
        object: "invoice",
        amount_due: 1100,
        attempt_count: 1,
        parent: {
          subscription_details: { subscription: "sub_tw_1", metadata: MD },
        },
      }),
      deps,
    );
    expect(deps.sendPaymentFailed).toHaveBeenCalledWith(
      expect.objectContaining({ amountDue: "€22.00" }),
    );
  });

  it("Stripe og opsigelsesmail kører uden for abonnementets transaktion", async () => {
    const order: string[] = [];
    deps.retrieveSubscription.mockImplementation(async () => {
      order.push("retrieve");
      return current;
    });
    current = stripeSub({ cancel_at_period_end: true });
    current.items.data[0].quantity = 3;
    state.lookups = [{ ...existingRow, status: "active" }];
    deps.sendCancellation.mockImplementation(async () => {
      order.push("mail");
    });
    const lockedDb = deps.db;
    deps.withSubscriptionLock = vi.fn(async (id, orgId, fn) => {
      expect(orgId).toBe("org_tw_1");
      order.push(`lock:${id}`);
      const out = await fn(lockedDb);
      order.push("unlock");
      return out;
    }) as TimewrenWebhookDeps["withSubscriptionLock"];
    const cancellation = event("customer.subscription.updated", current);
    cancellation.data.previous_attributes = { cancel_at_period_end: false };
    const res = await handleTimewrenStripeEvent(cancellation, deps);
    expect(res).toEqual({ outcome: "applied", subscriptionRowId: "row_1" });
    expect(order).toEqual(["retrieve", "lock:sub_tw_1", "unlock", "mail"]);
    expect(state.updates).toHaveLength(1);
  });

  it("faktura uden abonnement ignoreres", async () => {
    const res = await handleTimewrenStripeEvent(
      event("invoice.paid", { object: "invoice", parent: null }),
      deps,
    );
    expect(res.outcome).toBe("ignored");
  });

  it("afviser, når organisationen ikke er en TimeWren-organisation", async () => {
    state.org = { id: "org_tw_1", brand: "timetrack" };
    const res = await handleTimewrenStripeEvent(
      event("customer.subscription.updated", current),
      deps,
    );
    expect(res).toEqual({
      outcome: "rejected",
      reason: "organization-brand-mismatch",
    });
    expect(state.updates).toHaveLength(0);
    expect(state.inserts).toHaveLength(0);
    expect(deps.cancelSubscription).not.toHaveBeenCalled();
  });

  it("slettet organisation: et løbende abonnement opsiges i Stripe, intet skrives", async () => {
    state.org = undefined;
    const res = await handleTimewrenStripeEvent(
      event("checkout.session.completed", {
        id: "cs_1",
        mode: "subscription",
        subscription: "sub_tw_1",
        metadata: { brand: "timewren", organizationId: "org_tw_1" },
      } as unknown as Stripe.Checkout.Session),
      deps,
    );
    expect(res).toEqual({
      outcome: "rejected",
      reason: "organization-deleted",
    });
    expect(deps.cancelSubscription).toHaveBeenCalledWith("sub_tw_1");
    expect(state.updates).toHaveLength(0);
    expect(state.inserts).toHaveLength(0);
  });

  it("slettet organisation: et allerede opsagt abonnement røres ikke", async () => {
    state.org = undefined;
    current = { ...current, status: "canceled" } as Stripe.Subscription;
    const res = await handleTimewrenStripeEvent(
      event("customer.subscription.deleted", current),
      deps,
    );
    expect(res).toEqual({
      outcome: "rejected",
      reason: "organization-deleted",
    });
    expect(deps.cancelSubscription).not.toHaveBeenCalled();
  });

  it("slettet organisation: fejler opsigelsen, kastes fejlen, så Stripe genleverer", async () => {
    state.org = undefined;
    deps.cancelSubscription.mockRejectedValueOnce(new Error("503"));
    await expect(
      handleTimewrenStripeEvent(
        event("customer.subscription.updated", current),
        deps,
      ),
    ).rejects.toThrow("503");
  });

  it("afviser, når abonnementets metadata.brand ikke er timewren", async () => {
    current = stripeSub({ metadata: { ...MD, brand: "timetrack" } });
    const res = await handleTimewrenStripeEvent(
      event("customer.subscription.updated", current),
      deps,
    );
    expect(res).toEqual({
      outcome: "rejected",
      reason: "subscription-brand-mismatch",
    });
    expect(state.updates).toHaveLength(0);
  });

  it("en butik, der tager rækken efter læsningen, overskrives ikke (#1497)", async () => {
    state.storeTookRow = true;
    const result = await handleTimewrenStripeEvent(
      event("customer.subscription.updated", stripeSub()),
      deps,
    );
    expect(result).toEqual({ outcome: "ignored", reason: "store-managed" });
    expect(state.updates).toHaveLength(0);
    expect(state.inserts).toHaveLength(0);
    expect(deps.notifyStoreOverlap).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["active", {}, 1],
    ["past_due", {}, 1],
    ["active", { cancel_at_period_end: true }, 0],
    ["canceled", {}, 0],
    ["incomplete", {}, 0],
  ] as const)(
    "butiksrække og Stripe %s %j: %i besked til admin, intet opsiges",
    async (status, over, times) => {
      state.lookups = [
        { ...existingRow, storeProvider: "app_store", storeStatus: "active" },
      ];
      current = stripeSub({ status, ...over });
      const result = await handleTimewrenStripeEvent(
        event("customer.subscription.updated", current),
        deps,
      );
      expect(result).toEqual({ outcome: "ignored", reason: "store-managed" });
      expect(deps.notifyStoreOverlap).toHaveBeenCalledTimes(times);
      expect(deps.cancelSubscription).not.toHaveBeenCalled();
    },
  );

  it("er kontoen allerede meldt, sendes ingen ny besked", async () => {
    state.storeTookRow = true;
    deps.claimStoreOverlap = vi.fn(async () => false);
    await handleTimewrenStripeEvent(
      event("customer.subscription.updated", stripeSub()),
      deps,
    );
    expect(deps.claimStoreOverlap).toHaveBeenCalledTimes(1);
    expect(deps.notifyStoreOverlap).not.toHaveBeenCalled();
  });

  it("en række, som ingen butik ejer, giver ingen besked", async () => {
    await handleTimewrenStripeEvent(
      event("customer.subscription.updated", stripeSub()),
      deps,
    );
    expect(deps.notifyStoreOverlap).not.toHaveBeenCalled();
  });

  it("afviser, når rækken hører til en anden organisation", async () => {
    state.lookups = [
      {
        ...existingRow,
        organizationId: "org_other",
        stripeSubscriptionId: "sub_tw_1",
      },
    ];
    const res = await handleTimewrenStripeEvent(
      event("customer.subscription.updated", current),
      deps,
    );
    expect(res).toEqual({
      outcome: "rejected",
      reason: "row-organization-mismatch",
    });
    expect(deps.cancelSubscription).not.toHaveBeenCalled();
    expect(state.updates).toHaveLength(0);
  });

  it.each([
    ["trialing", 1],
    ["active", 0],
    ["canceled", 0],
  ])(
    "køberens række er taget af en anden organisation: %s opsiges %i gange",
    async (status, times) => {
      current = stripeSub({ status });
      state.lookups = [
        undefined,
        undefined,
        { ...existingRow, organizationId: "org_other" },
      ];
      const res = await handleTimewrenStripeEvent(
        event("customer.subscription.created", current),
        deps,
      );
      expect(res).toEqual({
        outcome: "rejected",
        reason: "plan-in-other-organization",
      });
      expect(deps.cancelSubscription).toHaveBeenCalledTimes(times);
      expect(state.updates).toHaveLength(0);
    },
  );

  it("ingen række: opretter én til køberen", async () => {
    state.lookups = [undefined, undefined, undefined];
    const res = await handleTimewrenStripeEvent(
      event("customer.subscription.created", current),
      deps,
    );
    expect(res).toEqual({ outcome: "applied", subscriptionRowId: "row_new" });
    expect(state.inserts[0]).toMatchObject({
      userId: "user_tw_1",
      organizationId: "org_tw_1",
      billingCycle: "monthly",
      status: "active",
      planTier: "solo",
    });
  });

  it("caps local seats without sending a stale quantity update to Stripe", async () => {
    current = stripeSub({
      items: {
        data: [
          {
            id: "si_9",
            quantity: 3,
            current_period_start: 1,
            current_period_end: 2,
            price: {
              id: "price_tw_solo",
              lookup_key: "timewren_solo_monthly_eur",
              metadata: { brand: "timewren", plan_tier: "solo" },
            },
          },
        ],
      },
    });
    await handleTimewrenStripeEvent(
      event("customer.subscription.updated", current),
      deps,
    );
    expect(deps.retrieveSubscription).toHaveBeenCalledTimes(1);
    expect(state.updates[0]).toMatchObject({ seatCount: 1, maxSeats: 1 });
  });

  it("slået fra (selvhost): intet sker", async () => {
    process.env.STRIPE_SECRET_KEY = "";
    const res = await handleTimewrenStripeEvent(
      event("customer.subscription.updated", current),
      deps,
    );
    expect(res.outcome).toBe("ignored");
    expect(deps.retrieveSubscription).not.toHaveBeenCalled();
  });
});

describe("TimeWren Stripe-webhook: customer.subscription.trial_will_end", () => {
  // now() = 2027-01-10T12:00:00Z; prøven slutter tre døgn senere.
  const TRIAL_END = Math.floor(Date.parse("2027-01-13T12:00:00Z") / 1000);
  const TRIAL_START = TRIAL_END - 14 * 86_400;
  const trialingRow = (): Row => ({
    ...existingRow,
    status: "trialing",
    stripeSubscriptionId: "sub_tw_1",
  });

  beforeEach(() => {
    state.lookups = [trialingRow()];
    current = stripeSub({
      status: "trialing",
      trial_end: TRIAL_END,
      trial_start: TRIAL_START,
    });
  });

  const fire = () =>
    handleTimewrenStripeEvent(
      event("customer.subscription.trial_will_end", current),
      deps,
    );

  it("synkroniserer og sender prøvemailen med beløb, dato og abonnementslink", async () => {
    const res = await fire();
    expect(res).toEqual({ outcome: "applied", subscriptionRowId: "row_1" });
    expect(state.updates[0]).toMatchObject({ status: "trialing" });
    expect(deps.previewNextInvoiceAmount).toHaveBeenCalledWith("sub_tw_1");
    expect(deps.sendTrialEnding).toHaveBeenCalledTimes(1);
    expect(deps.sendTrialEnding).toHaveBeenCalledWith({
      to: "owner@example.com",
      userName: "Owner",
      userId: "user_tw_1",
      organizationId: "org_tw_1",
      amountCents: 1375,
      trialEnd: new Date(TRIAL_END * 1000),
      manageUrl:
        "https://timewren.com/dashboard/settings/subscription?org=org_tw_1",
      idempotencyKey: `timewren-trial-will-end/sub_tw_1/${TRIAL_START}`,
    });
  });

  const movedEnd = () =>
    stripeSub({
      status: "trialing",
      trial_end: TRIAL_END + 86_400,
      trial_start: TRIAL_START,
    });

  it("slutdatoen flyttes, efter at varslet er sendt: email_delivery_logs stopper en ny mail", async () => {
    // sent_emails er tom: kun leveringsloggen kender den første afsendelse.
    await fire();
    expect(deps.finishTrialEnding).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: "claimed" }),
      { status: "sent", messageId: "re_1" },
    );
    state.lookups.push(trialingRow());
    current = movedEnd();
    await expect(fire()).resolves.toMatchObject({ outcome: "applied" });
    expect(deps.sendTrialEnding).toHaveBeenCalledTimes(1);
  });

  it("to overlappende events: det andet sender ikke, men kastes, så Stripe genleverer", async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    deps.sendTrialEnding.mockImplementationOnce(async () => {
      entered.resolve();
      await release.promise;
      return { data: { id: "re_1" } };
    });
    const first = fire();
    await entered.promise;
    state.lookups.push(trialingRow());
    current = movedEnd();
    await expect(fire()).rejects.toThrow("already being sent");
    release.resolve();
    await first;
    expect(deps.sendTrialEnding).toHaveBeenCalledTimes(1);
  });

  it("en ny prøve på samme abonnement får sit eget varsel", async () => {
    await fire();
    state.lookups.push(trialingRow());
    current = stripeSub({
      status: "trialing",
      trial_end: TRIAL_END,
      trial_start: TRIAL_START + 86_400,
    });
    await fire();
    expect(deps.sendTrialEnding).toHaveBeenCalledTimes(2);
  });

  it("modtageren må ikke få mail: loggen siger skipped, ikke sent", async () => {
    deps.sendTrialEnding.mockResolvedValueOnce({ data: null, skipped: true });
    await fire();
    expect([...noticeLog.values()]).toEqual(["skipped"]);
    // Testkonto: afsenderen svarer uden resultat.
    noticeLog.clear();
    state.lookups.push(trialingRow());
    deps.sendTrialEnding.mockResolvedValueOnce(undefined);
    await fire();
    expect([...noticeLog.values()]).toEqual(["skipped"]);
  });

  it("afsendt uden Resend-id (SMTP) er stadig sendt", async () => {
    deps.sendTrialEnding.mockResolvedValueOnce({ data: null, error: null });
    await fire();
    expect([...noticeLog.values()]).toEqual(["sent"]);
  });

  it("loggen kan ikke skrives efter afsendelsen: eventet fejler ikke", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    deps.finishTrialEnding.mockRejectedValueOnce(new Error("db down"));
    await expect(fire()).resolves.toMatchObject({ outcome: "applied" });
    expect(error).toHaveBeenCalledTimes(1);
    error.mockRestore();
  });

  it("afgør på det friske abonnement: eventets gamle trialing-kopi sender ikke", async () => {
    const stale = stripeSub({ status: "trialing", trial_end: TRIAL_END });
    current = stripeSub({ status: "active", trial_end: TRIAL_END });
    await handleTimewrenStripeEvent(
      event("customer.subscription.trial_will_end", stale),
      deps,
    );
    expect(state.updates[0]).toMatchObject({ status: "active" });
    expect(deps.sendTrialEnding).not.toHaveBeenCalled();
  });

  it("opsagt til periodens slutning: ingen opkrævning, ingen mail", async () => {
    current = stripeSub({
      status: "trialing",
      trial_end: TRIAL_END,
      cancel_at_period_end: true,
    });
    await fire();
    expect(deps.sendTrialEnding).not.toHaveBeenCalled();
  });

  it("opsigelse på eller før prøvens slutning: ingen mail; senere opsigelse: mail", async () => {
    current = stripeSub({
      status: "trialing",
      trial_end: TRIAL_END,
      cancel_at: TRIAL_END,
    });
    await fire();
    expect(deps.sendTrialEnding).not.toHaveBeenCalled();

    state.lookups = [trialingRow()];
    deps.db = fakeDb(state) as unknown as TimewrenWebhookDeps["db"];
    current = stripeSub({
      status: "trialing",
      trial_end: TRIAL_END,
      cancel_at: TRIAL_END + 30 * 86_400,
    });
    await fire();
    expect(deps.sendTrialEnding).toHaveBeenCalledTimes(1);
  });

  it("prøven er allerede slut: ingen mail", async () => {
    current = stripeSub({
      status: "trialing",
      trial_end: Math.floor(Date.parse("2027-01-10T11:00:00Z") / 1000),
    });
    await fire();
    expect(deps.sendTrialEnding).not.toHaveBeenCalled();
  });

  it("intet at opkræve (fx 100 % rabat): ingen mail", async () => {
    deps.previewNextInvoiceAmount.mockResolvedValueOnce(0);
    await fire();
    expect(deps.sendTrialEnding).not.toHaveBeenCalled();
  });

  const sentMail = (over: Partial<FakeState["sentEmails"][number]> = {}) => ({
    id: "sent_1",
    userId: "user_tw_1",
    organizationId: "org_tw_1",
    emailType: "trial_ending",
    sentAt: new Date("2027-01-02T00:00:00Z"),
    ...over,
  });

  it("allerede sendt for denne prøve: ingen ny mail", async () => {
    state.sentEmails = [sentMail()];
    await fire();
    expect(deps.sendTrialEnding).not.toHaveBeenCalled();
  });

  it("samme ejer, prøve i en anden organisation to dage før: varslet sendes stadig", async () => {
    state.sentEmails = [
      sentMail({ organizationId: "org_tw_2", sentAt: new Date("2027-01-08") }),
    ];
    await fire();
    expect(deps.sendTrialEnding).toHaveBeenCalledTimes(1);
  });

  it("et varsel fra før prøven startede blokerer ikke", async () => {
    // Prøven startede 2026-12-30; mailen er fra en tidligere prøve.
    state.sentEmails = [sentMail({ sentAt: new Date("2026-12-29T00:00:00Z") })];
    await fire();
    expect(deps.sendTrialEnding).toHaveBeenCalledTimes(1);
  });

  it("andre mailtyper i organisationen blokerer ikke", async () => {
    state.sentEmails = [sentMail({ emailType: "trial_reminder_1d" })];
    await fire();
    expect(deps.sendTrialEnding).toHaveBeenCalledTimes(1);
  });

  it("checkout-aktøren er stadig admin: varslet går til vedkommende", async () => {
    current = stripeSub({
      status: "trialing",
      trial_end: TRIAL_END,
      trial_start: TRIAL_START,
      metadata: { ...MD, userId: "user_tw_2" },
    });
    state.members.push({
      organizationId: "org_tw_1",
      userId: "user_tw_2",
      role: "admin",
    });
    await fire();
    expect(deps.sendTrialEnding.mock.calls[0]?.[0]).toMatchObject({
      to: "admin@example.com",
      userId: "user_tw_2",
    });
  });

  it("checkout-aktøren er fjernet fra organisationen: varslet går til ejeren", async () => {
    current = stripeSub({
      status: "trialing",
      trial_end: TRIAL_END,
      trial_start: TRIAL_START,
      metadata: { ...MD, userId: "user_tw_2" },
    });
    // user_tw_2 er kun medlem af en anden organisation, og ikke admin her.
    state.members.push(
      { organizationId: "org_tw_2", userId: "user_tw_2", role: "admin" },
      { organizationId: "org_tw_1", userId: "user_tw_2", role: "member" },
    );
    await fire();
    expect(deps.sendTrialEnding.mock.calls[0]?.[0]).toMatchObject({
      to: "owner@example.com",
      userId: "user_tw_1",
    });
  });

  it("ingen ejer eller admin i organisationen: ingen mail", async () => {
    state.members = [];
    await fire();
    expect(deps.sendTrialEnding).not.toHaveBeenCalled();
  });

  it("en afsendelsesfejl kastes, så Stripe genleverer med samme nøgle", async () => {
    deps.sendTrialEnding.mockRejectedValueOnce(new Error("mail unavailable"));
    await expect(fire()).rejects.toThrow("mail unavailable");
    expect([...noticeLog.values()]).toEqual(["failed"]);
    state.lookups.push(trialingRow());
    await fire();
    expect(deps.sendTrialEnding).toHaveBeenCalledTimes(2);
    expect(deps.sendTrialEnding.mock.calls[0]?.[0].idempotencyKey).toBe(
      deps.sendTrialEnding.mock.calls[1]?.[0].idempotencyKey,
    );
  });

  it("afvist abonnement (forkert brand): ingen mail", async () => {
    current = stripeSub({
      status: "trialing",
      trial_end: TRIAL_END,
      metadata: { ...MD, brand: "timetrack" },
    });
    const res = await fire();
    expect(res.outcome).toBe("rejected");
    expect(deps.sendTrialEnding).not.toHaveBeenCalled();
  });
});
