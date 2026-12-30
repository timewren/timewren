import { createHmac, timingSafeEqual } from "node:crypto";
import { and, eq, gte, like, lt, or, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import {
  AluntaApiError,
  type AluntaDiscountInput,
  type AluntaSubscription,
  alunta,
  resolveAluntaPlanTier,
} from "@/lib/alunta";
import { resolvePrimaryOrgId } from "@/lib/auth/active-org";
import {
  cancelUnlessEnding,
  futureEndDate,
  hasEnded,
  isUnderCancellation,
  runsUntil,
  runsWithoutEnd,
} from "@/lib/billing/alunta-ending";
import { automaticSeatStopsEnabled } from "@/lib/billing/automatic-seat-stops";
import { isAluntaEnabled } from "@/lib/billing/billing-enabled";
import {
  campaignDiscountEndForPayment,
  findCampaignCode,
} from "@/lib/billing/campaign-codes";
import { CLEARED_CANCELLATION } from "@/lib/billing/cancellation";
import {
  formatDuplicateReason,
  isPossibleDuplicateEvent,
  WEBHOOK_STATUS_NEEDS_REVIEW,
} from "@/lib/billing/duplicate-subscriptions";
import { trySyncPaidSeatsOnFree } from "@/lib/billing/paid-seats-sync";
import {
  loadPaymentState,
  type PaymentState,
} from "@/lib/billing/payment-state";
import {
  alarmPendingStop,
  alarmSeatAddOns,
  finishPendingStop,
  loadSeatAddOns,
  paidExtraSeats,
  paidSeatTotal,
  replacedBy,
  stopReplacedSeats,
} from "@/lib/billing/seat-addons";
import {
  clearResumedSeatStop,
  loadPendingStops,
  retireSeatStops,
} from "@/lib/billing/seat-stops";
import {
  type AluntaSubSummary,
  baseCheckoutRelinkDecision,
  cancelSubscriptionsSafely,
  ENDING_SEATS_KEY,
  expectedSeatsForSubscription,
  findObsoleteSeatsSubs,
  findObsoleteSubsOnUpgrade,
  isLiveAluntaStatus,
  parseReplacesUuids,
  resolveBaseEventSeatCount,
  seatsPlanTier,
} from "@/lib/billing/seats";
import {
  claimWebhookEvent,
  isUnfinished,
  isWebhookEventFinished,
} from "@/lib/billing/webhook-claim";
import {
  FOUNDING_MEMBER,
  getAppUrl,
  includedSeatsForTier,
  isAluntaSeatsPlan,
  maxSeatsForTier,
  resolveAluntaSeatCount,
} from "@/lib/config";
import { db } from "@/lib/db";
import { isTemporaryDatabaseError } from "@/lib/db/pg-errors";
import { members, subscriptions, users, webhookEvents } from "@/lib/db/schema";
import {
  sendPaymentFailedEmail,
  sendTrialEndingEmail,
} from "@/lib/email/billing";
import { toLocalDateStr } from "@/lib/format";
import { grantEnterpriseForTier } from "@/lib/modules/plan-grants";
import { notifyAdmin } from "@/lib/notifications/admin";
import { storeProviderLabel } from "@/lib/store-billing/products";
import { isStoreManaged } from "@/lib/store-billing/state";
import { copenhagenToday } from "@/lib/time/copenhagen";
import { captureRouteError } from "@/lib/utils/sentry";

// ── Types matching Alunta's actual payload structure ─────────────────

interface AluntaWebhookPayload {
  event: string;
  test_mode: boolean;
  timestamp: string;
  data: {
    plan?: {
      name: string;
      slug: string;
      uuid: string;
    };
    team?: {
      slug: string;
    };
    customer?: {
      uuid: string;
      name: string;
      email: string;
      phone?: string;
      address?: string;
      zip?: string;
      city?: string;
      country?: string;
      reg_number?: string;
      customer_type?: string;
      created_at?: string;
    };
    subscription?: {
      uuid: string;
      status: string;
      currency?: string;
      interval?: number;
      /** Seat/unit count for per-seat plans. */
      quantity?: number;
      metadata?: Record<string, unknown> | null;
      start_date?: string;
      end_date?: string | null;
      current_period_end?: string | null;
      end_reason?: string | null;
      standard_price?: number;
      trial?: {
        start_date: string;
        end_date: string;
        is_active: boolean;
      } | null;
      plan?: {
        name: string;
        uuid: string;
      };
      customer?: {
        name: string;
        uuid: string;
      };
    };
    external_customer_id?: string;
    // Invoice events
    invoice?: {
      uuid: string;
      status: string;
      amount_due?: number;
      subscription_uuid?: string;
    };
    [key: string]: unknown;
  };
}

/**
 * Handlere returnerer normalt intet. `needsReview` betyder: eventet er
 * behandlet uden fejl, men et menneske skal kigge (fx muligt dobbelt-
 * abonnement) — POST'en gemmer det som status 'needs_review' så det kan
 * findes i admin/webhooks i stedet for at drukne som 'success'.
 */
type HandlerOutcome = { needsReview: string } | undefined;

/**
 * Eventet er ikke gjort færdigt og skal leveres igen. Alunta prøver kun igen,
 * når svaret ikke er 2xx, så POST svarer 503 på denne fejl og på en
 * midlertidig databasefejl. Alunta giver op efter 8 forsøg på knap to døgn, og
 * eventet står som "error" imens.
 */
class RedeliverEventError extends Error {
  override name = "RedeliverEventError";
}

/** Alunta venter mindst et minut med at levere et event igen. */
const REDELIVERED_AFTER_MS = 30_000;

/** Alunta giver op efter 44 timer og 36 minutter. */
const DELIVERY_WINDOW_MS = 48 * 60 * 60 * 1000;

/** Leveringen af et event. */
interface Delivery {
  /**
   * Et tidligere forsøg kan være afbrudt. Noget af arbejdet kan være gjort, og
   * nyere events kan være behandlet siden, så eventets egne data kan være
   * forældede.
   */
  retry: boolean;
  /** Et tidligere forsøg er gemt, eller eventet er over 30 minutter gammelt. */
  replayed: boolean;
  /** Da Alunta sendte det første gang. */
  sentAt: Date;
  /**
   * Mails og beskeder. De sendes, når udfaldet er gemt: så sendes de aldrig af
   * et forsøg, der skal gøres om, og aldrig to gange.
   */
  afterwards: (() => unknown)[];
}

/** Et kort udfald i databasen må ikke koste skrivningen. */
async function withRetries(write: () => Promise<void>): Promise<void> {
  for (const wait of [100, 400]) {
    try {
      return await write();
    } catch {
      await new Promise((done) => setTimeout(done, wait));
    }
  }
  return write();
}

/**
 * Pladser løber igen. Har et betalt køb erstattet dem, opsiges de. En fejl
 * vælter ikke beskeden: den daglige afstemning gør det samme.
 */
async function stopSeatsReplacedByPurchase(
  data: AluntaWebhookPayload["data"],
  { afterwards }: Delivery,
): Promise<void> {
  try {
    const customerUuid = eventCustomerUuid(data);
    const sub =
      (data.external_customer_id &&
        (await findSubscriptionByExternalId(data.external_customer_id))) ||
      (customerUuid && (await findSubscriptionByCustomerUuid(customerUuid)));
    if (sub && !isStoreManaged(sub)) {
      await stopReplacedSeats(db, sub, (...alarm) =>
        afterwards.push(() => alarmSeatAddOns(...alarm)),
      );
    }
  } catch (err) {
    if (isTemporaryDatabaseError(err)) throw err;
    captureRouteError(err, {
      route: "/api/alunta/webhook",
      type: "webhook",
      extra: { phase: "replaced-seats" },
    });
  }
}

/** Abonnementet, som det er hos Alunta nu. Uden svar må intet ændres. */
async function currentAluntaSubscription(
  uuid: string,
): Promise<AluntaSubscription> {
  try {
    return (await alunta.subscriptions.get(uuid)).data;
  } catch (cause) {
    throw new RedeliverEventError("Alunta subscription lookup failed", {
      cause,
    });
  }
}

const isGone = (err: unknown) => {
  const cause = err instanceof RedeliverEventError ? err.cause : err;
  return cause instanceof AluntaApiError && cause.status === 404;
};

/**
 * Eventet ved en ny levering, med abonnementet, som det er hos Alunta nu. Et
 * gammelt event må ikke føre kontoen tilbage til en tilstand, som et nyere har
 * ændret. Er abonnementet slettet, gælder kun en opsigelse stadig.
 */
async function withCurrentState(
  data: AluntaWebhookPayload["data"],
  { cancellation }: { cancellation: boolean },
): Promise<AluntaWebhookPayload["data"]> {
  const sub = data.subscription;
  if (!sub?.uuid) return data;
  try {
    const now = await currentAluntaSubscription(sub.uuid);
    return {
      ...data,
      subscription: {
        ...sub,
        status: now.status,
        end_date: now.end_date,
        end_reason: now.end_reason,
        interval: now.interval ?? sub.interval,
        quantity: now.quantity ?? sub.quantity,
        metadata: now.metadata ?? sub.metadata,
        trial: now.trial,
        plan: now.plan ?? sub.plan,
      },
    };
  } catch (err) {
    if (!isGone(err)) throw err;
    if (cancellation) return data;
    throw new Error("The subscription no longer exists at Alunta", {
      cause: err,
    });
  }
}

/**
 * Rækken er den, der blev læst. PostgreSQL gemmer finere end den Date, Drizzle
 * returnerer.
 */
function unchangedSinceRead(sub: { id: string; updatedAt: Date }) {
  return and(
    eq(subscriptions.id, sub.id),
    gte(subscriptions.updatedAt, sub.updatedAt),
    lt(subscriptions.updatedAt, new Date(sub.updatedAt.getTime() + 1)),
  );
}

/**
 * Skriv rækken. Ved en ny levering kan et nyere event have ændret den, siden
 * den blev læst. Så skrives intet, og beskeden leveres igen.
 */
async function writeSubscription(
  sub: { id: string; updatedAt: Date },
  { retry }: Delivery,
  values: Partial<typeof subscriptions.$inferInsert>,
): Promise<void> {
  const set = { ...values, updatedAt: new Date() };
  const update = db.update(subscriptions).set(set);
  if (!retry) {
    await update.where(eq(subscriptions.id, sub.id));
    return;
  }
  const [updated] = await update
    .where(unchangedSinceRead(sub))
    .returning({ id: subscriptions.id });
  if (!updated) {
    throw new RedeliverEventError("Subscription changed during replay");
  }
}

/**
 * Rækken faktureres af App Store/Google Play (køb i appen). Et Alunta-event
 * må aldrig ændre dens status, tier eller periode — så ville et gammelt
 * web-abonnement kunne nedgradere eller opsige det betalte butiksabonnement.
 * Et Alunta-event her betyder muligvis, at kunden betaler to steder, så det
 * gemmes som needs_review til et menneske.
 */
function storeManagedReview(
  sub: { id: string; storeProvider: string | null },
  eventType: string,
  eventSubUuid: string | null | undefined,
): HandlerOutcome {
  const note = `Rækken ${sub.id} faktureres via ${storeProviderLabel(sub.storeProvider)} (køb i appen): Alunta-event ${eventType} for sub ${eventSubUuid ?? "n/a"} er ikke anvendt. Tjek for dobbelt-abonnement.`;
  console.warn(`[Alunta Webhook] ${note}`);
  return { needsReview: note };
}

function verifyAluntaSignature(
  payload: string,
  signature: string,
  secret: string,
): boolean {
  const expected = createHmac("sha256", secret).update(payload).digest("hex");
  try {
    return timingSafeEqual(
      Buffer.from(signature, "hex"),
      Buffer.from(expected, "hex"),
    );
  } catch {
    return false;
  }
}

// Throttle admin alerts for rejected requests — the endpoint is public, so a
// flood of unsigned requests must not spam (or rate-limit-exhaust) the shared
// admin Discord webhook. Rejections themselves are still logged per request.
const REJECT_ALERT_COOLDOWN_MS = 15 * 60 * 1000;
let lastRejectAlertAt = 0;

function notifyWebhookRejected(reason: string) {
  const now = Date.now();
  if (now - lastRejectAlertAt < REJECT_ALERT_COOLDOWN_MS) return;
  lastRejectAlertAt = now;
  void notifyAdmin("webhook_rejected", { reason });
}

export async function POST(request: Request) {
  try {
    const body = await request.text();

    // Verify signature — Alunta uses "Signature" header with HMAC-SHA256.
    // Policy (fail closed, #1103):
    //   - Alunta not enabled (no ALUNTA_API_KEY) → 404, nothing is processed.
    //   - No secret configured  → 503, nothing is processed. This is the
    //     billing webhook — forged events could grant free access or cancel
    //     paying customers.
    //   - Secret configured     → requests with a missing OR invalid
    //     signature are rejected with 401.
    //   - ALUNTA_WEBHOOK_ALLOW_UNSIGNED=1 → explicit dev-only opt-out that
    //     accepts a missing signature with a loud warning. Ignored when
    //     NODE_ENV=production.
    if (!isAluntaEnabled()) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    const signature = request.headers.get("Signature");
    const webhookSecret = process.env.ALUNTA_WEBHOOK_SECRET;
    const allowUnsigned =
      process.env.NODE_ENV !== "production" &&
      (process.env.ALUNTA_WEBHOOK_ALLOW_UNSIGNED === "1" ||
        process.env.ALUNTA_WEBHOOK_ALLOW_UNSIGNED === "true");

    if (!webhookSecret) {
      console.error(
        "[Alunta Webhook] ALUNTA_WEBHOOK_SECRET not configured — rejecting (fail closed)",
      );
      return NextResponse.json(
        { error: "Webhook not configured" },
        { status: 503 },
      );
    } else if (!signature) {
      if (!allowUnsigned) {
        console.error(
          "[Alunta Webhook] Missing Signature header — rejecting (fail closed)",
        );
        notifyWebhookRejected(
          "Alunta: usigneret request afvist (manglende Signature-header)",
        );
        return NextResponse.json(
          { error: "Missing signature" },
          { status: 401 },
        );
      }
      console.warn(
        "[Alunta Webhook] No Signature header — accepted because ALUNTA_WEBHOOK_ALLOW_UNSIGNED is set (dev only, never use in prod)",
      );
    } else if (!verifyAluntaSignature(body, signature, webhookSecret)) {
      console.error("[Alunta Webhook] Signature verification failed");
      notifyWebhookRejected("Alunta: request med ugyldig signatur afvist");
      return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
    }

    const payload: AluntaWebhookPayload = JSON.parse(body);
    const eventType = payload.event;

    console.warn(
      `[Alunta Webhook] Received event: ${eventType}`,
      `subscription=${payload.data.subscription?.uuid ?? "n/a"}`,
      `customer=${payload.data.customer?.uuid ?? "n/a"}`,
    );

    // Build idempotency key from event type + timestamp + resource UUID
    const resourceId =
      payload.data.subscription?.uuid ||
      payload.data.customer?.uuid ||
      payload.data.invoice?.uuid ||
      "";
    const eventId = `${eventType}-${payload.timestamp}-${resourceId}`;

    const existing = await db.query.webhookEvents.findFirst({
      where: and(
        eq(webhookEvents.eventId, eventId),
        eq(webhookEvents.source, "alunta"),
      ),
      columns: { status: true },
    });
    // "processing" kan være et krav fra en handler, der døde; kravet nedenfor
    // afgør, om det er forældet.
    const unfinished = isUnfinished(existing?.status);
    if (existing && !unfinished) {
      console.warn(`[Alunta Webhook] Duplicate event ${eventId}, skipping`);
      return NextResponse.json({ received: true, duplicate: true });
    }

    // Alunta redelivers with the original timestamp. A signed delivery can
    // bypass the age limit when its failure is recorded, or within Alunta's own
    // delivery window: the database may have been down for the first attempts.
    const skewMs = Date.now() - Date.parse(payload.timestamp);
    const isDelayed = skewMs > 30 * 60 * 1000;
    if (
      !Number.isFinite(skewMs) ||
      skewMs < -2 * 60 * 1000 ||
      (isDelayed &&
        !(signature && (unfinished || skewMs <= DELIVERY_WINDOW_MS)))
    ) {
      console.warn(
        `[Alunta Webhook] Event outside replay window: skew=${Math.round(skewMs / 1000)}s event=${eventType}`,
      );
      // Det kan være en ægte betaling, der kom for sent: gem den til et
      // menneske i stedet for at tabe den sporløst.
      const note = `Leveret ${Math.round(skewMs / 60_000)} min. efter tidsstemplet og ikke anvendt. Tjek abonnementet i Alunta.`;
      await db
        .insert(webhookEvents)
        .values({
          eventId,
          source: "alunta",
          eventType,
          status: WEBHOOK_STATUS_NEEDS_REVIEW,
          errorMessage: note,
        })
        .onConflictDoNothing();
      notifyWebhookRejected(`Alunta: ${eventType}. ${note}`);
      return NextResponse.json({ received: true, ignored: "timestamp_skew" });
    }

    // Kravet før behandling: to samtidige leveringer må ikke begge køre.
    if (
      !(await claimWebhookEvent(db, {
        id: eventId,
        type: eventType,
        source: "alunta",
      }))
    ) {
      if (await isWebhookEventFinished(db, eventId)) {
        console.warn(`[Alunta Webhook] Duplicate event ${eventId}, skipping`);
        return NextResponse.json({ received: true, duplicate: true });
      }
      console.warn(`[Alunta Webhook] Event ${eventId} is being processed`);
      return NextResponse.json(
        { error: "Event is being processed" },
        { status: 503 },
      );
    }

    const delivery: Delivery = {
      // Nåede det første forsøg ikke at gemme noget, ses det kun på alderen.
      retry: unfinished || skewMs > REDELIVERED_AFTER_MS,
      replayed: unfinished || isDelayed,
      sentAt: new Date(payload.timestamp),
      afterwards: [],
    };

    // Process event
    let processingError: string | null = null;
    let redeliver = false;
    let reviewNote: string | null = null;
    try {
      switch (eventType) {
        // Checkout completed — subscription created with payment method
        case "checkout.completed":
        case "subscription.started":
        case "subscription.created":
          if (delivery.retry) {
            payload.data = await withCurrentState(payload.data, {
              cancellation: false,
            });
          }
          reviewNote =
            (await handleCheckoutCompleted(payload.data, delivery))
              ?.needsReview ?? null;
          break;

        case "subscription.updated":
        case "subscription.renewed":
        case "subscription.resumed":
          if (delivery.retry) {
            payload.data = await withCurrentState(payload.data, {
              cancellation: false,
            });
          }
          // Genoptages pladserne, også uden om appen, gælder kundens tidligere
          // stop ikke længere som bevis for at genoptage dem igen (#1683).
          // Beskeden kan være forsinket eller komme to gange, og pladserne kan
          // være stoppet igen siden.
          if (
            payload.event === "subscription.resumed" &&
            payload.data.subscription &&
            isAluntaSeatsPlan(payload.data.subscription.plan?.uuid)
          ) {
            const before = new Date();
            let seats = await currentAluntaSubscription(
              payload.data.subscription.uuid,
            );
            if (!isUnderCancellation(seats) && !hasEnded(seats)) {
              const [pending] = await loadPendingStops(db, [seats.uuid]);
              if (pending) {
                // Kunden stoppede dem, mens vi genoptog dem.
                await finishPendingStop(db, pending, seats).catch((err) => {
                  if (isTemporaryDatabaseError(err)) throw err;
                  delivery.afterwards.push(() =>
                    alarmPendingStop(pending, err),
                  );
                });
              } else {
                await clearResumedSeatStop(db, seats.uuid, before);
              }
              await stopSeatsReplacedByPurchase(payload.data, delivery);
              // Er de lige opsagt igen, må deres antal ikke erstatte købets.
              seats = await currentAluntaSubscription(seats.uuid);
            }
            // Pladserne, som de er nu, ikke som da beskeden blev sendt.
            Object.assign(payload.data.subscription, {
              status: seats.status,
              end_date: seats.end_date,
              quantity: seats.quantity,
            });
          }
          reviewNote =
            (
              await handleSubscriptionUpdated(payload.data, delivery, {
                resumed: payload.event === "subscription.resumed",
              })
            )?.needsReview ?? null;
          break;

        case "subscription.cancelled":
        case "subscription.canceled":
        case "subscription.ended":
          if (delivery.retry) {
            payload.data = await withCurrentState(payload.data, {
              cancellation: true,
            });
          }
          reviewNote =
            (
              await handleSubscriptionCancelled(payload.data, delivery, {
                ended: payload.event === "subscription.ended",
              })
            )?.needsReview ?? null;
          break;

        case "subscription.trial_ending":
          await handleTrialEnding(payload.data, delivery);
          break;

        case "invoice.paid":
          reviewNote =
            (await handleInvoicePaid(payload.data, delivery))?.needsReview ??
            null;
          break;

        case "invoice.created":
          // Invoice created — don't change subscription status, just log
          console.warn(
            `[Alunta Webhook] Invoice created for customer ${payload.data.customer?.uuid}`,
          );
          break;

        case "subscription.payment_failed":
          reviewNote =
            (await handlePaymentFailed(payload.data, delivery))?.needsReview ??
            null;
          break;

        case "customer.created":
        case "customer.updated":
        case "customer.deleted":
          // Log but no action needed — we link via external_customer_id
          console.warn(
            `[Alunta Webhook] Customer event: ${eventType} for ${payload.data.customer?.name || "unknown"}`,
          );
          break;

        default:
          console.warn(`[Alunta Webhook] Unhandled event: ${eventType}`);
      }
    } catch (err) {
      processingError = err instanceof Error ? err.message : String(err);
      redeliver =
        err instanceof RedeliverEventError || isTemporaryDatabaseError(err);
      console.error(`[Alunta Webhook] Error processing ${eventType}:`, err);
      captureRouteError(err, {
        route: "/api/alunta/webhook",
        type: "webhook",
        extra: { eventType, resourceId },
      });
    }

    // Record event. Upsert på eventId: et replayet event der fejlede første
    // gang har allerede en 'error'-række — genkørslen skal kunne opdatere den
    // til 'success' i stedet for at fejle på unique-constrainten.
    const recordStatus = processingError
      ? "error"
      : reviewNote
        ? WEBHOOK_STATUS_NEEDS_REVIEW
        : "success";
    const recordMessage = processingError ?? reviewNote;
    try {
      await withRetries(async () => {
        await db
          .insert(webhookEvents)
          .values({
            eventId,
            source: "alunta",
            eventType,
            status: recordStatus,
            errorMessage: recordMessage,
          })
          .onConflictDoUpdate({
            target: webhookEvents.eventId,
            set: {
              status: recordStatus,
              errorMessage: recordMessage,
              processedAt: new Date(),
            },
          });
      });
    } catch (insertErr) {
      // Eventet står som i gang. Næste levering overtager det og gemmer
      // udfaldet; ellers ville ingen kunne se det.
      console.error("[Alunta Webhook] Failed to record event:", insertErr);
      redeliver = true;
    }

    if (redeliver) {
      return NextResponse.json(
        { error: "Temporarily unavailable" },
        { status: 503 },
      );
    }

    for (const send of delivery.afterwards) {
      try {
        await send();
      } catch (sendErr) {
        console.error("[Alunta Webhook] Failed to send message:", sendErr);
      }
    }

    return NextResponse.json({ received: true });
  } catch (error) {
    console.error("[Alunta Webhook] Error:", error);
    captureRouteError(error, {
      route: "/api/alunta/webhook",
      type: "webhook",
    });
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}

// ── Helpers — plan tier resolution ──────────────────────────────────

/**
 * Map an Alunta plan UUID back to our planTier + maxSeats by comparing
 * against the env-var plan IDs we configured. Falls back to "solo"/1
 * if the UUID is unknown or env vars are not set.
 */
function resolvePlanTier(planUuid: string | null | undefined): {
  planTier: string;
  maxSeats: number;
} {
  const planTier = resolveAluntaPlanTier(planUuid);
  return {
    planTier,
    maxSeats: planTier === "solo" ? 1 : maxSeatsForTier(planTier),
  };
}

/** Parse a positive integer from a value that may be a string or number. */
function toPositiveInt(raw: unknown): number | null {
  const n = typeof raw === "string" ? Number.parseInt(raw, 10) : raw;
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? n : null;
}

/** Seat count from our checkout metadata (metadata.seat_count), or null. */
function readMetadataSeatCount(
  subData: NonNullable<AluntaWebhookPayload["data"]["subscription"]>,
): number | null {
  return toPositiveInt(subData.metadata?.seat_count);
}

/**
 * Compute the total seat count to store from an Alunta subscription payload.
 * Delegates to the shared `resolveAluntaSeatCount` so the webhook and the
 * seat-reconciliation cron compute seats identically (base plan ignores
 * quantity; seats add-on adds quantity to the included seats).
 */
function effectiveSeatCount(
  subData: NonNullable<AluntaWebhookPayload["data"]["subscription"]>,
  planUuid: string | null | undefined,
  tier: string,
  existingSeats: number | null | undefined,
): number {
  return resolveAluntaSeatCount({
    planUuid,
    tier,
    quantity: toPositiveInt(subData.quantity),
    metadataSeatCount: readMetadataSeatCount(subData),
    existingSeats,
  });
}

/**
 * Erstat-og-annullér (#420/#424): når en ny subscription aktiveres som
 * erstatning (nyt antal ekstra pladser, eller tier-opgradering), annulleres
 * de gamle subscriptions den erstatter hos Alunta.
 *
 * Ankerprincip (#424): annullér ALDRIG ud fra klassificering alene. Den
 * primære mekanisme er `metadata.replaces_subscription_uuids` som checkouten
 * udpegede — vi verificerer at hver UUID stadig er live og annullerer præcis
 * dem. Klassificerings-heuristikken bruges KUN som backstop når metadataen
 * mangler (ældre checkouts / portal-køb), og altid med høj alarm.
 *
 * Fejl her må ALDRIG vælte webhook-behandlingen — den nye subscription er
 * allerede skrevet til DB'en; alt uventet (tom liste, fejlet cancel,
 * fejlet opslag) logges + sendes til Sentry. Tavse no-ops er forbudt på
 * denne destruktive sti.
 */
async function cancelReplacedSubscriptions(
  externalId: string,
  activatedSubUuid: string,
  replacement:
    | { kind: "seats"; replacesUuids: string[] | null }
    | {
        kind: "upgrade";
        newTier: string;
        replacesUuids: string[] | null;
        /** Opsagte pladser, der skal blive ved med at være det. */
        endingSeats: string[];
      },
  { afterwards }: Delivery,
) {
  const alarm = (message: string, extra: Record<string, unknown> = {}) => {
    console.error(`[Alunta Webhook] ${message}`);
    captureRouteError(new Error(message), {
      route: "/api/alunta/webhook",
      type: "webhook",
      extra: {
        phase: "replace-cancel",
        kind: replacement.kind,
        activatedSubUuid,
        externalId,
        ...extra,
      },
    });
  };

  const endingSeats =
    replacement.kind === "upgrade" ? replacement.endingSeats : [];
  // Før opslaget: en genoptagelse af de erstattede pladser kan være i gang.
  const retired = [...(replacement.replacesUuids ?? []), ...endingSeats].filter(
    (uuid) => uuid !== activatedSubUuid,
  );
  try {
    await withRetries(() => retireSeatStops(db, retired));
  } catch (err) {
    // Løber de igen, opsiger eller melder stopReplacedSeats dem.
    afterwards.push(() =>
      alarmSeatAddOns(
        { id: `se organisation ${externalId}` },
        `Et køb har erstattet ekstra pladser, men det kunne ikke gemmes, at de ikke må fortsætte. ${
          automaticSeatStopsEnabled()
            ? "Løber de igen, opsiger den daglige afstemning dem."
            : "Automatisk stop er slukket, så løber de igen, bliver de ikke opsagt."
        } Tjek, at kunden ikke betaler for begge dele.`,
        retired,
        err,
      ),
    );
  }

  try {
    let targets: AluntaSubSummary[] = [];

    if (replacement.replacesUuids !== null) {
      // Primær mekanisme: præcis de UUID'er checkouten udpegede.
      if (replacement.replacesUuids.length === 0) {
        alarm(
          "Erstatnings-checkout uden udpegede subscriptions at annullere (replaces_subscription_uuids=[]). Verificér manuelt, at kunden ikke dobbeltbetaler.",
        );
      }
      for (const uuid of [...replacement.replacesUuids, ...endingSeats]) {
        if (uuid === activatedSubUuid) continue; // aldrig den nye selv
        try {
          const { data } = await alunta.subscriptions.get(uuid);
          if (isLiveAluntaStatus(data.status)) {
            targets.push({
              uuid: data.uuid,
              status: data.status,
              plan: data.plan ? { uuid: data.plan.uuid } : null,
            });
          } else {
            console.warn(
              `[Alunta Webhook] Replaced sub ${uuid} is already ${data.status} — nothing to cancel (idempotent)`,
            );
          }
        } catch (err) {
          alarm(
            `Kunne ikke verificere erstattet sub ${uuid}. Den annulleres IKKE i denne omgang. Replay eventet eller annullér manuelt.`,
            { replacedSubUuid: uuid, error: String(err) },
          );
        }
      }
    } else {
      // Backstop: metadataen mangler (ældre checkout / portal-køb) — brug
      // klassificerings-heuristikken, men aldrig tavst.
      const aluntaSubs =
        await alunta.subscriptions.listAllByExternalCustomerId(externalId);
      targets =
        replacement.kind === "seats"
          ? findObsoleteSeatsSubs(activatedSubUuid, aluntaSubs)
          : findObsoleteSubsOnUpgrade(
              activatedSubUuid,
              replacement.newTier,
              aluntaSubs,
            );
      if (targets.length > 0) {
        alarm(
          `Backstop-heuristik uden metadata annullerer ${targets.length} sub(s): [${targets.map((s) => s.uuid).join(",")}]. Checkouts bør altid bære replaces_subscription_uuids.`,
        );
      }
    }

    if (targets.length === 0) return;

    const result = await cancelSubscriptionsSafely(
      targets,
      // En genoptagelse, der ser købet, kan have opsagt pladserne imens.
      (uuid) => cancelUnlessEnding(uuid),
      (uuid, err) => {
        alarm(
          `Annullering af erstattet sub ${uuid} FEJLEDE. Kunden risikerer dobbeltbetaling. Annullér manuelt i Alunta.`,
          { replacedSubUuid: uuid, error: String(err) },
        );
      },
    );
    console.warn(
      `[Alunta Webhook] Replace-and-cancel (${replacement.kind}) for ${externalId}: cancelled=[${result.cancelled.join(",")}] failed=[${result.failed.join(",")}]`,
    );
  } catch (err) {
    alarm(
      `Replace-and-cancel fejlede uventet for ${externalId}. De erstattede subscriptions kører muligvis stadig.`,
      { error: String(err) },
    );
  }
}

/**
 * Selvheling (#424 fund 8): er rækkens nuværende linkede Alunta-sub stadig
 * live? Bruges i de ikke-linkede grene til at afgøre om et event fra en anden
 * sub skal adopteres (linket sub er død → re-point/handl) eller ignoreres
 * (linket sub lever → eventet er støj fra en erstattet/gammel sub).
 * Returnerer null ved usikkerhed (API-fejl) — kalderen skal da IKKE handle.
 */
async function isLinkedSubStillLive(
  linkedSubUuid: string,
  /** true: en opsagt sub, der stadig løber, tæller som live. */
  { countEnding = false }: { countEnding?: boolean } = {},
): Promise<boolean | null> {
  try {
    const { data } = await alunta.subscriptions.get(linkedSubUuid);
    return (
      isLiveAluntaStatus(data.status) ||
      (countEnding && runsUntil(data) !== null)
    );
  } catch (err) {
    // 404 = subben findes ikke længere hos Alunta → definitivt ikke live.
    if (err instanceof Error && /Alunta API 404/.test(err.message))
      return false;
    console.error(
      `[Alunta Webhook] Could not verify linked sub ${linkedSubUuid}:`,
      err,
    );
    captureRouteError(err, {
      route: "/api/alunta/webhook",
      type: "webhook",
      extra: { phase: "linked-sub-liveness", linkedSubUuid },
    });
    return null;
  }
}

type LocalSubRow = NonNullable<
  Awaited<ReturnType<typeof findSubscriptionByExternalId>>
>;

/** Alunta customer.uuid fra et event — ligger på data.customer eller på subben. */
function eventCustomerUuid(data: AluntaWebhookPayload["data"]): string | null {
  return data.customer?.uuid ?? data.subscription?.customer?.uuid ?? null;
}

async function findSubscriptionByCustomerUuid(customerUuid: string) {
  return db.query.subscriptions.findFirst({
    where: eq(subscriptions.aluntaCustomerId, customerUuid),
  });
}

/**
 * Dobbelt-abonnement-vagt (kunde B-incident 1/9-2026): et event om en
 * sub der IKKE er rækkens linkede, men hører til samme Alunta-kunde. Før
 * returnerede handlerne stille ("Missing external_customer_id") og eventet
 * blev gemt som success — kunden blev faktureret dobbelt i to måneder.
 *
 * Nu: er eventets sub stadig under fakturering og den linkede sub ikke
 * bekræftet død → høj alarm (log + Sentry + Discord) og `needsReview`.
 * Der annulleres ALDRIG automatisk — penge og kundeforhold er en manuel
 * beslutning. Kalderen må ikke mutere rækken ud fra dette event.
 *
 * `eventSubStatus` udeladt (fx invoice.paid uden sub-objekt) → status slås
 * op hos Alunta; 404 = ikke live, anden fejl = ukendt (alarmér hellere).
 */
async function reviewForeignSubEvent(params: {
  sub: LocalSubRow;
  eventSubUuid: string;
  eventSubStatus?: string | null;
  /** Fra eventets subscription-objekt; opsagt m. end_date = fornyer ikke. */
  eventSubEndDate?: string | null;
  eventSubCurrentPeriodEnd?: string | null;
  eventType: string;
  delivery: Delivery;
}): Promise<HandlerOutcome> {
  const { sub, eventSubUuid, eventType } = params;
  const linkedSubUuid = sub.aluntaSubscriptionId ?? null;

  let eventSubStatus = params.eventSubStatus;
  let eventSubEndDate = params.eventSubEndDate;
  let eventSubCurrentPeriodEnd = params.eventSubCurrentPeriodEnd;
  if (eventSubStatus == null) {
    try {
      const { data } = await alunta.subscriptions.get(eventSubUuid);
      eventSubStatus = data.status;
      eventSubEndDate = data.end_date;
      const periodEnd = data.current_period_end;
      eventSubCurrentPeriodEnd =
        typeof periodEnd === "string" ? periodEnd : null;
    } catch (err) {
      eventSubStatus =
        err instanceof Error && /Alunta API 404/.test(err.message)
          ? "cancelled"
          : "active"; // ukendt → antag fakturering, hellere én alarm for meget
    }
  }

  const linkedSubLive = linkedSubUuid
    ? await isLinkedSubStillLive(linkedSubUuid)
    : null;

  if (
    !isPossibleDuplicateEvent({
      linkedSubUuid,
      eventSubUuid,
      eventSubStatus,
      eventSubEndDate,
      eventSubCurrentPeriodEnd,
      linkedSubLive,
    })
  ) {
    console.warn(
      `[Alunta Webhook] Ignoring ${eventType} from non-linked sub ${eventSubUuid} (row ${sub.id} linked to ${linkedSubUuid ?? "none"}, event status ${eventSubStatus}, end_date ${eventSubEndDate ?? "none"}, linked live=${String(linkedSubLive)})`,
    );
    return undefined;
  }

  const reason = formatDuplicateReason({
    source: `Webhook ${eventType}`,
    customerUuid: sub.aluntaCustomerId ?? "ukendt",
    linkedSubUuid,
    foreignSubUuids: [eventSubUuid],
  });
  console.error(`[Alunta Webhook] ${reason}`);
  captureRouteError(new Error(reason), {
    route: "/api/alunta/webhook",
    type: "webhook",
    extra: {
      phase: "duplicate-subscription",
      eventType,
      subscriptionRowId: sub.id,
      linkedSubUuid,
      eventSubUuid,
      linkedSubLive,
    },
  });
  const user = await resolveUserByExternalId(
    sub.organizationId ?? sub.userId,
    sub.userId,
  );
  params.delivery.afterwards.push(() =>
    notifyAdmin("subscription_duplicate", {
      userName: user?.name ?? undefined,
      userEmail: user?.email,
      userId: sub.userId,
      reason,
    }),
  );
  return { needsReview: reason };
}

// ── Event Handlers ──────────────────────────────────────────────────

/**
 * Virksomhed-planen giver enterprise-modulet (aldrig fjernelse). En varig fejl
 * må ikke vælte et køb, men en midlertidig prøves igen: ellers mangler modulet.
 */
async function grantEnterprise(
  orgId: string | null,
  tier: string,
  source: string,
): Promise<void> {
  try {
    if (await grantEnterpriseForTier(db, orgId, tier)) {
      console.warn(
        `[plan-grants] enterprise tildelt org ${orgId} (tier ${tier}, ${source})`,
      );
    }
  } catch (err) {
    if (isTemporaryDatabaseError(err)) throw err;
    console.error(
      `[plan-grants] kunne ikke tildele enterprise til org ${orgId} (tier ${tier}, ${source}):`,
      err,
    );
  }
}

/** Købets egen række i `webhook_events`, se `finishPurchase`. */
const purchaseEventId = (subUuid: string) => `alunta-purchase-${subUuid}`;

const DISCOUNT_UNKNOWN =
  "Kundens rabat kunne ikke bekræftes hos Alunta. Tjek rabatten på abonnementet, og tilføj den i hånden, hvis den mangler.";

/**
 * Det, der kun må ske én gang pr. køb: rabatten hos Alunta og beskeden til
 * admin. Flere events melder samme køb, og hvert kan leveres igen, så købet får
 * sin egen række i `webhook_events`:
 * - `processing`: rabatten er ved at blive sat
 * - `error`: Alunta svarede ikke entydigt på, om den blev sat
 * - `success`: afgjort
 * - `needs_review`: et menneske skal se efter rabatten
 *
 * Aluntas liste viser kun rabatter, der ikke er brugt endnu. Står rabatten der,
 * er den sat. Står den der ikke, er det ikke et bevis for, at den mangler, så
 * den sættes aldrig igen, når udfaldet af et forsøg er ukendt.
 */
async function finishPurchase({
  sub,
  subData,
  data,
  externalId,
  delivery,
}: {
  sub: LocalSubRow;
  subData: NonNullable<AluntaWebhookPayload["data"]["subscription"]>;
  data: AluntaWebhookPayload["data"];
  externalId: string;
  delivery: Delivery;
}): Promise<void> {
  const user = await resolveUserByExternalId(externalId, sub.userId);
  const percent = sub.discountPercent ?? 0;
  const discount = purchaseDiscount(sub, percent, delivery.sentAt);
  const purchaseId = purchaseEventId(subData.uuid);
  const save = (status: string, errorMessage: string | null = null) =>
    withRetries(async () => {
      await db
        .update(webhookEvents)
        .set({ status, errorMessage, processedAt: new Date() })
        .where(eq(webhookEvents.eventId, purchaseId));
    });

  const earlier = await db.query.webhookEvents.findFirst({
    where: eq(webhookEvents.eventId, purchaseId),
    columns: { status: true },
  });
  if (earlier && !isUnfinished(earlier.status)) return;
  // En ny levering uden en række: forsøget kan være gjort, før rækken fandtes.
  const pending =
    !earlier && delivery.retry && percent > 0
      ? await pendingDiscount(subData.uuid, discount)
      : "none";
  // Kun den, der får rækken, må gå videre: to events kan melde samme køb.
  const claimed = earlier
    ? await claimWebhookEvent(db, {
        id: purchaseId,
        type: "purchase",
        source: "alunta",
      })
    : (
        await db
          .insert(webhookEvents)
          .values({
            eventId: purchaseId,
            source: "alunta",
            eventType: "purchase",
            status: percent > 0 ? "processing" : "success",
          })
          .onConflictDoNothing()
          .returning({ id: webhookEvents.id })
      ).length > 0;
  if (!claimed) {
    if (await isWebhookEventFinished(db, purchaseId)) return;
    throw new RedeliverEventError("The purchase is being handled");
  }

  let sure = true;
  if (earlier) {
    try {
      sure = (await pendingDiscount(subData.uuid, discount)) === "ours";
    } catch (err) {
      await save("error");
      throw err;
    }
  } else if (percent > 0) {
    if (pending === "other") sure = false;
    else if (pending === "none") {
      try {
        await alunta.subscriptions.addDiscount(subData.uuid, discount);
      } catch (cause) {
        console.error(
          "[Alunta Webhook] Failed to sync discount to Alunta:",
          cause,
        );
        const status = cause instanceof AluntaApiError ? cause.status : 500;
        // Ved 429 er intet sket, så næste levering begynder forfra. Ellers
        // afviste Alunta rabatten, og et nyt forsøg hjælper ikke.
        if (status === 429 || status >= 500) {
          if (status === 429) {
            await db
              .delete(webhookEvents)
              .where(eq(webhookEvents.eventId, purchaseId));
          } else {
            await save("error");
          }
          throw new RedeliverEventError("The discount was not confirmed", {
            cause,
          });
        }
        sure = false;
      }
    }
  }
  if (!sure) {
    await save(WEBHOOK_STATUS_NEEDS_REVIEW, DISCOUNT_UNKNOWN);
    captureRouteError(new Error(DISCOUNT_UNKNOWN), {
      route: "/api/alunta/webhook",
      type: "webhook",
      extra: { phase: "purchase-discount", subUuid: subData.uuid },
    });
  } else if (earlier || percent > 0) await save("success");

  // Notify admin of new subscription
  delivery.afterwards.push(
    () =>
      void notifyAdmin("subscription_started", {
        userName: user?.name || data.customer?.name || "ukendt",
        userEmail: user?.email || data.customer?.email,
        userId: sub.userId,
        planName: subData.plan?.name || data.plan?.name,
      }),
  );
}

/** Er rabatten på listen vores, en anden, eller er der ingen? */
async function pendingDiscount(
  subUuid: string,
  ours: AluntaDiscountInput,
): Promise<"ours" | "other" | "none"> {
  try {
    const { data } = await alunta.subscriptions.listDiscounts(subUuid);
    if (data.length === 0) return "none";
    return data.some(
      (d) =>
        d.discount_type === ours.discount_type &&
        Number(d.discount_value) === ours.discount_value &&
        d.discount_name === ours.discount_name,
    )
      ? "ours"
      : "other";
  } catch (cause) {
    throw new RedeliverEventError("Alunta discount lookup failed", { cause });
  }
}

/** Founding member, kampagne eller en rabat sat af admin. */
function purchaseDiscount(
  sub: LocalSubRow,
  percent: number,
  paidAt: Date,
): AluntaDiscountInput {
  const isFoundingMember = sub.foundingTier === "founding_member";
  // Kampagnerabatten regnes fra betalingsdagen, så en kunde der betaler
  // sent stadig får alle rabatmånederne.
  const campaign = isFoundingMember ? null : findCampaignCode(sub.promoCode);
  const discountEnd = campaign
    ? campaignDiscountEndForPayment(campaign, paidAt, sub.discountExpiresAt)
    : sub.discountExpiresAt;
  return {
    discount_name: isFoundingMember
      ? `${FOUNDING_MEMBER.label} ${FOUNDING_MEMBER.discountPercent}%`
      : campaign
        ? `${campaign.label} ${percent}%`
        : `Rabat ${percent}%`,
    discount_type: "percent",
    discount_value: percent,
    from_date: copenhagenToday(),
    to_date: discountEnd ? toLocalDateStr(discountEnd) : undefined,
  };
}

/** Planen er højere end den, rækken står på. */
const isHigherPlan = (sub: LocalSubRow, planUuid: string | null): boolean =>
  baseCheckoutRelinkDecision({
    hasUpgradeMetadata: false,
    eventTier: resolveAluntaPlanTier(planUuid),
    rowTier: sub.planTier,
  }) === "relink";

/**
 * Flere events melder samme køb, men admin skal kun have besked én gang. Rækken
 * er kun et mærke. Kan den ikke gemmes, er to beskeder bedre end ingen. Mærket
 * sættes før afsendelsen og fjernes kun, når den fejlede, så det næste event
 * kan prøve igen.
 */
async function sendOncePerPurchase(
  subUuid: string,
  send: () => Promise<boolean>,
): Promise<void> {
  const eventId = `alunta-purchase-review-${subUuid}`;
  let marked = false;
  try {
    const rows = await db
      .insert(webhookEvents)
      .values({
        eventId,
        source: "alunta",
        eventType: "purchase",
        status: "success",
      })
      .onConflictDoNothing()
      .returning({ id: webhookEvents.id });
    if (rows.length === 0) return;
    marked = true;
  } catch (err) {
    console.error("[Alunta Webhook] Failed to mark the purchase:", err);
  }
  const sent = await send();
  if (marked && sent === false) {
    await db.delete(webhookEvents).where(eq(webhookEvents.eventId, eventId));
  }
}

/** En sen besked anvendes ikke. Et menneske afgør, hvad kunden har ret til. */
function reviewNotApplied(
  sub: LocalSubRow,
  subUuid: string,
  what: string,
  { afterwards }: Delivery,
  { purchase = false }: { purchase?: boolean } = {},
): HandlerOutcome {
  const reason = `${what} Kontoen er ikke ændret. Tjek i Alunta, hvad kunden har betalt for. Alunta: ${subUuid}.`;
  const send = () =>
    notifyAdmin("subscription_duplicate", { userId: sub.userId, reason });
  afterwards.push(() =>
    purchase ? sendOncePerPurchase(subUuid, send) : send(),
  );
  return { needsReview: `${reason} Række ${sub.id}.` };
}

/**
 * Et køb, der først behandles ved en ny levering. Er det slut, eller er rækken
 * koblet til et andet løbende abonnement, som købet ikke selv nævner som
 * afløst, anvendes det ikke, og admin får besked: kunden har betalt, og begge
 * kan trække penge.
 */
async function reviewLatePurchase(
  sub: LocalSubRow,
  subData: NonNullable<AluntaWebhookPayload["data"]["subscription"]>,
  planUuid: string | null,
  replacesUuids: string[] | null,
  delivery: Delivery,
): Promise<HandlerOutcome> {
  const review = (why: string) =>
    reviewNotApplied(
      sub,
      subData.uuid,
      `Et betalt køb blev først behandlet ved en ny levering og er ikke anvendt, for ${why}.`,
      delivery,
      { purchase: true },
    );
  if (hasEnded(subData)) return review("det er slut");
  const linked = sub.aluntaSubscriptionId;
  if (
    !linked ||
    isAluntaSeatsPlan(planUuid) ||
    replacesUuids?.includes(linked)
  ) {
    return;
  }
  // Fornyes det koblede ikke, kan en højere plan overtage: checkouten nævner
  // ikke et opsagt abonnement som afløst.
  const higher = isHigherPlan(sub, planUuid);
  // En konto i restance får ingen erstatningsdata med i checkouten.
  if (higher && replacesUuids === null && sub.status === "past_due") return;
  // Er kontoen lukket, er der ingen betalt adgang at beskytte.
  const linkedLive = await isLinkedSubStillLive(linked, {
    countEnding: !higher && sub.status !== "canceled",
  });
  if (linkedLive === null) {
    throw new RedeliverEventError("Linked subscription lookup failed");
  }
  if (linkedLive || (!higher && !isLiveAluntaStatus(subData.status))) {
    return review("kontoen er koblet til et andet abonnement");
  }
}

/**
 * Kundens abonnementer, som de er hos Alunta nu, uden andre organisationers
 * pladser. `unclear` er betalte pladser, der måske er en andens.
 */
async function currentSubscriptions(sub: LocalSubRow): Promise<{
  subs: AluntaSubscription[];
  unclear: AluntaSubscription[];
}> {
  try {
    const addOns = await loadSeatAddOns(db, sub);
    const subs = addOns.all.filter(
      (s) => !isAluntaSeatsPlan(s.plan?.uuid) || addOns.own.includes(s),
    );
    const unclear = [
      ...addOns.unclear.filter((s) => isLiveAluntaStatus(s.status)),
      ...addOns.unclearEnding,
    ].filter((s) => !subs.includes(s));
    return { subs, unclear };
  } catch (cause) {
    throw new RedeliverEventError("Alunta seats lookup failed", { cause });
  }
}

/**
 * Det er uvist, hvis pladserne er. Et menneske afgør, om de skal tælle med. Er
 * der ingen, er der intet at melde.
 */
function reviewUnclearSeats(
  sub: LocalSubRow,
  purchaseUuid: string,
  unsure: AluntaSubscription[],
  what: string,
  { afterwards }: Delivery,
): HandlerOutcome {
  if (unsure.length === 0) return;
  const seatUuids = unsure.map((s) => s.uuid);
  const note = `Ekstra pladser hos Alunta er måske en anden organisations. ${what} Tjek, hvad kunden har betalt for, og om afløste pladser er opsagt.`;
  afterwards.push(() =>
    sendOncePerPurchase(purchaseUuid, () =>
      alarmSeatAddOns(sub, note, seatUuids),
    ),
  );
  return { needsReview: `${note} Alunta: ${seatUuids.join(", ")}.` };
}

/**
 * Pladserne i alt ved en ny levering, talt hos Alunta: beskeden kan være ældre
 * end et andet køb. Har et nyere pladskøb afløst dens pladser, ændres intet.
 * Har en plan, kan den være købt, før pladserne blev talt. Mangler der betalte
 * pladser, afgør et menneske det. Er det uvist, hvis andre pladser er, tælles
 * kundens egne, og antallet sænkes ikke. Uden `count` skrives intet.
 */
async function seatCountNow(
  sub: LocalSubRow,
  tier: string,
  seatUuid: string,
  delivery: Delivery,
): Promise<{ count?: number; review?: HandlerOutcome }> {
  const { subs, unclear } = await currentSubscriptions(sub);
  const replaced = replacedBy(subs, seatUuid);
  if (replaced === "seats") return {};
  // Dem, et af kundens egne køb har afløst, tælles aldrig.
  const unsure = unclear.filter((s) => replacedBy(subs, s.uuid) !== "seats");
  const review = (what: string) =>
    reviewUnclearSeats(sub, seatUuid, unsure, what, delivery);
  if (unsure.some((s) => s.uuid === seatUuid)) {
    return { review: review("Antallet er ikke ændret.") };
  }
  if (replaced === "plan") {
    const seats = subs.find((s) => s.uuid === seatUuid);
    const paid =
      includedSeatsForTier(seatsPlanTier(seats?.plan?.uuid) ?? tier) +
      paidSeatTotal(subs, { beforePlan: true });
    const has = sub.seatCount ?? 0;
    if (has >= paid) return { review: review("Antallet er ikke ændret.") };
    const note = `Et betalt køb af ekstra pladser blev først behandlet, efter at en ny plan havde afløst dem. Kunden har betalt for ${paid} pladser i alt frem til slutdatoen, men har ${has}. Antallet er ikke ændret.`;
    delivery.afterwards.push(() => alarmSeatAddOns(sub, note, [seatUuid]));
    return { review: { needsReview: `${note} Alunta: ${seatUuid}.` } };
  }
  const plan = subs.find((s) => s.uuid === sub.aluntaSubscriptionId);
  const counted = expectedSeatsForSubscription({
    tier,
    baseMetaSeatCount: toPositiveInt(plan?.metadata?.seat_count),
    liveSeatsQuantities: [paidSeatTotal(subs)],
  });
  if (unsure.length === 0) return { count: counted };
  return {
    count: Math.max(sub.seatCount ?? 0, counted),
    review: review("Kun kontoens egne er talt med."),
  };
}

/**
 * Pladserne i alt, når Alunta fortæller om ét tilkøb: der kan løbe flere, og
 * dem betaler kunden også for. Afløste pladser, der stadig løber, tælles med som
 * i den daglige afstemning. Er beskedens egne afløst, skrives intet antal.
 * Kan ejeren af nogle af dem ikke ses, eller mangler beskedens egne på listen,
 * sænkes antallet ikke.
 */
async function seatCountWithOthers(
  sub: LocalSubRow,
  tier: string,
  seatUuid: string,
  announced: number,
): Promise<number | undefined> {
  const { subs, unclear } = await currentSubscriptions(sub);
  if (replacedBy(subs, seatUuid) === "seats") return undefined;
  const plan = subs.find((s) => s.uuid === sub.aluntaSubscriptionId);
  const counted = expectedSeatsForSubscription({
    tier,
    baseMetaSeatCount: toPositiveInt(plan?.metadata?.seat_count),
    liveSeatsQuantities: [paidExtraSeats(subs)],
  });
  return unclear.length === 0 && subs.some((s) => s.uuid === seatUuid)
    ? counted
    : Math.max(sub.seatCount ?? 0, announced, counted);
}

async function handleCheckoutCompleted(
  data: AluntaWebhookPayload["data"],
  delivery: Delivery,
): Promise<HandlerOutcome> {
  const subData = data.subscription;
  const externalId = data.external_customer_id;
  const customerData = data.customer;

  if (!subData?.uuid) {
    console.error(
      "[Alunta Webhook] Missing subscription.uuid in checkout event",
    );
    return;
  }

  if (!externalId) {
    // Fremmed sub startet direkte i Alunta (uden vores checkout) — kan kun
    // kobles til en kunde via customer.uuid. Aldrig link/mutér herfra.
    const customerUuid = eventCustomerUuid(data);
    const byCustomer = customerUuid
      ? await findSubscriptionByCustomerUuid(customerUuid)
      : undefined;
    if (!byCustomer) {
      console.error(
        `[Alunta Webhook] Missing external_customer_id in checkout event and no row matches customer ${customerUuid ?? "n/a"} (sub ${subData.uuid})`,
      );
      return;
    }
    if (byCustomer.aluntaSubscriptionId === subData.uuid) {
      console.warn(
        `[Alunta Webhook] Event without external_customer_id for already-linked sub ${subData.uuid} — nothing to do`,
      );
      return;
    }
    return reviewForeignSubEvent({
      sub: byCustomer,
      eventSubUuid: subData.uuid,
      eventSubStatus: subData.status,
      eventSubEndDate: subData.end_date,
      eventSubCurrentPeriodEnd: subData.current_period_end,
      eventType: "checkout/subscription.started",
      delivery,
    });
  }

  // external_customer_id may be an orgId (new flow) or userId (legacy flow)
  const sub = await findSubscriptionByExternalId(externalId);
  if (!sub) {
    console.error(
      `[Alunta Webhook] No subscription found for external_customer_id ${externalId}`,
    );
    return;
  }
  if (isStoreManaged(sub)) {
    return storeManagedReview(
      sub,
      "checkout/subscription.started",
      subData.uuid,
    );
  }

  // Ensure subscription has organizationId (backfill for pre-migration records)
  let orgId = sub.organizationId;
  if (!orgId) {
    orgId = await resolveUserOrgId(sub.userId);
  }

  const endingSeats =
    parseReplacesUuids(subData.metadata?.[ENDING_SEATS_KEY]) ?? [];

  // If already linked to this Alunta subscription, skip the DB write — men
  // kør stadig erstat-og-annullér for replacement-markerede events: et replay
  // efter et crash mellem DB-skrivning og annullering må ikke efterlade de
  // erstattede subscriptions kørende (#424). Idempotent — allerede
  // annullerede UUID'er springes over.
  if (sub.aluntaSubscriptionId === subData.uuid) {
    console.warn(
      `[Alunta Webhook] Subscription already linked for external_customer_id ${externalId}`,
    );
    const linkedReplaces = parseReplacesUuids(
      subData.metadata?.replaces_subscription_uuids,
    );
    const linkedPlanUuid = subData.plan?.uuid || data.plan?.uuid || null;
    const linkedTier = resolveAluntaPlanTier(linkedPlanUuid);
    const running = !hasEnded(subData);
    // Koblingen kan være det eneste, et afbrudt forsøg nåede. Er købet gjort
    // færdigt, kan et lavere abonnement være nyere og røres ikke.
    const unfinishedUpgrade =
      delivery.retry &&
      running &&
      !isAluntaSeatsPlan(linkedPlanUuid) &&
      (linkedTier === "team" || linkedTier === "business") &&
      !(await isWebhookEventFinished(db, purchaseEventId(subData.uuid)));
    if (
      linkedReplaces !== null ||
      subData.metadata?.upgrade_from ||
      unfinishedUpgrade
    ) {
      await cancelReplacedSubscriptions(
        externalId,
        subData.uuid,
        isAluntaSeatsPlan(linkedPlanUuid)
          ? { kind: "seats", replacesUuids: linkedReplaces }
          : {
              kind: "upgrade",
              newTier: linkedTier,
              replacesUuids: linkedReplaces,
              endingSeats,
            },
        delivery,
      );
    }
    if (!delivery.retry || !running) return;
    await grantEnterprise(orgId, linkedTier, "alunta.checkout_completed");
    await finishPurchase({ sub, subData, data, externalId, delivery });
    return;
  }

  const aluntaStatus = isUnderCancellation(subData)
    ? endingStatus(subData, sub)
    : mapAluntaStatus(subData.status || "active");

  // Keep trial status if our local subscription is trialing and Alunta says active
  // This means the user added payment during trial — don't end their trial early
  const keepTrial = sub.status === "trialing" && sub.trialEndsAt > new Date();

  // Sync trial end date from Alunta if present
  const aluntaTrialEnd =
    subData.trial?.is_active && subData.trial.end_date
      ? new Date(subData.trial.end_date)
      : undefined;

  // Sync billingCycle from Alunta — protects against mo→yearly upgrades
  // done in the Alunta portal that would otherwise never hit our DB.
  const detectedCycle = guessBillingCycle(subData);

  // Resolve plan tier from Alunta plan UUID, and seats from the purchased
  // quantity (don't downgrade existing seats if Alunta sends none).
  const planUuid = subData.plan?.uuid || data.plan?.uuid || null;
  const { planTier } = resolvePlanTier(planUuid);

  // De konkrete sub-UUID'er denne checkout erstatter (udpeget på
  // checkout-tidspunktet, #424) — null når metadataen mangler.
  const replacesUuids = parseReplacesUuids(
    subData.metadata?.replaces_subscription_uuids,
  );

  // Seats-add-on checkout ved siden af en allerede linket BASE-sub (#420):
  // rækken er kanonisk linket til basen, så et seats-køb må KUN justere
  // pladstallet — aldrig re-pointe link/tier/cyklus/status til add-on'en
  // (samme regel som handleSubscriptionUpdated). Derefter annulleres kundens
  // GAMLE seats-subscriptions (erstat-og-annullér — Alunta kan ikke ændre
  // quantity på en eksisterende subscription).
  const isSeatsCheckout = isAluntaSeatsPlan(planUuid);
  const checkoutLinkedToDifferentSub =
    !!sub.aluntaSubscriptionId && sub.aluntaSubscriptionId !== subData.uuid;
  if (delivery.retry && (checkoutLinkedToDifferentSub || hasEnded(subData))) {
    // Et andet event om købet har gjort det færdigt, og kontoen er skiftet siden.
    if (await isWebhookEventFinished(db, purchaseEventId(subData.uuid))) return;
    const review = await reviewLatePurchase(
      sub,
      subData,
      planUuid,
      replacesUuids,
      delivery,
    );
    if (review) return review;
  }
  if (isSeatsCheckout && checkoutLinkedToDifferentSub) {
    // Basens tier styrer inkluderede pladser; fald kun tilbage til
    // seats-planens tier hvis rækken (usædvanligt) mangler en.
    const seatTier = sub.planTier ?? planTier;
    const seatsNow = delivery.retry
      ? await seatCountNow(sub, seatTier, subData.uuid, delivery)
      : null;
    if (seatsNow && seatsNow.count === undefined) return seatsNow.review;
    const addonSeatCount =
      seatsNow?.count ??
      effectiveSeatCount(subData, planUuid, seatTier, sub.seatCount);
    await writeSubscription(sub, delivery, {
      seatCount: addonSeatCount,
      maxSeats: addonSeatCount,
    });
    console.warn(
      `[Alunta Webhook] Seats add-on activated for ${externalId}: sub ${subData.uuid}, total seats ${addonSeatCount} (base link kept: ${sub.aluntaSubscriptionId})`,
    );
    await cancelReplacedSubscriptions(
      externalId,
      subData.uuid,
      { kind: "seats", replacesUuids },
      delivery,
    );
    // Købet blev startet, før planen blev opsagt: pladserne fornyes nu bag en
    // plan, der slutter (#1683). Kun besked; kunden har lige betalt for dem.
    if (sub.cancelAtPeriodEnd || sub.status === "canceled") {
      return reviewSeatsWithoutPlan(sub, [subData.uuid], delivery);
    }
    return seatsNow?.review;
  }

  // BASE-checkout-event fra en ANDEN sub end den rækken er linket til (#424
  // fund 7): re-point kun ved legitime opgraderinger (vores egne
  // upgrade-metadata, eller højere tier). En gammel, ikke-annulleret sub der
  // "vågner" må aldrig nedgradere rækken — men er rækkens linkede sub død og
  // event-subben live, adopteres den (selvheling, fund 8: portal-/support-
  // erstattede subs skal stadig kunne overtage rækken).
  if (!isSeatsCheckout && checkoutLinkedToDifferentSub) {
    const hasUpgradeMetadata =
      !!subData.metadata?.upgrade_from || replacesUuids !== null;
    const decision = baseCheckoutRelinkDecision({
      hasUpgradeMetadata,
      eventTier: planTier,
      rowTier: sub.planTier,
    });
    if (decision === "verify-adoption") {
      const linkedLive = await isLinkedSubStillLive(
        sub.aluntaSubscriptionId as string,
      );
      const eventLive = isLiveAluntaStatus(subData.status);
      if (linkedLive !== false || !eventLive) {
        console.warn(
          `[Alunta Webhook] Ignoring base checkout event from non-linked sub ${subData.uuid} (row linked to ${sub.aluntaSubscriptionId}, linked live=${String(linkedLive)}, event live=${eventLive})`,
        );
        return;
      }
      console.warn(
        `[Alunta Webhook] Adopting sub ${subData.uuid} — linked sub ${sub.aluntaSubscriptionId} is no longer live`,
      );
    }
  }

  // Seats add-on plans count extra seats only (total = included + qty); base
  // plans carry the total. Fallback to existing seats clamps to the tier.
  // Base-checkoutens metadata.seat_count er et frossent øjebliksbillede og må
  // aldrig sænke pladser som et seats-add-on-køb har hævet (#424 fund 3) —
  // deraf max mod rækkens nuværende.
  let seatCount = resolveBaseEventSeatCount(
    planTier,
    effectiveSeatCount(subData, planUuid, planTier, sub.seatCount),
    sub.seatCount,
  );
  // Et sent køb af en plan kender ikke pladser, der er købt imens. Dem, planen
  // har afløst, er med i dens eget antal.
  let review: HandlerOutcome;
  if (
    delivery.retry &&
    !isSeatsCheckout &&
    (planTier === "team" || planTier === "business")
  ) {
    const { subs, unclear } = await currentSubscriptions(sub);
    const kept = subs.filter((s) => replacedBy(subs, s.uuid) === null);
    const counted = expectedSeatsForSubscription({
      tier: planTier,
      baseMetaSeatCount: null,
      liveSeatsQuantities: [paidExtraSeats(kept)],
    });
    seatCount = Math.max(seatCount, counted);
    const unsure = unclear.filter((s) => replacedBy(subs, s.uuid) === null);
    review = reviewUnclearSeats(
      sub,
      subData.uuid,
      unsure,
      "Den nye plan er anvendt, og de er ikke talt med.",
      delivery,
    );
  }

  await writeSubscription(sub, delivery, {
    aluntaSubscriptionId: subData.uuid,
    aluntaCustomerId: customerData?.uuid || null,
    aluntaPlanId: planUuid,
    billingCycle: detectedCycle,
    status: keepTrial ? "trialing" : aluntaStatus,
    isTrial: keepTrial ? true : aluntaStatus === "trialing",
    // Preserve any known period when Alunta omits dates (parity with the
    // update handler) — don't wipe it to null.
    currentPeriodStart: subData.start_date
      ? new Date(subData.start_date)
      : undefined,
    currentPeriodEnd: subData.end_date ? new Date(subData.end_date) : undefined,
    ...(aluntaTrialEnd ? { trialEndsAt: aluntaTrialEnd } : {}),
    // Backfill organizationId for pre-migration subscriptions
    ...(orgId && !sub.organizationId ? { organizationId: orgId } : {}),
    planTier,
    seatCount,
    maxSeats: seatCount,
    pastDueSince: null,
    // Ny base-sub: en tidligere opsigelse hører til den gamle (#1298)
    ...(aluntaStatus === "canceled" ? {} : CLEARED_CANCELLATION),
    ...(runsUntil(subData)
      ? { cancelAtPeriodEnd: true, canceledAt: new Date() }
      : {}),
  });

  // Erstat-og-annullér (#420):
  // - Seats-checkout der landede her (rækken var endnu ikke linket til en
  //   base): annullér kundens gamle seats-subscriptions.
  // - Base-checkout på team/business: en tier-opgradering efterlader gamle
  //   base-subs på lavere tier (og team-seats ved team→business) — annullér
  //   dem. Idempotent og ufarlig for førstegangskøb (ingen gamle subs at
  //   finde). Solo-basen kan aldrig være en opgradering.
  if (isSeatsCheckout) {
    await cancelReplacedSubscriptions(
      externalId,
      subData.uuid,
      { kind: "seats", replacesUuids },
      delivery,
    );
  } else if (planTier === "team" || planTier === "business") {
    await cancelReplacedSubscriptions(
      externalId,
      subData.uuid,
      { kind: "upgrade", newTier: planTier, replacesUuids, endingSeats },
      delivery,
    );
  }

  console.warn(
    `[Alunta Webhook] Checkout completed for external_customer_id ${externalId}, sub ${subData.uuid}, status kept as ${keepTrial ? "trialing" : aluntaStatus}`,
  );

  await grantEnterprise(orgId, planTier, "alunta.checkout_completed");
  await finishPurchase({ sub, subData, data, externalId, delivery });
  return review;
}

async function handleSubscriptionUpdated(
  data: AluntaWebhookPayload["data"],
  delivery: Delivery,
  { resumed }: { resumed: boolean },
): Promise<HandlerOutcome> {
  const subData = data.subscription;
  const subUuid = subData?.uuid;
  if (!subUuid) return;

  // Try to find by Alunta subscription ID first
  let sub = await db.query.subscriptions.findFirst({
    where: eq(subscriptions.aluntaSubscriptionId, subUuid),
  });

  // Fallback: find by external_customer_id (may be orgId or userId)
  if (!sub && data.external_customer_id) {
    sub = await findSubscriptionByExternalId(data.external_customer_id);
  }

  // Fallback uden external_customer_id: fremmed sub på en kendt Alunta-kunde
  // → kun dobbelt-abonnement-vagt, ingen mutation.
  if (!sub && !data.external_customer_id) {
    const customerUuid = eventCustomerUuid(data);
    const byCustomer = customerUuid
      ? await findSubscriptionByCustomerUuid(customerUuid)
      : undefined;
    if (byCustomer) {
      return reviewForeignSubEvent({
        sub: byCustomer,
        eventSubUuid: subUuid,
        eventSubStatus: subData.status,
        eventSubEndDate: subData.end_date,
        eventSubCurrentPeriodEnd: subData.current_period_end,
        eventType: "subscription.updated",
        delivery,
      });
    }
  }

  if (!sub) {
    console.warn(
      `[Alunta Webhook] No local subscription for ${subUuid}, skipping update`,
    );
    return;
  }
  if (isStoreManaged(sub)) {
    return storeManagedReview(sub, "subscription.updated", subUuid);
  }

  // En forsinket opdatering må ikke åbne en række, der er lukket.
  const alreadyClosed =
    sub.status === "canceled" && sub.aluntaSubscriptionId === subUuid;
  const newStatus = isUnderCancellation(subData)
    ? alreadyClosed
      ? "canceled"
      : endingStatus(subData, sub)
    : mapAluntaStatus(subData.status || "active");

  // Sync trial end date from Alunta if present
  const trialUpdate: { trialEndsAt?: Date; isTrial?: boolean } = {};
  if (subData.trial) {
    if (subData.trial.is_active && subData.trial.end_date) {
      trialUpdate.trialEndsAt = new Date(subData.trial.end_date);
      trialUpdate.isTrial = true;
    } else if (!subData.trial.is_active) {
      trialUpdate.isTrial = false;
    }
  }

  // Keep billingCycle in sync with Alunta — catches plan upgrades/downgrades
  // (monthly → yearly or vice versa) that happen in the Alunta portal.
  const detectedCycle = guessBillingCycle(subData);

  // Resolve plan tier + seats — picks up upgrades/downgrades + seat changes
  // made via the Alunta portal.
  const updatedPlanUuid = subData.plan?.uuid || null;
  const { planTier: updatedPlanTier } = resolvePlanTier(updatedPlanUuid);
  // Seats add-on plans count extra seats only (total = included + qty); base
  // plans carry the total. Fallback to existing seats clamps to the tier.
  const updatedSeatCount = effectiveSeatCount(
    subData,
    updatedPlanUuid,
    updatedPlanTier,
    sub.seatCount,
  );
  // BASE-events: den frosne checkout-metadata.seat_count må aldrig sænke
  // pladser som et senere seats-add-on-køb har hævet (#424 fund 3). Seats-
  // events er derimod autoritative for antallet (køb NED skal slå igennem).
  const guardedSeatCount = isAluntaSeatsPlan(subData.plan?.uuid ?? null)
    ? updatedSeatCount
    : resolveBaseEventSeatCount(
        updatedPlanTier,
        updatedSeatCount,
        sub.seatCount,
      );

  // A Team customer holds TWO Alunta subs (flat_rate base + seats add-on) but
  // we keep ONE DB row canonically linked to the BASE sub. An event from the
  // seats add-on must only adjust the seat count — it must NOT re-point the
  // link/tier/cycle/period/status to the add-on, or a later base
  // cancellation/renewal would no longer match this row. Only take over the
  // canonical fields when this IS the linked sub, or the row isn't linked yet.
  const isSeatsEvent = isAluntaSeatsPlan(updatedPlanUuid);
  const linkedToDifferentSub =
    !!sub.aluntaSubscriptionId && sub.aluntaSubscriptionId !== subUuid;
  const seatsAddonOnly = isSeatsEvent && linkedToDifferentSub;

  // Update-event fra en ANDEN base-sub end den rækken er linket til: normalt
  // ignorér — efter en tier-opgradering (erstat-og-annullér, #420) sender den
  // gamle, erstattede base-sub stadig events, og de må ikke re-pointe rækken
  // tilbage og nedgradere tier/pladser. MEN (selvheling, #424 fund 8): er
  // rækkens linkede sub død og event-subben live, adopteres event-subben i
  // stedet (portal-/support-erstattede subs skal kunne overtage rækken).
  if (linkedToDifferentSub && !isSeatsEvent) {
    const linkedLive = await isLinkedSubStillLive(
      sub.aluntaSubscriptionId as string,
    );
    const eventLive = isLiveAluntaStatus(subData.status);
    if (linkedLive !== false || !eventLive) {
      console.warn(
        `[Alunta Webhook] Ignoring update from non-linked sub ${subUuid} (row linked to ${sub.aluntaSubscriptionId}, linked live=${String(linkedLive)}, event live=${eventLive})`,
      );
      return;
    }
    // Det koblede er opsagt, men kan være betalt lidt endnu. Skiftede en sen
    // besked til en plan, der ikke er højere, gik den betalte tid tabt.
    if (
      delivery.retry &&
      sub.status !== "canceled" &&
      !isHigherPlan(sub, updatedPlanUuid) &&
      (await isLinkedSubStillLive(sub.aluntaSubscriptionId as string, {
        countEnding: true,
      })) !== false
    ) {
      return reviewNotApplied(
        sub,
        subUuid,
        "Et andet abonnement løber, mens kontoens eget er opsagt og stadig betalt.",
        delivery,
      );
    }
    console.warn(
      `[Alunta Webhook] Adopting sub ${subUuid} via update event — linked sub ${sub.aluntaSubscriptionId} is no longer live`,
    );
  }

  // En ny levering fjerner ikke en restance: Aluntas status siger intet om
  // betaling, og en betaling har sin egen besked.
  const keepArrears =
    delivery.retry &&
    sub.status === "past_due" &&
    newStatus === "active" &&
    (seatsAddonOnly || !linkedToDifferentSub);

  let review: HandlerOutcome;
  if (seatsAddonOnly) {
    // Et opsagt eller sluttet tilkøb ændrer ikke antallet: det kan være
    // erstattet, og `subscription.ended` sænker antallet til tiden.
    if (isUnderCancellation(subData) || hasEnded(subData)) return;
    const tier = sub.planTier ?? updatedPlanTier;
    const seatsNow = delivery.retry
      ? await seatCountNow(sub, tier, subUuid, delivery)
      : null;
    if (seatsNow && seatsNow.count === undefined) return seatsNow.review;
    const addonSeatCount = seatsNow
      ? seatsNow.count
      : await seatCountWithOthers(sub, tier, subUuid, updatedSeatCount);
    review = seatsNow?.review;
    await writeSubscription(sub, delivery, {
      seatCount: addonSeatCount,
      maxSeats: addonSeatCount,
      pastDueSince:
        !keepArrears && (newStatus === "active" || newStatus === "trialing")
          ? null
          : undefined,
    });
  } else {
    // Nyt link eller genoptaget abonnement: opsigelsen gælder ikke længere.
    // En almindelig opdatering af en opsagt, løbende sub rører den ikke.
    const reactivated =
      newStatus !== "canceled" &&
      !runsUntil(subData) &&
      (resumed ||
        sub.status === "canceled" ||
        sub.aluntaSubscriptionId !== subUuid);
    if (!reactivated && sub.cancelAtPeriodEnd && runsWithoutEnd(subData)) {
      sub = {
        ...sub,
        updatedAt: await clearStaleCancellation(sub, subUuid),
      };
    }
    await writeSubscription(sub, delivery, {
      ...(reactivated ? CLEARED_CANCELLATION : {}),
      ...(runsUntil(subData)
        ? {
            cancelAtPeriodEnd: true,
            canceledAt: sub.canceledAt ?? new Date(),
          }
        : {}),
      status: keepArrears ? undefined : newStatus,
      isTrial: trialUpdate.isTrial ?? subData.status === "trialing",
      aluntaSubscriptionId: subUuid,
      aluntaPlanId: updatedPlanUuid || undefined,
      billingCycle: detectedCycle,
      currentPeriodStart: subData.start_date
        ? new Date(subData.start_date)
        : undefined,
      currentPeriodEnd: subData.end_date
        ? new Date(subData.end_date)
        : undefined,
      ...(trialUpdate.trialEndsAt
        ? { trialEndsAt: trialUpdate.trialEndsAt }
        : {}),
      planTier: updatedPlanTier,
      seatCount: guardedSeatCount,
      maxSeats: guardedSeatCount,
      pastDueSince:
        !keepArrears && (newStatus === "active" || newStatus === "trialing")
          ? null
          : undefined,
    });

    // Opgradering til Virksomhed via portalen giver enterprise-modulet.
    if (updatedPlanTier === "business") {
      await grantEnterprise(
        sub.organizationId ?? (await resolveUserOrgId(sub.userId)),
        updatedPlanTier,
        "alunta.subscription_updated",
      );
    }
  }

  console.warn(
    `[Alunta Webhook] Subscription updated: ${subUuid} → ${subData.status}${seatsAddonOnly ? " (seats add-on only)" : ""}${subData.trial?.is_active ? ` (trial ends ${subData.trial.end_date})` : ""}`,
  );
  return review;
}

/**
 * Rækken står som opsagt, men Alunta melder abonnementet løbende uden
 * slutdato. Eventet kan være sendt før en ny opsigelse, så flaget ryddes kun,
 * når Alunta siger det samme nu, og rækken ikke er ændret siden læsningen: en
 * opsigelse i appen skriver sin egen `updatedAt`. Fejler opslaget, bliver
 * flaget stående til næste event; alunta-duplicate-subs tæller det. Returnerer
 * den `updatedAt`, rækken har, hvis ingen andre har ændret den.
 */
async function clearStaleCancellation(
  sub: { id: string; updatedAt: Date },
  subUuid: string,
): Promise<Date> {
  try {
    if (!runsWithoutEnd(await currentAluntaSubscription(subUuid))) {
      return sub.updatedAt;
    }
  } catch (err) {
    console.warn(
      `[Alunta Webhook] Keeping cancellation flag on ${subUuid}, lookup failed:`,
      err,
    );
    return sub.updatedAt;
  }
  const updatedAt = new Date();
  await db
    .update(subscriptions)
    .set({ ...CLEARED_CANCELLATION, updatedAt })
    .where(unchangedSinceRead(sub));
  return updatedAt;
}

async function handleSubscriptionCancelled(
  data: AluntaWebhookPayload["data"],
  delivery: Delivery,
  { ended: endedEvent }: { ended: boolean },
): Promise<HandlerOutcome> {
  const subUuid = data.subscription?.uuid;
  if (!data.subscription || !subUuid) return;
  if (delivery.retry && data.subscription.status === "active") {
    console.warn(
      `[Alunta Webhook] Late cancellation of ${subUuid} skipped, it runs again`,
    );
    return;
  }
  // Opsagt igen med en ny slutdato imens: adgangen er betalt til da.
  const ended =
    endedEvent && !(delivery.retry && futureEndDate(data.subscription));

  let sub = await db.query.subscriptions.findFirst({
    where: eq(subscriptions.aluntaSubscriptionId, subUuid),
  });
  // Fallback via external_customer_id (parity with the update/payment_failed
  // handlers) — a seats-add-on cancellation carries the add-on's UUID, which
  // isn't the base UUID the row is linked to.
  if (!sub && data.external_customer_id) {
    sub = await findSubscriptionByExternalId(data.external_customer_id);
  }
  if (!sub) return;
  // Et gammelt web-abonnement der udløber, må ikke opsige butiksabonnementet.
  if (isStoreManaged(sub)) {
    return storeManagedReview(sub, "subscription.cancelled", subUuid);
  }

  // Cancelling ONLY the seats add-on (the base subscription still lives) is a
  // seat reduction, NOT a full cancellation — drop back to the tier's included
  // seats and keep the subscription active.
  const cancelledPlanUuid =
    data.subscription?.plan?.uuid || data.plan?.uuid || null;
  const linkedToDifferentSub =
    !!sub.aluntaSubscriptionId && sub.aluntaSubscriptionId !== subUuid;
  if (isAluntaSeatsPlan(cancelledPlanUuid) && linkedToDifferentSub) {
    // Opsagt, men betalt til og med end_date: pladserne bliver, til Alunta
    // sender subscription.ended (#1679).
    if (
      !ended &&
      data.subscription?.end_reason !== "payment_failure" &&
      futureEndDate(data.subscription)
    ) {
      console.warn(
        `[Alunta Webhook] Seats add-on ${subUuid} cancelled, seats kept until its end date`,
      );
      // Er planen allerede slut, kan pladserne bruges på Gratis til datoen.
      if (sub.status === "canceled") await trySyncPaidSeatsOnFree(db, sub);
      return;
    }
    // Erstat-og-annullér (#420): når et seats-køb erstattes af et nyt antal,
    // annullerer webhooken den GAMLE seats-sub — og dette event er så blot
    // ekkoet af den annullering. Har kunden stadig en anden live seats-sub
    // (den nye), må vi IKKE reducere pladstallet; det ville klippe det netop
    // købte antal væk. Og reduceres der, er gulvet base-subbens
    // metadata.seat_count (kapacitet båret med fra fx en tier-opgradering,
    // #424 fund 1/3) — aldrig blindt de inkluderede pladser.
    const externalId =
      data.external_customer_id || sub.organizationId || sub.userId;
    const tier = sub.planTier ?? "solo";
    let otherSubs: AluntaSubscription[];
    let endedSub = data.subscription as AluntaSubscription;
    let baseMetaSeatCount: number | null = null;
    try {
      // Også tilkøb oprettet manuelt i Alunta, som kun kunden kan findes på.
      const aluntaSubs = await alunta.subscriptions.listAllForCustomer(
        [externalId, sub.organizationId, sub.userId],
        sub.aluntaCustomerId,
      );
      otherSubs = aluntaSubs.filter((s) => s.uuid !== subUuid);
      endedSub = aluntaSubs.find((s) => s.uuid === subUuid) ?? endedSub;
      if (sub.aluntaSubscriptionId) {
        const baseSub =
          aluntaSubs.find((s) => s.uuid === sub.aluntaSubscriptionId) ??
          (await alunta.subscriptions.get(sub.aluntaSubscriptionId)).data;
        baseMetaSeatCount = toPositiveInt(baseSub?.metadata?.seat_count);
      }
    } catch (err) {
      // Sikker fallback (#424 fund 5): kan vi ikke afgøre situationen,
      // BEHOLDES nuværende pladser (et gæt kunne fjerne betalte pladser) —
      // og der alarmeres højt i stedet for at kaste.
      const message = `Seats-annullering ${subUuid}: kunne ikke verificere overlevende seats-subs/basens kapacitet, så nuværende pladstal beholdes (${sub.seatCount}). Kør seat-reconciliation eller replay eventet.`;
      console.error(`[Alunta Webhook] ${message}`, err);
      captureRouteError(err, {
        route: "/api/alunta/webhook",
        type: "webhook",
        extra: { phase: "seats-cancellation", subUuid, externalId, message },
      });
      return;
    }
    const survivingSeatsSubs = findObsoleteSeatsSubs(subUuid, otherSubs);
    if (survivingSeatsSubs.length > 0) {
      console.warn(
        `[Alunta Webhook] Seats add-on ${subUuid} cancelled but replacement seats sub(s) [${survivingSeatsSubs.map((s) => s.uuid).join(",")}] are live — keeping seat count`,
      );
      return;
    }

    // Andre opsagte pladser tæller med, til deres egen betalte periode er slut.
    const reducedSeats = expectedSeatsForSubscription({
      tier,
      baseMetaSeatCount,
      liveSeatsQuantities: [
        paidExtraSeats([
          ...otherSubs,
          // Selv tæller det ikke længere, men det, det erstattede, må heller
          // ikke tælle igen.
          { ...endedSub, status: "cancelled", end_date: null },
        ]),
      ],
    });
    await writeSubscription(sub, delivery, {
      seatCount: reducedSeats,
      maxSeats: reducedSeats,
    });
    console.warn(
      `[Alunta Webhook] Seats add-on cancelled for user ${sub.userId} — seats reduced to ${reducedSeats} (base metadata floor ${baseMetaSeatCount ?? "n/a"}), subscription kept active`,
    );
    // Slutter de før tid, bortfalder retten på Gratis med det samme.
    if (sub.status === "canceled") await trySyncPaidSeatsOnFree(db, sub);
    return;
  }

  // Annullering af en ANDEN base-sub end den rækken er linket til: normalt
  // den gamle, erstattede base fra en tier-opgradering (#420) — kundens nye
  // base lever videre, så rækken må ikke markeres som opsagt. MEN
  // (selvheling, #424 fund 8): er den linkede sub OGSÅ død, var dette
  // kundens sidste sub — så skal rækken reelt deaktiveres.
  if (linkedToDifferentSub) {
    const linkedLive = await isLinkedSubStillLive(
      sub.aluntaSubscriptionId as string,
      { countEnding: true },
    );
    if (linkedLive !== false) {
      console.warn(
        `[Alunta Webhook] Ignoring cancellation of non-linked sub ${subUuid} (row is linked to ${sub.aluntaSubscriptionId}, linked live=${String(linkedLive)})`,
      );
      return;
    }
    console.warn(
      `[Alunta Webhook] Linked sub ${sub.aluntaSubscriptionId} is also dead — processing cancellation of ${subUuid} as the customer's last live sub`,
    );
  }

  // Opsagt, men betalt til og med end_date: adgangen bliver, til Alunta
  // sender subscription.ended. Er seneste faktura ubetalt, er der ingen betalt
  // adgang at beholde, og kontoen går til Gratis med det samme.
  const paidUntil =
    ended || data.subscription?.end_reason === "payment_failure"
      ? null
      : futureEndDate(data.subscription);
  if (paidUntil && isLiveAluntaStatus(sub.status)) {
    await writeSubscription(sub, delivery, {
      cancelAtPeriodEnd: true,
      canceledAt: sub.cancelAtPeriodEnd
        ? (sub.canceledAt ?? new Date())
        : new Date(),
      currentPeriodEnd: paidUntil,
    });
    console.warn(
      `[Alunta Webhook] Subscription ${subUuid} cancelled, access kept until ${paidUntil.toISOString()}`,
    );
    await notifyCancellation(sub.userId, delivery);
    return reviewSeatsLeftBehind(sub, delivery);
  }

  await writeSubscription(sub, delivery, {
    status: "canceled",
    // Alunta melder samme opsigelse flere gange (cancelled, ended og
    // gentagelser): dagen, kunden sagde op, må ikke flytte sig (#1298).
    canceledAt:
      sub.status === "canceled" || sub.cancelAtPeriodEnd
        ? (sub.canceledAt ?? new Date())
        : new Date(),
    pastDueSince: null,
  });

  console.warn(
    `[Alunta Webhook] Subscription cancelled for user ${sub.userId}`,
  );

  // Slutter en opsigelse, der allerede er meldt, er den ikke ny.
  if (!ended || !(sub.cancelAtPeriodEnd || sub.status === "canceled")) {
    await notifyCancellation(sub.userId, delivery);
  }
  return reviewSeatsLeftBehind(sub, delivery);
}

/**
 * Planen er opsagt eller slut, måske uden om appen (Aluntas portal eller
 * admin). Fornyes dens ekstra pladser stadig, får admin besked. De opsiges
 * aldrig herfra: det er en manuel beslutning (#1683).
 */
async function reviewSeatsLeftBehind(
  sub: LocalSubRow,
  delivery: Delivery,
): Promise<HandlerOutcome> {
  // Kun Team og Virksomhed kan have ekstra pladser.
  if (sub.planTier !== "team" && sub.planTier !== "business") return;
  try {
    const addOns = await loadSeatAddOns(db, sub);
    // Pladser, der er betalt længere end planen, kan bruges på Gratis.
    await trySyncPaidSeatsOnFree(db, sub, addOns);
    const { renewing, unclear } = addOns;
    const left = [
      ...renewing,
      ...unclear.filter((s) => isAluntaSeatsPlan(s.plan?.uuid)),
    ];
    if (left.length === 0) return;
    return reviewSeatsWithoutPlan(
      sub,
      left.map((s) => s.uuid),
      delivery,
    );
  } catch (err) {
    if (isTemporaryDatabaseError(err)) throw err;
    const note =
      "Planen er opsagt eller slut, men opslaget af ekstra pladser hos Alunta fejlede. Tjek manuelt, om de stadig fornyes.";
    delivery.afterwards.push(() => alarmSeatAddOns(sub, note, [], err));
    return { needsReview: note };
  }
}

async function reviewSeatsWithoutPlan(
  sub: LocalSubRow,
  seatUuids: string[],
  { afterwards }: Delivery,
): Promise<HandlerOutcome> {
  const note =
    "Planen er opsagt eller slut, men ekstra pladser fornyes stadig hos Alunta. De er ikke opsagt automatisk.";
  afterwards.push(() => alarmSeatAddOns(sub, note, seatUuids));
  return { needsReview: `${note} Alunta: ${seatUuids.join(", ")}.` };
}

async function notifyCancellation(userId: string, { afterwards }: Delivery) {
  const cancelledUser = await db.query.users.findFirst({
    where: eq(users.id, userId),
    columns: { name: true, email: true },
  });
  afterwards.push(
    () =>
      void notifyAdmin("subscription_cancelled", {
        userName: cancelledUser?.name || "ukendt",
        userEmail: cancelledUser?.email,
        userId,
      }),
  );
}

async function handleTrialEnding(
  data: AluntaWebhookPayload["data"],
  { retry, afterwards }: Delivery,
) {
  const externalId = data.external_customer_id;
  if (!externalId) return;

  // external_customer_id may be an orgId (new flow) or userId (legacy flow)
  const sub = await findSubscriptionByExternalId(externalId);
  if (!sub) return;
  // Ingen "prøveperioden udløber"-mail med web-links til en butikskunde.
  if (isStoreManaged(sub)) return;

  const user = await db.query.users.findFirst({
    where: eq(users.id, sub.userId),
    columns: { email: true, name: true },
  });
  if (!user?.email) return;

  const trialEnd = data.subscription?.end_date
    ? new Date(data.subscription.end_date)
    : sub.trialEndsAt;
  // Prøven er slut, mens beskeden ventede: mailen ville være forkert.
  if (retry && trialEnd.getTime() <= Date.now()) return;
  const daysLeft = Math.max(
    0,
    Math.ceil((trialEnd.getTime() - Date.now()) / (1000 * 60 * 60 * 24)),
  );

  afterwards.push(async () => {
    try {
      await sendTrialEndingEmail({
        to: user.email,
        userName: user.name || "bruger",
        endsAt: trialEnd,
        organizationId: sub.organizationId,
        upgradeUrl: `${getAppUrl()}/dashboard/settings/subscription`,
        userId: sub.userId,
      });
    } catch {
      console.error("[Alunta Webhook] Failed to send trial ending email", {
        userId: sub.userId,
        organizationId: sub.organizationId,
      });
    }

    // Notify admin (Discord only — trial_ending supportsEmail=false)
    void notifyAdmin("trial_ending", {
      userName: user.name || "ukendt",
      userEmail: user.email,
      userId: sub.userId,
      daysLeft,
    });
  });
}

async function handleInvoicePaid(
  data: AluntaWebhookPayload["data"],
  delivery: Delivery,
): Promise<HandlerOutcome> {
  // Invoice events only contain customer + invoice objects (no subscription).
  // Find subscription via customer UUID, or subscription UUID if present.
  const customerUuid = data.customer?.uuid;
  // Invoice events carry the sub id under invoice.subscription_uuid; older
  // payloads used subscription.uuid. Try both before the customer fallback.
  const subUuid = data.subscription?.uuid || data.invoice?.subscription_uuid;

  // Try to find subscription by Alunta sub ID, then customer ID
  let sub = subUuid
    ? await db.query.subscriptions.findFirst({
        where: eq(subscriptions.aluntaSubscriptionId, subUuid),
      })
    : null;

  if (!sub && customerUuid) {
    sub = await db.query.subscriptions.findFirst({
      where: eq(subscriptions.aluntaCustomerId, customerUuid),
    });
  }

  if (!sub) {
    console.warn(
      `[Alunta Webhook] No subscription found for invoice event, customer: ${customerUuid}`,
    );
    return;
  }
  if (isStoreManaged(sub)) {
    return storeManagedReview(sub, "invoice.paid", subUuid);
  }

  // Fundet via customer-fallback (#424 fund 6): bærer eventet en sub-UUID,
  // skal den matche rækkens linkede sub — en faktura fra en netop erstattet
  // sub må ikke flippe trial/status på den sunde række. (Events helt uden
  // sub-UUID kan ikke verificeres og behandles som før.)
  // En betalt faktura på en fremmed sub der stadig er live = kunden betaler
  // to steder → dobbelt-abonnement-vagt (status slås op hos Alunta).
  if (subUuid && sub.aluntaSubscriptionId !== subUuid) {
    return reviewForeignSubEvent({
      sub,
      eventSubUuid: subUuid,
      eventType: "invoice.paid",
      delivery,
    });
  }

  // Don't resurrect a cancelled subscription — a late or final invoice payment
  // on a canceled sub must not flip it back to active.
  if (sub.status === "canceled") {
    console.warn(
      `[Alunta Webhook] Invoice paid for canceled subscription ${sub.id}, not reactivating`,
    );
    return reviewPaidWhileClosed(sub, delivery);
  }

  // En nyere betaling kan være fejlet, mens beskeden ventede. En restance
  // fjernes kun, når fakturaerne viser, at der er betalt siden.
  if (delivery.retry && sub.status === "past_due") {
    const state = sub.aluntaSubscriptionId
      ? await currentPaymentState(
          sub,
          sub.aluntaSubscriptionId,
          sub.pastDueSince ?? delivery.sentAt,
        )
      : "unclear";
    if (state === "owed") return;
    if (state === "unclear") {
      return reviewUnclearPayment(sub, "invoice.paid", delivery);
    }
  }

  // A real (non-zero) charge means the trial converted — end it regardless of
  // our local trialEndsAt, which may lag Alunta by a day. Only a $0 trial
  // invoice (amount_due 0/absent) while still inside the trial keeps trialing.
  const amountDue = data.invoice?.amount_due;
  const isRealCharge = typeof amountDue === "number" && amountDue > 0;
  const keepTrial =
    !isRealCharge && sub.status === "trialing" && sub.trialEndsAt > new Date();

  const [updated] = await db
    .update(subscriptions)
    .set({
      status: keepTrial ? "trialing" : "active",
      isTrial: keepTrial,
      pastDueSince: null,
      updatedAt: new Date(),
    })
    .where(
      delivery.retry ? unchangedSinceRead(sub) : eq(subscriptions.id, sub.id),
    )
    .returning({ id: subscriptions.id });
  if (delivery.retry && !updated) {
    throw new RedeliverEventError("Subscription changed during payment replay");
  }

  console.warn(
    `[Alunta Webhook] Invoice paid for subscription ${subUuid || sub.aluntaSubscriptionId}${keepTrial ? " (trial preserved)" : ""}`,
  );
}

/**
 * En betaling på en lukket række, hvis abonnement stadig løber hos Alunta:
 * kunden kan have betalt for en periode uden adgang. Rækken åbnes ikke selv.
 * Den gemmer ikke, hvorfor den blev lukket, og `invoice.paid` kommer også for
 * en krediteret faktura og efter en vundet indsigelse. Et menneske afgør det.
 */
async function reviewPaidWhileClosed(
  sub: {
    id: string;
    userId: string;
    aluntaSubscriptionId: string | null;
  },
  { afterwards }: Delivery,
): Promise<HandlerOutcome> {
  if (!sub.aluntaSubscriptionId) return;
  let current: AluntaSubscription;
  try {
    current = await currentAluntaSubscription(sub.aluntaSubscriptionId);
  } catch (err) {
    // Slettet hos Alunta: der er ingen periode, der løber.
    if (isGone(err)) return;
    throw err;
  }
  if (!runsUntil(current) && !runsWithoutEnd(current)) return;
  afterwards.push(() =>
    notifyAdmin("seat_drift", {
      userId: sub.userId,
      reason:
        "En lukket konto har betalt en faktura, og abonnementet løber stadig hos Alunta. Adgangen er ikke åbnet. Tjek i Alunta, at fakturaen dækker perioden og ikke er refunderet eller krediteret, før kontoen åbnes i hånden.",
    }),
  );
  return {
    needsReview: `Rækken ${sub.id} er lukket, men har betalt en faktura, og abonnementet løber stadig hos Alunta. Adgangen er ikke åbnet.`,
  };
}

/** Fakturaerne hos Alunta nu. Uden svar må intet ændres. */
async function currentPaymentState(
  sub: LocalSubRow,
  subUuid: string,
  since: Date,
): Promise<PaymentState> {
  try {
    return await loadPaymentState(sub.aluntaCustomerId, subUuid, since);
  } catch (cause) {
    throw new RedeliverEventError("Alunta invoice lookup failed", { cause });
  }
}

/** En besked om betaling, som fakturaerne hverken kan be- eller afkræfte. */
function reviewUnclearPayment(
  sub: LocalSubRow,
  eventType: string,
  { afterwards }: Delivery,
): HandlerOutcome {
  const note = `En ny levering af ${eventType} er ikke anvendt, for fakturaerne hos Alunta viser ikke, om kunden har betalt. Kontoen er ikke ændret. Tjek fakturaerne i Alunta.`;
  afterwards.push(() =>
    notifyAdmin("seat_drift", { userId: sub.userId, reason: note }),
  );
  return { needsReview: `${note} Række ${sub.id}.` };
}

async function handlePaymentFailed(
  data: AluntaWebhookPayload["data"],
  delivery: Delivery,
): Promise<HandlerOutcome> {
  // Den kan være ældre end en betaling, der lykkedes.
  const isDelayed = delivery.replayed;
  const subUuid = data.subscription?.uuid;
  if (!subUuid) return;

  // Try by Alunta subscription ID first, then by external_customer_id (may be orgId or userId)
  let sub = await db.query.subscriptions.findFirst({
    where: eq(subscriptions.aluntaSubscriptionId, subUuid),
  });
  if (!sub && data.external_customer_id) {
    sub = await findSubscriptionByExternalId(data.external_customer_id);
  }
  // Fallback uden external_customer_id: fremmed sub hos en kendt Alunta-kunde
  // (kunde B-incident) — kan kun findes via customer.uuid.
  if (!sub && !data.external_customer_id) {
    const customerUuid = eventCustomerUuid(data);
    sub = customerUuid
      ? await findSubscriptionByCustomerUuid(customerUuid)
      : undefined;
  }
  if (!sub) return;
  if (isStoreManaged(sub)) {
    return storeManagedReview(sub, "subscription.payment_failed", subUuid);
  }

  // Fundet via fallback (#424 fund 6): mutér kun når eventet vedrører rækkens
  // linkede sub — et payment_failed fra en netop erstattet/gammel sub må ikke
  // sætte den sunde række past_due. Er den fremmede sub stadig under
  // fakturering, er det et muligt dobbelt-abonnement → alarm + needs_review.
  if (sub.aluntaSubscriptionId !== subUuid) {
    return reviewForeignSubEvent({
      sub,
      eventSubUuid: subUuid,
      eventSubStatus: data.subscription?.status,
      eventSubEndDate: data.subscription?.end_date,
      eventSubCurrentPeriodEnd: data.subscription?.current_period_end,
      eventType: "subscription.payment_failed",
      delivery,
    });
  }

  // Don't move a cancelled subscription into past_due on a payment-retry event.
  if (sub.status === "canceled") return;
  // Kunden kan have betalt, mens databasen var nede. Kan det ikke ses, anvendes
  // beskeden som en første levering.
  if (delivery.retry && !isDelayed) {
    const lookup = currentPaymentState(sub, subUuid, delivery.sentAt);
    if ((await lookup.catch(() => null)) === "paid") return;
  }
  // Opsagt og ubetalt: ingen rykkere, og der er ingen betalt adgang at beholde.
  if (sub.cancelAtPeriodEnd && runsUntil(data.subscription)) {
    // En forsinket besked kan være ældre end en betaling, der lykkedes. Aluntas
    // status siger ikke, om fakturaen er betalt, så kontoen lukkes kun, når
    // abonnementet er slut eller stoppet på grund af manglende betaling.
    if (isDelayed) {
      const current = await currentAluntaSubscription(subUuid);
      if (!hasEnded(current) && current.end_reason !== "payment_failure") {
        if (!runsUntil(current)) return;
        delivery.afterwards.push(() =>
          notifyAdmin("seat_drift", {
            userId: sub.userId,
            reason:
              "En forsinket besked om en fejlet betaling på et opsagt abonnement er ikke anvendt, for abonnementet løber stadig hos Alunta. Kontoen er stadig åben. Tjek i Alunta, om fakturaen er betalt.",
          }),
        );
        return {
          needsReview: `Forsinket subscription.payment_failed for den opsagte række ${sub.id} er ikke anvendt: abonnementet løber stadig hos Alunta.`,
        };
      }
    }
    const [closed] = await db
      .update(subscriptions)
      .set({ status: "canceled", pastDueSince: null, updatedAt: new Date() })
      .where(
        delivery.retry ? unchangedSinceRead(sub) : eq(subscriptions.id, sub.id),
      )
      .returning({ id: subscriptions.id });
    if (delivery.retry && !closed) {
      throw new RedeliverEventError(
        "Subscription changed during delayed payment replay",
      );
    }
    return;
  }

  // A delayed failure may have been superseded by a successful payment.
  if (isDelayed) {
    const state = await currentPaymentState(sub, subUuid, delivery.sentAt);
    if (state === "paid") return;
    // Står rækken i restance, kan et afbrudt forsøg have sat den, før mailen.
    if (state === "unclear" && sub.status !== "past_due") {
      return reviewUnclearPayment(sub, "subscription.payment_failed", delivery);
    }
  }
  // Har en anden besked sat restancen, er rykkeren allerede sendt.
  if (delivery.retry && sub.status === "past_due") {
    const reminded = await db.query.webhookEvents.findFirst({
      where: and(
        eq(webhookEvents.source, "alunta"),
        eq(webhookEvents.eventType, "subscription.payment_failed"),
        eq(webhookEvents.status, "success"),
        like(webhookEvents.eventId, `%-${subUuid}`),
        gte(webhookEvents.processedAt, sub.pastDueSince ?? delivery.sentAt),
      ),
      columns: { id: true },
    });
    if (reminded) return;
  }

  const update = db
    .update(subscriptions)
    .set({
      status: "past_due",
      // En betaling efter den fejlede skal kunne ses som nyere.
      pastDueSince:
        sub.pastDueSince ?? (delivery.retry ? delivery.sentAt : new Date()),
      updatedAt: new Date(),
    })
    .where(
      delivery.retry ? unchangedSinceRead(sub) : eq(subscriptions.id, sub.id),
    );

  if (delivery.retry) {
    const [updated] = await update.returning({ id: subscriptions.id });
    if (!updated) {
      throw new RedeliverEventError(
        "Subscription changed during delayed payment replay",
      );
    }
  } else {
    await update;
  }

  const user = await db.query.users.findFirst({
    where: eq(users.id, sub.userId),
    columns: { email: true, name: true },
  });
  if (!user?.email) return;
  // Org admins hear about the payment failure too
  const adminMembers = sub.organizationId
    ? await db.query.members.findMany({
        where: and(
          eq(members.organizationId, sub.organizationId),
          or(eq(members.role, "admin"), eq(members.role, "owner")),
        ),
        with: {
          user: { columns: { id: true, email: true, name: true } },
        },
      })
    : [];

  const price = data.subscription?.standard_price;
  const mail = {
    amountDue: price
      ? `${(price / 100).toFixed(2).replace(".", ",")} kr`
      : "ukendt beløb",
    billingPortalUrl: `${getAppUrl()}/dashboard/settings/subscription`,
  };
  delivery.afterwards.push(
    () =>
      sendPaymentFailedEmail({
        ...mail,
        to: user.email,
        userName: user.name || "bruger",
        userId: sub.userId,
      }),
    ...adminMembers
      .filter((admin) => admin.userId !== sub.userId)
      .map(
        (admin) => () =>
          sendPaymentFailedEmail({
            ...mail,
            to: admin.user.email,
            userName: admin.user.name ?? admin.user.email,
          }),
      ),
    () =>
      void notifyAdmin("payment_failed", {
        userName: user.name || "ukendt",
        userEmail: user.email,
        userId: sub.userId,
      }),
  );
}

// ── Helpers ─────────────────────────────────────────────────────────

/**
 * Find a subscription by external_customer_id which may be an orgId (new flow)
 * or a userId (legacy flow). Tries organizationId first, then userId.
 */
async function findSubscriptionByExternalId(externalId: string) {
  return db.query.subscriptions.findFirst({
    where: or(
      eq(subscriptions.organizationId, externalId),
      eq(subscriptions.userId, externalId),
    ),
  });
}

/**
 * Resolve user info from an external_customer_id that may be an orgId or userId.
 * Tries direct user lookup first; if that fails, finds the org owner via members table.
 * Accepts an optional knownUserId (from the subscription record) as a fast path.
 */
async function resolveUserByExternalId(
  externalId: string,
  knownUserId?: string,
): Promise<{ name: string | null; email: string } | null> {
  // Fast path: if we have the userId from the subscription record, use it directly
  if (knownUserId) {
    const user = await db.query.users.findFirst({
      where: eq(users.id, knownUserId),
      columns: { name: true, email: true },
    });
    if (user) return user;
  }

  // Try direct user lookup (legacy flow where externalId = userId)
  const directUser = await db.query.users.findFirst({
    where: eq(users.id, externalId),
    columns: { name: true, email: true },
  });
  if (directUser) return directUser;

  // externalId is likely an orgId — find the org owner via members table
  const ownerMembership = await db.query.members.findFirst({
    where: eq(members.organizationId, externalId),
    orderBy: [sql`CASE WHEN ${members.role} = 'owner' THEN 0 ELSE 1 END`],
    columns: { userId: true },
  });
  if (ownerMembership) {
    const ownerUser = await db.query.users.findFirst({
      where: eq(users.id, ownerMembership.userId),
      columns: { name: true, email: true },
    });
    return ownerUser ?? null;
  }

  return null;
}

/**
 * Resolve the user's primary organization from their membership.
 */
async function resolveUserOrgId(userId: string): Promise<string | null> {
  return resolvePrimaryOrgId({ db, userId });
}

/**
 * Lokal status for en sub i `under_cancellation`: adgangen er betalt og
 * bliver til end_date. En ubetalt faktura bliver ved med at være ubetalt.
 */
function endingStatus(
  subData: NonNullable<AluntaWebhookPayload["data"]["subscription"]>,
  sub: Pick<LocalSubRow, "status" | "pastDueSince">,
): string {
  if (hasEnded(subData)) return "canceled";
  if (sub.status === "past_due" && sub.pastDueSince) return "past_due";
  return subData.trial?.is_active ? "trialing" : "active";
}

function mapAluntaStatus(status: string): string {
  switch (status) {
    case "trialing":
      return "trialing";
    case "active":
      return "active";
    case "past_due":
      return "past_due";
    case "cancelled":
    case "canceled":
    case "expired":
      return "canceled";
    default:
      // Fail closed: an unknown/new Alunta status (unpaid, paused, incomplete…)
      // must not silently grant access. past_due withholds premium but is
      // recoverable once a real status arrives.
      console.warn(
        `[Alunta Webhook] Unknown Alunta status "${status}" → past_due`,
      );
      return "past_due";
  }
}

/**
 * Derive billingCycle from Alunta's subscription data. Alunta's `interval`
 * is the number of months between charges (1 = monthly, 12 = yearly).
 * Falls back to plan name matching if interval is missing. Never returns
 * null — defaults to "monthly" when unknown, which matches our legacy
 * default.
 */
function guessBillingCycle(
  sub: AluntaWebhookPayload["data"]["subscription"],
): "monthly" | "yearly" {
  if (sub?.interval === 12) return "yearly";
  if (sub?.interval === 1) return "monthly";
  const planName = (sub?.plan?.name || "").toLowerCase();
  if (planName.includes("year") || planName.includes("årlig")) return "yearly";
  return "monthly";
}
