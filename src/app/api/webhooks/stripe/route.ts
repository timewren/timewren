import { and, eq, isNull } from "drizzle-orm";
import { NextResponse } from "next/server";
import type Stripe from "stripe";
import { toIntlLocale } from "@/i18n/format-locale";
import { cancelTimewrenSubscription } from "@/lib/billing/timewren-cancel";
import {
  DESKTOP_BRAND_METADATA_KEY,
  eventBrand,
  formatEur,
  TIMEWREN_STRIPE_BRAND,
} from "@/lib/billing/timewren-stripe";
import {
  handleTimewrenStripeEvent,
  type TimewrenWebhookDeps,
  timewrenWebhookDatabase,
} from "@/lib/billing/timewren-stripe-webhook";
import { claimWebhookEvent } from "@/lib/billing/webhook-claim";
import { db } from "@/lib/db";
import {
  desktopLicenseDevices,
  desktopLicenses,
  users,
  webhookEvents,
} from "@/lib/db/schema";
import { generateLicenseKey } from "@/lib/desktop-auth";
import {
  sendCancellationConfirmedEmail,
  sendPaymentFailedEmail,
  sendTrialEndingEmail,
} from "@/lib/email/billing";
import {
  LicenseMailError,
  sendLicenseKeyEmail,
} from "@/lib/email/desktop-license";
import { mailBrandFor } from "@/lib/email/mail-brand";
import { getRecipientLocale } from "@/lib/email/recipient-locale";
import { notifyAdmin } from "@/lib/notifications/admin";
import { createStripe } from "@/lib/stripe";
import { captureRouteError } from "@/lib/utils/sentry";

/**
 * Stripe Webhook Handler for Desktop License Keys
 *
 * Handles:
 * - checkout.session.completed -> generate license key, link to user, send via
 *   email, when the session is paid
 * - checkout.session.async_payment_succeeded -> the same for a payment method
 *   that settles later; async_payment_failed -> logged, no license
 * - customer.subscription.updated -> update license status
 * - customer.subscription.deleted -> deactivate license
 * - charge.refunded -> revoke license + release devices (30-day money-back)
 *
 * Setup:
 * 1. Add STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET to env
 * 2. Create webhook endpoint in Stripe dashboard pointing to /api/webhooks/stripe
 * 3. Subscribe to: checkout.session.completed,
 *    checkout.session.async_payment_succeeded,
 *    checkout.session.async_payment_failed, customer.subscription.updated,
 *    customer.subscription.deleted, charge.refunded
 * 4. TimeWren Cloud (events with metadata.brand=timewren, see
 *    lib/billing/timewren-stripe-webhook.ts) also needs these four added to
 *    the SAME endpoint: customer.subscription.created,
 *    customer.subscription.trial_will_end, invoice.paid,
 *    invoice.payment_failed. Without them the payment-failed mail and the
 *    notice before the trial charges the card never fire.
 */

function getStripe(): Stripe {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) {
    throw new Error("STRIPE_SECRET_KEY is not configured");
  }
  // Stripe waits for our answer, so a slow lookup must end.
  return createStripe(key, { timeout: 10_000, maxNetworkRetries: 1 });
}

/**
 * Record the outcome of an event. Upsert on eventId: a retry of a failed
 * event must be able to overwrite its earlier 'error' row (eventId is unique).
 */
async function recordWebhookEvent(
  event: Stripe.Event,
  status: "success" | "error",
  errorMessage?: string,
): Promise<void> {
  await db
    .insert(webhookEvents)
    .values({
      eventId: event.id,
      source: "stripe",
      eventType: event.type,
      status,
      errorMessage,
    })
    .onConflictDoUpdate({
      target: webhookEvents.eventId,
      set: {
        status,
        errorMessage: errorMessage ?? null,
        processedAt: new Date(),
      },
    });
}

/** Saved on the event when we have been told, so we are told once per purchase. */
const LICENSE_MAIL_TOLD = "The license key email was not sent; admin told";

/**
 * The first failed license mail is only recorded, since the next attempt
 * usually succeeds. We are told when a second attempt fails too. If that
 * message fails, the event is not marked, so the next failure tells us.
 */
async function recordLicenseMailFailure(
  event: Stripe.Event,
  error: LicenseMailError,
  earlierError: string | null | undefined,
): Promise<string> {
  if (earlierError === LICENSE_MAIL_TOLD) return LICENSE_MAIL_TOLD;
  if (earlierError !== error.message) return error.message;
  const told = await notifyAdmin("webhook_rejected", {
    reason: `Stripe: ${event.type} (${event.id}): mailen med licensnøglen er fejlet to gange. Licensen findes, men køberen kan mangle nøglen. Stripe prøver igen i op til tre dage. Går det stadig ikke, skal nøglen sendes i hånden.`,
  });
  return told ? LICENSE_MAIL_TOLD : error.message;
}

export async function POST(request: Request) {
  const stripe = getStripe();

  const body = await request.text();
  const signature = request.headers.get("stripe-signature");

  if (!signature) {
    return NextResponse.json(
      { error: "Missing stripe-signature header" },
      { status: 401 },
    );
  }

  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!webhookSecret) {
    console.error("[Stripe Webhook] STRIPE_WEBHOOK_SECRET not configured");
    return NextResponse.json(
      { error: "Webhook secret not configured" },
      { status: 500 },
    );
  }

  // Verify webhook signature
  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(body, signature, webhookSecret);
  } catch {
    console.error("[Stripe Webhook] Signature verification failed");
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  // TimeWren Cloud-abonnementer (metadata.brand). Events uden brand er
  // desktop-licensens.
  const brand = eventBrand(event);

  // Læses før kravet, som rydder fejlen fra sidste forsøg.
  const earlier =
    brand === null
      ? await db.query.webhookEvents.findFirst({
          where: eq(webhookEvents.eventId, event.id),
          columns: { errorMessage: true },
        })
      : undefined;

  // Kravet er idempotenstjekket: kun en afsluttet række kvitteres med 200. En
  // 'processing'-række, der endnu ikke er forældet, svares med 409, så Stripe
  // prøver igen: udfaldet er ukendt, og dør handleren, overtager et senere
  // forsøg kravet. En 'error'-række kan kræves igen, for vi svarer 500 på
  // fejl, og Stripes nye forsøg skal behandles.
  if (!(await claimWebhookEvent(db, event))) {
    const row = await db.query.webhookEvents.findFirst({
      where: eq(webhookEvents.eventId, event.id),
      columns: { status: true },
    });
    if (row?.status === "success") {
      console.warn(`[Stripe Webhook] Duplicate event ${event.id}, skipping`);
      return NextResponse.json({ received: true });
    }
    console.warn(`[Stripe Webhook] Event ${event.id} is being processed`);
    return NextResponse.json(
      { error: "Event is being processed" },
      { status: 409 },
    );
  }

  if (brand !== null) return handleBrandedEvent(stripe, event, brand);

  try {
    switch (event.type) {
      case "checkout.session.completed":
      case "checkout.session.async_payment_succeeded": {
        const session = event.data.object as Stripe.Checkout.Session;
        // En betalingsmetode, der gennemføres senere, melder først købet
        // "completed" uden betaling. Licensen venter på async_payment_succeeded.
        if (session.payment_status === "unpaid") {
          console.warn(
            `[Stripe Webhook] Checkout ${session.id} is not paid yet; no license`,
          );
          break;
        }
        if (!checkoutEmail(session)) {
          await rejectEvent(event, "license checkout without an email");
          return NextResponse.json({ received: true });
        }
        await handleCheckoutCompleted(stripe, session);
        break;
      }

      case "checkout.session.async_payment_failed":
        console.warn(
          `[Stripe Webhook] Delayed payment failed for checkout ${(event.data.object as Stripe.Checkout.Session).id}; no license`,
        );
        break;

      case "customer.subscription.updated":
        await handleSubscriptionUpdated(
          stripe,
          event.data.object as Stripe.Subscription,
        );
        break;

      case "customer.subscription.deleted":
        await handleSubscriptionDeleted(
          event.data.object as Stripe.Subscription,
        );
        break;

      case "charge.refunded":
        await handleChargeRefunded(event.data.object as Stripe.Charge);
        break;

      default:
        console.warn(`[Stripe Webhook] Unhandled event type: ${event.type}`);
    }

    // Log successful processing
    await recordWebhookEvent(event, "success");

    return NextResponse.json({ received: true });
  } catch (error) {
    console.error(`[Stripe Webhook] Error processing ${event.type}:`, error);

    // Log failed processing
    await recordWebhookEvent(
      event,
      "error",
      error instanceof LicenseMailError
        ? await recordLicenseMailFailure(event, error, earlier?.errorMessage)
        : error instanceof Error
          ? error.message
          : "Unknown error",
    );

    captureRouteError(error, {
      route: "/api/webhooks/stripe",
      type: "webhook",
      extra: { eventType: event.type, eventId: event.id },
    });

    return NextResponse.json(
      { error: "Webhook processing failed" },
      { status: 500 },
    );
  }
}

function checkoutEmail(session: Stripe.Checkout.Session): string | null {
  return session.customer_details?.email || session.customer_email || null;
}

/**
 * Nogen kan have betalt uden at få adgang, og samme data hjælper ikke ved et
 * nyt forsøg: gem eventet som fejl, og alarmér.
 */
async function rejectEvent(event: Stripe.Event, reason: string) {
  console.error(
    `[Stripe Webhook] Rejected ${event.type} ${event.id}: ${reason}`,
  );
  await recordWebhookEvent(event, "error", `rejected: ${reason}`);
  captureRouteError(new Error(`Stripe event rejected: ${reason}`), {
    route: "/api/webhooks/stripe",
    type: "webhook",
    extra: { eventType: event.type, eventId: event.id },
  });
  void notifyAdmin("webhook_rejected", {
    reason: `Stripe: ${event.type} (${event.id}) blev afvist: ${reason}. Tjek, om kunden har betalt uden at få adgang.`,
  });
}

function timewrenDeps(stripe: Stripe): TimewrenWebhookDeps {
  const mb = mailBrandFor(TIMEWREN_STRIPE_BRAND);
  return {
    ...timewrenWebhookDatabase(db),
    retrieveSubscription: (id) => stripe.subscriptions.retrieve(id),
    cancelSubscription: (id) => cancelTimewrenSubscription(stripe, id),
    retrieveInvoice: (id) => stripe.invoices.retrieve(id),
    notifyStoreOverlap: async (userId) => {
      await notifyAdmin("subscription_duplicate", {
        userId,
        reason:
          "Kontoen opkræves både af Stripe og af App Store/Google Play. Intet er opsagt. Aftal med kunden, hvilket abonnement der skal opsiges.",
      });
    },
    sendPaymentFailed: (args) => sendPaymentFailedEmail(args),
    sendCancellation: async ({ endDate, ...args }) => {
      const locale = await getRecipientLocale({
        userId: args.userId,
        fallback: mb.locale,
      });
      return sendCancellationConfirmedEmail({
        ...args,
        endDate: endDate
          ? endDate.toLocaleDateString(toIntlLocale(locale), {
              day: "numeric",
              month: "long",
              year: "numeric",
              timeZone: "Europe/Copenhagen",
            })
          : "",
      });
    },
    previewNextInvoiceAmount: async (subscription) =>
      (await stripe.invoices.createPreview({ subscription })).amount_due,
    sendTrialEnding: ({ amountCents, trialEnd, manageUrl, ...args }) =>
      sendTrialEndingEmail({
        ...args,
        upgradeUrl: manageUrl,
        endsAt: trialEnd,
        charge: { amountCents },
      }),
    appUrl: mb.appUrl,
    formatAmount: (cents) => formatEur(cents),
  };
}

/**
 * Events med metadata.brand: kun TimeWren kendes. Et afvist event (forkert
 * brand, ukendt organisation) gemmes og alarmeres, men svares med 200, så Stripe
 * ikke prøver igen med samme data.
 */
async function handleBrandedEvent(
  stripe: Stripe,
  event: Stripe.Event,
  brand: string,
) {
  try {
    const result =
      brand === TIMEWREN_STRIPE_BRAND
        ? await handleTimewrenStripeEvent(event, timewrenDeps(stripe))
        : ({ outcome: "rejected", reason: "unknown-brand" } as const);
    if (result.outcome === "rejected") {
      await rejectEvent(event, result.reason);
      return NextResponse.json({ received: true });
    }
    await recordWebhookEvent(event, "success");
    return NextResponse.json({ received: true });
  } catch {
    console.error(
      "[Stripe Webhook] TimeWren event processing failed",
      event.id,
    );
    await recordWebhookEvent(
      event,
      "error",
      "TimeWren event processing failed",
    );
    captureRouteError(new Error("TimeWren Stripe event processing failed"), {
      route: "/api/webhooks/stripe",
      type: "webhook",
      extra: { eventType: event.type, eventId: event.id },
    });

    return NextResponse.json(
      { error: "Webhook processing failed" },
      { status: 500 },
    );
  }
}

/** Holds the licence only while Stripe says the subscription runs. */
function isRunning(subscription: Stripe.Subscription): boolean {
  return subscription.status === "active" || subscription.status === "trialing";
}

/**
 * Events can arrive late or in another order: has the purchase been refunded
 * in full, or has its subscription ended, since the checkout was completed?
 * If Stripe cannot tell, the buyer keeps what was paid for.
 */
async function purchaseHasEnded(
  stripe: Stripe,
  paymentIntentId: string | null,
  subscriptionId: string | null,
): Promise<boolean> {
  try {
    if (subscriptionId) {
      const { status } = await stripe.subscriptions.retrieve(subscriptionId);
      return status === "canceled" || status === "incomplete_expired";
    }
    if (paymentIntentId) {
      const { latest_charge: charge } = await stripe.paymentIntents.retrieve(
        paymentIntentId,
        { expand: ["latest_charge"] },
      );
      return typeof charge === "object" && charge?.refunded === true;
    }
  } catch (error) {
    captureRouteError(error, {
      route: "/api/webhooks/stripe",
      type: "webhook",
      extra: { step: "purchase-status" },
    });
  }
  return false;
}

/**
 * Handle checkout.session.completed
 * - Look up or note customer email
 * - Find/create user in database
 * - Generate license key
 * - Save to desktop_license table
 * - Send license key via email
 */
async function handleCheckoutCompleted(
  stripe: Stripe,
  session: Stripe.Checkout.Session,
) {
  const customerEmail = checkoutEmail(session);
  if (!customerEmail) return;

  // Extract tier from metadata (set on the Checkout Session or Price)
  const tier =
    (session.metadata?.tier as string) ||
    (session.metadata?.license_tier as string) ||
    "solo";

  const maxDevices = Number.parseInt(session.metadata?.max_devices || "2", 10);

  const customerId =
    typeof session.customer === "string"
      ? session.customer
      : session.customer?.id || null;

  const subscriptionId =
    typeof session.subscription === "string"
      ? session.subscription
      : session.subscription?.id || null;

  // One-time purchases carry a PaymentIntent (no subscription). Store it so a
  // later refund can find and revoke the exact license.
  const paymentIntentId =
    typeof session.payment_intent === "string"
      ? session.payment_intent
      : session.payment_intent?.id || null;

  // Stripe amounts are in øre (smallest DKK unit); store whole DKK so the
  // admin revenue report reflects the price actually paid, not whatever
  // DESKTOP_LIFETIME_PRICE happens to be today (see LEGACY_DESKTOP_LIFETIME_PRICE).
  // TimeWren sells the licence in EUR (metadata.desktop_brand, set by
  // buildTimewrenDesktopCheckoutSessionParams): the amount is not DKK, so none
  // is stored and the key gets the TW- prefix that scopes it to TimeWren.
  const licenseBrand =
    session.metadata?.[DESKTOP_BRAND_METADATA_KEY] === TIMEWREN_STRIPE_BRAND
      ? TIMEWREN_STRIPE_BRAND
      : "timetrack";
  const amountPaidDkk =
    licenseBrand === "timetrack" && typeof session.amount_total === "number"
      ? Math.round(session.amount_total / 100)
      : null;

  // Find user by email (may not exist if purchased without an account)
  const user = await db.query.users.findFirst({
    where: eq(users.email, customerEmail.toLowerCase()),
    columns: { id: true, name: true },
  });

  // A retried event may find the license already created (e.g. the key email
  // failed last time). Re-send the existing key instead of creating a second.
  const existingLicense = paymentIntentId
    ? await db.query.desktopLicenses.findFirst({
        where: eq(desktopLicenses.stripePaymentIntentId, paymentIntentId),
      })
    : subscriptionId
      ? await db.query.desktopLicenses.findFirst({
          where: eq(desktopLicenses.stripeSubscriptionId, subscriptionId),
        })
      : customerId // Nothing to pay. Every checkout creates its own customer.
        ? await db.query.desktopLicenses.findFirst({
            where: and(
              eq(desktopLicenses.stripeCustomerId, customerId),
              isNull(desktopLicenses.stripePaymentIntentId),
              isNull(desktopLicenses.stripeSubscriptionId),
            ),
          })
        : null;

  const idempotencyKey = `desktop-license/${session.id}`;

  if (existingLicense) {
    if (await purchaseHasEnded(stripe, paymentIntentId, subscriptionId)) {
      await endLicense(existingLicense.id);
      return;
    }
    await sendLicenseKeyEmail({
      to: customerEmail,
      licenseKey: existingLicense.licenseKey,
      tier: existingLicense.tier,
      name: user?.name,
      maxDevices: existingLicense.maxDevices,
      locale: session.metadata?.locale,
      idempotencyKey,
    });
    console.warn(
      `[Stripe Webhook] License already existed for session ${session.id}; key email re-sent`,
    );
    return;
  }

  // Generate the license key
  const licenseKey = generateLicenseKey(licenseBrand);

  // Determine expiration — one-time purchases are lifetime, subscriptions expire
  let expiresAt: Date | null = null;
  if (subscriptionId) {
    // For subscriptions, fetch the current period end from the first item
    // (Stripe API v2025+ moved current_period_end to SubscriptionItem)
    try {
      const subscription = await stripe.subscriptions.retrieve(subscriptionId, {
        expand: ["items.data"],
      });
      const firstItem = subscription.items?.data?.[0];
      if (firstItem?.current_period_end) {
        expiresAt = new Date(firstItem.current_period_end * 1000);
      } else {
        // Fallback: 1 year from now
        expiresAt = new Date();
        expiresAt.setFullYear(expiresAt.getFullYear() + 1);
      }
    } catch {
      // If we can't fetch, set a reasonable default (1 year)
      expiresAt = new Date();
      expiresAt.setFullYear(expiresAt.getFullYear() + 1);
    }
  }

  // Store the license
  const [license] = await db
    .insert(desktopLicenses)
    .values({
      userId: user?.id || null,
      licenseKey,
      email: customerEmail.toLowerCase(),
      tier,
      maxDevices,
      isActive: true,
      stripeCustomerId: customerId,
      stripeSubscriptionId: subscriptionId,
      stripePaymentIntentId: paymentIntentId,
      amountPaidDkk,
      expiresAt,
    })
    .returning({ id: desktopLicenses.id });

  // Asked after the insert: a refund that arrives from now on finds the row.
  if (await purchaseHasEnded(stripe, paymentIntentId, subscriptionId)) {
    await endLicense(license.id);
    return;
  }

  // Send license key via email
  await sendLicenseKeyEmail({
    to: customerEmail,
    licenseKey,
    tier,
    name: user?.name,
    maxDevices,
    locale: session.metadata?.locale,
    idempotencyKey,
  });

  console.warn(
    `[Stripe Webhook] License created (tier: ${tier}, devices: ${maxDevices})`,
  );
}

async function endLicense(id: string) {
  await db
    .update(desktopLicenses)
    .set({ isActive: false })
    .where(eq(desktopLicenses.id, id));
  console.warn(
    `[Stripe Webhook] License ${id} is not active: the purchase was refunded or has ended`,
  );
}

/**
 * Handle charge.refunded
 * - When a desktop license purchase is refunded (e.g. within the 30-day
 *   money-back window), deactivate the license and release its devices.
 */
async function handleChargeRefunded(charge: Stripe.Charge) {
  // Only act on full refunds — partial refunds keep the license active.
  if (!charge.refunded) {
    console.warn(
      `[Stripe Webhook] charge ${charge.id} refunded partially — license kept active`,
    );
    return;
  }

  const paymentIntentId =
    typeof charge.payment_intent === "string"
      ? charge.payment_intent
      : charge.payment_intent?.id || null;

  if (!paymentIntentId) {
    console.warn(
      `[Stripe Webhook] charge.refunded ${charge.id} has no payment_intent — cannot match license`,
    );
    return;
  }

  const license = await db.query.desktopLicenses.findFirst({
    where: eq(desktopLicenses.stripePaymentIntentId, paymentIntentId),
  });

  if (!license) {
    console.warn(
      `[Stripe Webhook] No license found for refunded payment_intent ${paymentIntentId}`,
    );
    return;
  }

  // Deactivate the license — activate/verify both reject inactive licenses.
  await db
    .update(desktopLicenses)
    .set({ isActive: false })
    .where(eq(desktopLicenses.id, license.id));

  // Release activated devices so the license shows 0 used in admin.
  await db
    .delete(desktopLicenseDevices)
    .where(eq(desktopLicenseDevices.licenseId, license.id));

  console.warn(
    `[Stripe Webhook] License revoked after refund: ${license.id} (payment_intent: ${paymentIntentId})`,
  );
}

/**
 * Handle customer.subscription.updated
 * - Update license expiration date when subscription renews
 * - Handle cancellation at period end
 *
 * The event only says that something changed. It can be older than what is
 * already saved, so the state is read from Stripe, and once more after an
 * active license is saved: the subscription may have ended in between.
 */
async function handleSubscriptionUpdated(
  stripe: Stripe,
  { id }: Stripe.Subscription,
) {
  const licenses = await db.query.desktopLicenses.findMany({
    where: eq(desktopLicenses.stripeSubscriptionId, id),
  });

  if (licenses.length === 0) {
    console.warn(
      `[Stripe Webhook] No desktop license found for subscription ${id}`,
    );
    return;
  }

  const subscription = await stripe.subscriptions.retrieve(id);
  await saveSubscriptionState(licenses, subscription);
  if (!isRunning(subscription)) return;
  const now = await stripe.subscriptions.retrieve(id);
  if (!isRunning(now)) await saveSubscriptionState(licenses, now);
}

async function saveSubscriptionState(
  licenses: { id: string }[],
  subscription: Stripe.Subscription,
) {
  // Get current period end from the first subscription item
  // (Stripe API v2025+ moved current_period_end to SubscriptionItem)
  const firstItem = subscription.items?.data?.[0];
  const periodEnd = firstItem?.current_period_end;

  for (const license of licenses) {
    const isActive = isRunning(subscription);

    const updateData: { isActive: boolean; expiresAt?: Date } = { isActive };
    if (periodEnd) {
      updateData.expiresAt = new Date(periodEnd * 1000);
    }

    await db
      .update(desktopLicenses)
      .set(updateData)
      .where(eq(desktopLicenses.id, license.id));

    console.warn(
      `[Stripe Webhook] License ${license.id} updated: active=${isActive}${periodEnd ? `, expires=${new Date(periodEnd * 1000).toISOString()}` : ""}`,
    );
  }
}

/**
 * Handle customer.subscription.deleted
 * - Deactivate the license when subscription is cancelled
 */
async function handleSubscriptionDeleted(subscription: Stripe.Subscription) {
  const licenses = await db.query.desktopLicenses.findMany({
    where: eq(desktopLicenses.stripeSubscriptionId, subscription.id),
  });

  if (licenses.length === 0) {
    console.warn(
      `[Stripe Webhook] No desktop license found for subscription ${subscription.id} (deletion)`,
    );
    return;
  }

  for (const license of licenses) {
    await db
      .update(desktopLicenses)
      .set({ isActive: false })
      .where(eq(desktopLicenses.id, license.id));

    console.warn(
      `[Stripe Webhook] License ${license.id} deactivated (subscription deleted)`,
    );
  }
}
