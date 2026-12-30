// Subscriptions are org-scoped (with userId fallback for legacy/personal accounts)

import { TRPCError } from "@trpc/server";
import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import { z } from "zod";
import { toIntlLocale } from "@/i18n/format-locale";
import { st, tr } from "@/i18n/server-text";
import { AluntaApiError, type AluntaSubscription, alunta } from "@/lib/alunta";
import { accountBrand } from "@/lib/auth/account-brand";
import { authBrandForHost } from "@/lib/auth/host-auth";
import { futureEndDate, runsUntil } from "@/lib/billing/alunta-ending";
import {
  aluntaInvoiceNumber,
  isOwnAluntaInvoice,
  toInvoiceHistoryItem,
} from "@/lib/billing/alunta-invoice";
import {
  assertCheckoutAvailable,
  assertSameOrganization,
} from "@/lib/billing/assert-checkout";
import { isBillingEnabled } from "@/lib/billing/billing-enabled";
import { billingProviderForBrand } from "@/lib/billing/brand-billing";
import {
  CLEARED_CANCELLATION_FIELDS,
  type PauseMonths,
} from "@/lib/billing/cancellation";
import {
  cancelInputSchema,
  cancellationReasonFields,
  canRequestPause,
  pauseInputSchema,
  reactivateInputSchema,
  requestSubscriptionPause,
  seatsInputSchema,
} from "@/lib/billing/cancellation-flow";
import { resolveActiveSubscription } from "@/lib/billing/governing-subscription";
import {
  paidSeatsAfterPlan,
  paidSeatsOnFree,
} from "@/lib/billing/paid-seats-on-free";
import { trySyncPaidSeatsOnFree } from "@/lib/billing/paid-seats-sync";
import {
  countActiveClients,
  displayedMaxActiveClients,
  isFreeSubscription,
  isFreeTierMemberLocked,
  planLimits,
} from "@/lib/billing/plan-limits";
import {
  alarmSeatAddOns,
  alreadyRenews,
  cancelPlanAndSeats,
  type KeepSeatsResult,
  keepSeats,
  loadOwnSubscriptions,
  previewCancellation,
  reactivatePlanAndSeats,
  type SeatAddOnOwner,
  seatAddOnStatus,
} from "@/lib/billing/seat-addons";
import { countSeatUsage } from "@/lib/billing/seat-usage";
import {
  ENDING_SEATS_KEY,
  findEndingSeatsOnUpgrade,
  findObsoleteSubsOnUpgrade,
  isLiveAluntaStatus,
  tierRank,
  upgradeSeatCount,
  validateExtraSeatsPurchase,
} from "@/lib/billing/seats";
import { isStripeBillingBrand } from "@/lib/billing/timewren-stripe";
import {
  clampSeats,
  FREE_TRIAL_DAYS,
  getAluntaPlanId,
  getAluntaSeatsPlanIdForTier,
  getAppUrl,
  getFeedbackRecipient,
  includedSeatsForTier,
  isAluntaSeatsPlan,
  isPrivatPlanConfigured,
  monthlyListPriceForSubscription,
  planNameForTier,
  priceBookForAluntaPlan,
  seatPriceForTier,
  totalPriceForTierSeats,
} from "@/lib/config";
import { invoices, subscriptions, timeEntries, users } from "@/lib/db/schema";
import {
  sendCancellationConfirmedEmail,
  sendPauseRequestedEmail,
} from "@/lib/email/billing";
import { resolveMailBrand } from "@/lib/email/mail-brand";
import { getRecipientLocale } from "@/lib/email/recipient-locale";
import { revenueFilter } from "@/lib/invoicing/unbilled";
import {
  storeManageUrl,
  storeProviderLabel,
} from "@/lib/store-billing/products";
import { isStoreManaged } from "@/lib/store-billing/state";
import { captureRouteError } from "@/lib/utils/sentry";
import { badRequest } from "../errors";
import {
  moduleReadProcedure,
  orgAdminProcedure,
  protectedProcedure,
  publicProcedure,
  router,
} from "../trpc";

export { resolveActiveSubscription };

/**
 * Kontoens egne abonnementer, som en erstatnings-checkout må UDPEGE til
 * annullering (#424). Flere organisationer kan dele kunde hos Alunta, og de
 * andres må aldrig med. Er det uvist, hvis et abonnement er, bliver det stående,
 * købet går igennem, og admin får besked. `replaces` er dem, købet ville afløse.
 */
async function subsToReplace(
  db: Parameters<typeof loadOwnSubscriptions>[0],
  subscription: SeatAddOnOwner,
  orgId: string | null | undefined,
  replaces: (subs: AluntaSubscription[]) => { uuid: string }[],
): Promise<AluntaSubscription[]> {
  // En række fra før organisationen: dens nyere køb står på organisationens id.
  const organizationId = subscription.organizationId ?? orgId ?? null;
  const { own, unsure } = await loadOwnSubscriptions(db, {
    ...subscription,
    organizationId,
  });
  const left = replaces(unsure);
  if (left.length > 0) {
    // Kunden skal ikke vente på beskeden. Den fanger selv sine fejl.
    void alarmSeatAddOns(
      subscription,
      "Kunden er ved at købe, og et løbende abonnement hos samme Alunta-kunde kan ikke knyttes sikkert til kontoen. Købet afløser det ikke. Bliver købet betalt, så tjek, at kunden ikke betaler for begge dele.",
      left.map((s) => s.uuid),
    );
  }
  return own;
}

/**
 * Et abonnement købt i appen ændres og opsiges i App Store/Google Play —
 * aldrig via Alunta (det ville give dobbeltbetaling eller ramme et gammelt
 * web-abonnement på samme række).
 */
function assertNotStoreManaged(
  subscription: {
    storeProvider: string | null;
    storeStatus: string | null;
  } | null,
) {
  if (subscription && isStoreManaged(subscription)) {
    const label = storeProviderLabel(subscription.storeProvider);
    throw new TRPCError({
      code: "CONFLICT",
      message: st("subscription.storeManaged", { provider: label }),
    });
  }
}

function getAluntaPlanIdForTier(
  tier: string,
  billingCycle: "monthly" | "yearly",
): string {
  if (tier === "team") {
    const id =
      billingCycle === "monthly"
        ? process.env.ALUNTA_PLAN_TEAM_MONTHLY
        : process.env.ALUNTA_PLAN_TEAM_YEARLY;
    // Fail loud rather than silently charging the solo plan — a silent
    // fallback would bill team customers for solo and give them 1 seat.
    if (!id) {
      throw new Error(st("subscription.teamPlanNotConfigured"));
    }
    return id;
  }
  if (tier === "business") {
    const id =
      billingCycle === "monthly"
        ? process.env.ALUNTA_PLAN_BUSINESS_MONTHLY
        : process.env.ALUNTA_PLAN_BUSINESS_YEARLY;
    if (!id) {
      throw new Error(st("subscription.businessPlanNotConfigured"));
    }
    return id;
  }
  if (tier === "privat") {
    const id =
      billingCycle === "monthly"
        ? process.env.ALUNTA_PLAN_PRIVAT_MONTHLY
        : process.env.ALUNTA_PLAN_PRIVAT_YEARLY;
    // Privat er kun købbar når planen er oprettet i Alunta og sat i env.
    if (!id) {
      throw new Error(st("subscription.privatePlanNotAvailable"));
    }
    return id;
  }
  if (tier === "free") {
    throw badRequest(st("subscription.freeNotPurchasable"));
  }
  return getAluntaPlanId(billingCycle);
}

export const subscriptionRouter = router({
  // Get subscription details with computed fields
  // Om betaling overhovedet gælder (selvhost uden udbyder = nej). Klienten
  // læser kun dette flag, aldrig betalingsnøglerne selv.
  // checkoutAvailable og provider følger hosten, fordi kun dens egne konti kan
  // logge ind dér; serveren tjekker kontoens brand ved selve checkout.
  // TimeTrack: Alunta. TimeWren: Stripe i EUR, når det er slået til
  // (lib/billing/timewren-stripe.ts), ellers ingen betaling.
  billingEnabled: publicProcedure.query(({ ctx }) => {
    const provider = billingProviderForBrand(
      authBrandForHost(ctx.headers?.get("host")),
    );
    return {
      enabled: isBillingEnabled(),
      checkoutAvailable: provider !== null,
      provider,
    };
  }),

  getDetails: protectedProcedure.query(async ({ ctx }) => {
    // Uden billing findes ingen plan: null = ingen plan-gate, ingen trial
    if (!isBillingEnabled()) return null;
    const userId = ctx.session.user.id;

    const subscription = await resolveActiveSubscription(
      ctx.db,
      ctx.orgId,
      userId,
      { stripe: isStripeBillingBrand(await accountBrand(ctx.db, userId)) },
    );

    if (!subscription) return null;

    // Compute trial info
    const now = new Date();
    const trialEndsAt = subscription.trialEndsAt;
    const trialDaysRemaining =
      subscription.status === "trialing"
        ? Math.max(
            0,
            Math.ceil(
              (trialEndsAt.getTime() - now.getTime()) / (1000 * 60 * 60 * 24),
            ),
          )
        : 0;
    const isTrialExpired =
      subscription.status === "trialing" && trialEndsAt < now;
    const isFree = isFreeSubscription(subscription);

    // Display price — tier- AND seat-aware, so team/business customers with
    // per-seat add-ons see their real total (base + extra seats), not the solo
    // or bare-base price. Discount applies to the full list total.
    const billingCycle =
      subscription.billingCycle === "yearly" ? "yearly" : "monthly";
    const tier = isFree ? "free" : (subscription.planTier ?? "solo");
    const includedSeats = includedSeatsForTier(tier);
    // Opsagte betalere beholder deres gamle (høje) seatCount på rækken, men
    // på Gratis vises og prissættes der aldrig over tierens loft.
    const seatCount = isFree
      ? Math.min(subscription.seatCount ?? includedSeats, includedSeats)
      : (subscription.seatCount ?? includedSeats);
    const extraSeats = Math.max(0, seatCount - includedSeats);
    const discountPct = subscription.discountPercent || 0;
    const applyDiscount = (price: number) =>
      discountPct > 0 ? Math.round(price * (1 - discountPct / 100)) : price;

    // Grandfathered kunder (legacy-/founding-plan i Alunta) ser den gamle
    // pris de faktisk opkræves — ikke den nye prisstige.
    const priceBook = isFree
      ? "current"
      : priceBookForAluntaPlan(subscription.aluntaPlanId);
    const listPrice = totalPriceForTierSeats(
      tier,
      billingCycle,
      seatCount,
      priceBook,
    );
    const actualPrice = applyDiscount(listPrice);
    const suffix =
      billingCycle === "yearly"
        ? await tr("serverErrors", "subscription.priceSuffixYear")
        : await tr("serverErrors", "subscription.priceSuffixMonth");
    const displayPrice = `${actualPrice} ${suffix}`;
    const originalPrice = discountPct > 0 ? `${listPrice} ${suffix}` : null;
    const planName = planNameForTier(tier);

    // Both cycles at the customer's actual tier + seats, for the plan-switch UI
    // (so a team customer isn't shown the hardcoded solo 99/990 figures).
    const monthlyList = totalPriceForTierSeats(
      tier,
      "monthly",
      seatCount,
      priceBook,
    );
    const yearlyList = totalPriceForTierSeats(
      tier,
      "yearly",
      seatCount,
      priceBook,
    );
    const priceByCycle = {
      monthly: { actual: applyDiscount(monthlyList), original: monthlyList },
      yearly: { actual: applyDiscount(yearlyList), original: yearlyList },
    };

    // Next billing date (Gratis faktureres aldrig)
    const nextBillingDate = isFree
      ? null
      : subscription.currentPeriodEnd || trialEndsAt;

    // Plan-grænser + forbrug til UI'et. null = ubegrænset (Infinity
    // serialiseres ikke pænt til alle klienter).
    const limits = planLimits(tier);
    const activeClients = await countActiveClients(ctx.db, ctx.orgId, userId);
    // Ekstra pladser, der er betalt længere end planen (#1683).
    const paidSeats =
      isFree && ctx.orgId ? await paidSeatsOnFree(ctx.db, ctx.orgId) : 0;
    // Medlem nr. 4+ i en org på Gratis — dashboardet viser en lås i stedet
    // for at lade hvert kald fejle (spejler hasActiveSubscription).
    const memberLocked =
      isFree && ctx.orgId
        ? await isFreeTierMemberLocked(ctx.db, ctx.orgId, userId)
        : false;

    return {
      // Only expose dashboard fields. Cancellation feedback is admin-only.
      id: subscription.id,
      organizationId: ctx.orgId ?? null,
      status: subscription.status,
      planTier: subscription.planTier,
      billingCycle: subscription.billingCycle,
      seatCount: subscription.seatCount,
      trialEndsAt,
      cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
      currentPeriodEnd: subscription.currentPeriodEnd,
      pastDueSince: subscription.pastDueSince,
      storeProvider: subscription.storeProvider,
      storeStatus: subscription.storeStatus,
      hasAluntaSubscription: !!subscription.aluntaSubscriptionId,
      trialDaysRemaining,
      isTrialExpired,
      isFree,
      limits: {
        maxActiveClients: displayedMaxActiveClients(tier),
        maxSeats: limits.maxSeats + paidSeats,
      },
      usage: { activeClients },
      memberLocked,
      displayPrice,
      originalPrice,
      planName,
      includedSeats,
      extraSeats,
      discountPercent: discountPct,
      priceByCycle,
      priceBook,
      // Pris pr. ekstra plads på kundens egen prisliste (legacy vs. ny).
      seatUnitPrice: seatPriceForTier(tier, billingCycle, priceBook),
      nextBillingDate,
      // Feature-gate for self-service pladskøb: kun når tierens seats-plan er
      // konfigureret i env (fx mangler ALUNTA_PLAN_BUSINESS_SEATS endnu).
      seatsPlanConfigured: !!getAluntaSeatsPlanIdForTier(tier, priceBook),
      // Per-tier gates til opgraderings-UI'et: en org med ekstra pladser må
      // ikke opgradere til en tier hvor pladserne ikke kan gentegnes (#424).
      // Privat kan kun købes når begge Privat-planer er sat i env (samme gate
      // som getAluntaPlanIdForTier) — styrer om plan-vælgeren viser den.
      privatAvailable: isPrivatPlanConfigured(),
      // Købt i appen: web-UI'et viser butikken i stedet for Alunta-knapper.
      storeManaged: isStoreManaged(subscription),
      storeManageUrl: subscription.storeProvider
        ? storeManageUrl(
            subscription.storeProvider,
            subscription.storeProductId,
            subscription.storePackageName,
          )
        : null,
      seatsPlanConfiguredByTier: {
        team: !!getAluntaSeatsPlanIdForTier("team"),
        business: !!getAluntaSeatsPlanIdForTier("business"),
      },
    };
  }),

  // Create Alunta Checkout Session — billing is owner/admin-only
  createCheckoutSession: orgAdminProcedure
    .input(
      z.object({
        billingCycle: z.enum(["monthly", "yearly"]).optional(),
        planTier: z.enum(["privat", "solo", "team", "business"]).optional(),
        seatCount: z.number().int().positive().optional(),
        successUrl: z.string().optional(),
        cancelUrl: z.string().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;
      await assertCheckoutAvailable(ctx.db, userId);

      const user = await ctx.db.query.users.findFirst({
        where: eq(users.id, userId),
        columns: { email: true, name: true },
      });

      if (!user)
        throw new Error(await tr("serverErrors", "common.userNotFound"));

      let subscription = await resolveActiveSubscription(
        ctx.db,
        ctx.orgId,
        userId,
      );
      assertNotStoreManaged(subscription);

      // Guard against creating a SECOND Alunta subscription for a customer who
      // already has a live one (trialing tæller også — det er et løbende abo).
      // Eneste undtagelse er en REN tier-OPGRADERING (solo→team, solo→business,
      // team→business): Alunta har intet API til at skifte plan på et
      // eksisterende abonnement, så opgradering sker som "erstat og annullér" —
      // ny checkout her, og webhooken annullerer de gamle subs når den nye
      // aktiveres. Samme tier / nedgradering blokeres fortsat.
      let upgradeFromTier: string | null = null;
      if (
        subscription &&
        isLiveAluntaStatus(subscription.status) &&
        subscription.aluntaSubscriptionId
      ) {
        const currentTier = subscription.planTier ?? "solo";
        const requestedTier = input.planTier ?? currentTier;
        const isUpgrade = tierRank(requestedTier) > tierRank(currentTier);
        if (!isUpgrade) {
          throw badRequest(
            await tr("serverErrors", "subscription.alreadyActive"),
          );
        }
        upgradeFromTier = currentTier;
      }

      const billingCycle =
        input.billingCycle ||
        (subscription?.billingCycle as "monthly" | "yearly") ||
        "monthly";

      // If no subscription exists, create one (e.g. user reaching paywall without onboarding)
      if (!subscription) {
        const trialEndsAt = new Date();
        trialEndsAt.setDate(trialEndsAt.getDate() + FREE_TRIAL_DAYS);

        // Founding member offer is closed — new subscriptions pay full price.
        const [created] = await ctx.db
          .insert(subscriptions)
          .values({
            userId,
            organizationId: ctx.orgId,
            billingCycle,
            status: "trialing",
            isTrial: true,
            trialEndsAt,
          })
          .returning();

        subscription = created;
      }

      // Founding member offer is closed to new users; only existing
      // founding members keep their discount.
      const isFoundingMember = subscription.foundingTier === "founding_member";

      // Resolve tier: explicit input wins, else inherit the tier already on
      // the (trial) subscription, else solo. This lets the settings page
      // "add payment" button check out the customer's actual plan without
      // needing to re-pick a tier.
      // Gratis kan ikke købes — en Gratis-kunde uden valgt tier checker ud
      // på Solo (den plan de havde i trial).
      const planTier = (input.planTier ??
        (subscription.planTier === "free" ? null : subscription.planTier) ??
        "solo") as "privat" | "solo" | "team" | "business";

      // Resolve seat quantity: ved OPGRADERING skal kapaciteten FØLGE MED
      // (#424 fund 1) — nuværende effektive maxSeats, ALDRIG kun de
      // inkluderede pladser (det ville slette betalt plads-kapacitet).
      // Ellers: explicit input wins, else the seats already on the
      // subscription, clamped to the tier's range.
      const seatCount = upgradeFromTier
        ? upgradeSeatCount(
            planTier,
            subscription.seatCount,
            subscription.maxSeats,
          )
        : clampSeats(planTier, input.seatCount ?? subscription.seatCount ?? 1);

      // Opgradering: udpeg de konkrete subs checkouten erstatter og bær dem i
      // metadata (ankeret for webhookens annullering, #424).
      // Har org'en plads-kapacitet ud over den nye tiers inkluderede, kræver
      // opgradering at seats-planen findes på den nye tier (ellers ville
      // pladserne gå tabt / aldrig blive faktureret).
      let upgradeReplacesUuids: string[] | null = null;
      let upgradeEndingSeats: string[] = [];
      let upgradeExtraSeatsNeeded = 0;
      if (upgradeFromTier) {
        upgradeExtraSeatsNeeded = Math.max(
          0,
          seatCount - includedSeatsForTier(planTier),
        );
        if (
          upgradeExtraSeatsNeeded > 0 &&
          !getAluntaSeatsPlanIdForTier(planTier)
        ) {
          throw badRequest(
            await tr("serverErrors", "subscription.seatsExceedIncluded", {
              seats: seatCount,
              extra: upgradeExtraSeatsNeeded,
              included: includedSeatsForTier(planTier),
              plan: planNameForTier(planTier),
            }),
          );
        }
        const obsolete = (subs: AluntaSubscription[]) =>
          findObsoleteSubsOnUpgrade("", planTier, subs);
        const existingSubs = await subsToReplace(
          ctx.db,
          subscription,
          ctx.orgId,
          obsolete,
        );
        upgradeReplacesUuids = obsolete(existingSubs).map((s) => s.uuid);
        upgradeEndingSeats = findEndingSeatsOnUpgrade(
          planTier,
          existingSubs,
        ).map((s) => s.uuid);
      }

      const planId = getAluntaPlanIdForTier(planTier, billingCycle);

      const appUrl = getAppUrl();
      // Ved opgradering med ekstra pladser: send kunden retur til
      // pladskøbs-flowet, så add-on'en gentegnes på den nye tiers sats.
      const successUrl =
        input.successUrl ||
        `${appUrl}/dashboard/settings/subscription?success=true${
          upgradeFromTier && upgradeExtraSeatsNeeded > 0
            ? `&reseats=${upgradeExtraSeatsNeeded}`
            : ""
        }`;
      const cancelUrl =
        input.cancelUrl ||
        `${appUrl}/dashboard/settings/subscription?canceled=true`;

      // ── Build metadata for Alunta checkout ──────────────────────────
      const metadata: Record<string, unknown> = {
        // Pre-fill customer info so they don't have to type it again
        email: user.email,
        ...(user.name ? { name: user.name } : {}),
        country: "dk",
        // Pre-select the correct billing interval
        preferred_interval: billingCycle === "yearly" ? 12 : 1,
        // Pass plan tier + seat count so the webhook can write
        // planTier/seatCount/maxSeats after payment.
        plan_tier: planTier,
        seat_count: seatCount,
        // Markér tier-opgraderinger så webhooken (og fejlsøgning) kan se at
        // denne checkout erstatter et eksisterende abonnement — og bær de
        // KONKRETE sub-UUID'er der skal annulleres (#424: annullér aldrig ud
        // fra klassificering alene).
        ...(upgradeFromTier ? { upgrade_from: upgradeFromTier } : {}),
        ...(upgradeReplacesUuids !== null
          ? { replaces_subscription_uuids: upgradeReplacesUuids }
          : {}),
        ...(upgradeEndingSeats.length > 0
          ? { [ENDING_SEATS_KEY]: upgradeEndingSeats }
          : {}),
      };

      // Calculate remaining trial days and pass to Alunta so they don't
      // charge before our trial expires
      const now = new Date();
      const trialEndsAt = subscription.trialEndsAt;
      const remainingTrialDays = Math.max(
        0,
        Math.ceil(
          (trialEndsAt.getTime() - now.getTime()) / (1000 * 60 * 60 * 24),
        ),
      );

      if (remainingTrialDays > 0) {
        metadata.trial_enabled = true;
        metadata.trial_type = "days";
        metadata.trial_value = remainingTrialDays;
      } else {
        // Trial already expired — no trial in Alunta
        metadata.trial_enabled = false;
      }

      console.warn("[Checkout] Creating Alunta session:", {
        plan_id: planId,
        external_customer_id: ctx.orgId || userId,
        success_url: successUrl,
        billingCycle,
        isFoundingMember,
        remainingTrialDays,
        metadata,
      });

      try {
        // NB: Alunta's Team/Business base-plans er FLAT_RATE (fast basispris
        // dækker de inkluderede pladser). Vi sender derfor IKKE en
        // `quantity`-multiplier — det ville fejlopkræve (fx 2×199). Den valgte
        // seatCount følger med i metadata.seat_count, så webhooken kan tildele
        // pladskapacitet; betaling for ekstra pladser sker via det separate
        // ekstra-seats-flow (ALUNTA_PLAN_TEAM_SEATS / portal).
        const session = await alunta.checkoutSessions.create({
          plan_id: planId,
          external_customer_id: ctx.orgId || userId,
          success_url: successUrl,
          back_url: cancelUrl,
          metadata,
        });

        console.warn(
          "[Checkout] Alunta session response:",
          JSON.stringify(session, null, 2),
        );

        const checkoutUrl = session.data?.checkout_url;

        if (!checkoutUrl) {
          console.error(
            "[Checkout] No checkout_url in response:",
            JSON.stringify(session, null, 2),
          );
          throw new Error(
            await tr("serverErrors", "subscription.noCheckoutUrl"),
          );
        }

        return { url: checkoutUrl };
      } catch (error) {
        console.error("[Checkout] Alunta API error:", error);
        throw error;
      }
    }),

  // Self-service tilkøb/ændring af ekstra pladser (#420). Alunta kan ikke
  // ændre quantity på en eksisterende subscription, så flowet er "erstat og
  // annullér": vi opretter en NY checkout på seats-add-on-planen med det
  // ØNSKEDE TOTALE antal ekstra pladser; når den aktiveres, annullerer
  // webhooken kundens gamle seats-subscriptions.
  purchaseExtraSeats: orgAdminProcedure
    .input(z.object({ totalExtraSeats: z.number().int().min(1) }))
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;
      await assertCheckoutAvailable(ctx.db, userId);

      const subscription = await resolveActiveSubscription(
        ctx.db,
        ctx.orgId,
        userId,
      );

      assertNotStoreManaged(subscription);
      // Kræver et live abonnement (trialing tæller) med kendt tier — ekstra
      // pladser er et add-on til en eksisterende Team/Business-base.
      if (
        !subscription ||
        !isLiveAluntaStatus(subscription.status) ||
        !subscription.aluntaSubscriptionId
      ) {
        throw badRequest(
          await tr("serverErrors", "subscription.extraSeatsNeedSubscription"),
        );
      }

      // Nye pladser ville blive fornyet, efter at planen er slut (#1683).
      if (subscription.cancelAtPeriodEnd) {
        throw badRequest(
          await tr("serverErrors", "subscription.extraSeatsPlanCancelled"),
        );
      }

      const tier = subscription.planTier ?? "solo";

      // Pladser i brug (medlemmer + afventende invitationer) — man kan ikke
      // købe sig ned under det, samme tælling som invite-enforcementen.
      const seatsInUse = ctx.orgId
        ? (await countSeatUsage(ctx.db, ctx.orgId)).total
        : 1;

      // Grandfathered kunder køber pladser på den gamle seats-plan.
      const priceBook = priceBookForAluntaPlan(subscription.aluntaPlanId);
      const validationError = validateExtraSeatsPurchase({
        tier,
        totalExtraSeats: input.totalExtraSeats,
        seatsInUse,
        priceBook,
      });
      if (validationError) throw badRequest(validationError);

      const seatsPlanId = getAluntaSeatsPlanIdForTier(tier, priceBook);

      // Udpeg de konkrete seats-subs dette køb ERSTATTER og bær dem i
      // checkout-metadata (#424): webhooken annullerer præcis disse UUID'er —
      // aldrig ud fra klassificering alene.
      // Opsagte pladser, der stadig løber, er også erstattet. Ellers tæller de
      // oven i det nye antal til deres slutdato.
      const runningSeats = (subs: AluntaSubscription[]) =>
        subs.filter(
          (s) =>
            isAluntaSeatsPlan(s.plan?.uuid) &&
            (isLiveAluntaStatus(s.status) || runsUntil(s) !== null),
        );
      const existingSubs = await subsToReplace(
        ctx.db,
        subscription,
        ctx.orgId,
        runningSeats,
      );
      const replacesUuids = runningSeats(existingSubs).map((s) => s.uuid);

      // Siden kan være åbnet før det første køb: en anden fane, en anden
      // administrator eller tilbage-knappen. Kan det ikke slås op, sælges der.
      if (replacesUuids.length > 0) {
        const paid = await alreadyRenews(ctx.db, existingSubs, {
          planId: seatsPlanId,
          quantity: input.totalExtraSeats,
        }).catch((err) => {
          captureRouteError(err, {
            route: "subscription.purchaseExtraSeats",
            extra: { subscriptionRowId: subscription.id },
          });
          return false;
        });
        if (paid) {
          throw badRequest(
            await tr("serverErrors", "subscription.extraSeatsAlreadyBought"),
          );
        }
      }

      const user = await ctx.db.query.users.findFirst({
        where: eq(users.id, userId),
        columns: { email: true, name: true },
      });
      if (!user)
        throw new Error(await tr("serverErrors", "common.userNotFound"));

      const billingCycle =
        subscription.billingCycle === "yearly" ? "yearly" : "monthly";
      const appUrl = getAppUrl();

      console.warn("[Seats Checkout] Creating Alunta seats session:", {
        plan_id: seatsPlanId,
        external_customer_id: ctx.orgId || userId,
        quantity: input.totalExtraSeats,
        tier,
      });

      // Seats-planen er license_based — her ER quantity antal EKSTRA pladser
      // (i modsætning til base-planerne, som er flat_rate og aldrig må få
      // quantity med).
      const session = await alunta.checkoutSessions.create({
        plan_id: seatsPlanId,
        external_customer_id: ctx.orgId || userId,
        quantity: input.totalExtraSeats,
        success_url: `${appUrl}/dashboard/settings/subscription?seats_success=true`,
        back_url: `${appUrl}/dashboard/settings/subscription?canceled=true`,
        metadata: {
          email: user.email,
          ...(user.name ? { name: user.name } : {}),
          country: "dk",
          preferred_interval: billingCycle === "yearly" ? 12 : 1,
          plan_tier: tier,
          // Markerer at denne checkout ERSTATTER kundens eksisterende
          // seats-subscription(s) — webhooken annullerer ved aktivering
          // præcis de UUID'er der er udpeget her.
          seats_replacement: true,
          replaces_subscription_uuids: replacesUuids,
        },
      });

      const checkoutUrl = session.data?.checkout_url;
      if (!checkoutUrl) {
        console.error(
          "[Seats Checkout] No checkout_url in response:",
          JSON.stringify(session, null, 2),
        );
        throw new Error(await tr("serverErrors", "subscription.noCheckoutUrl"));
      }

      return { url: checkoutUrl };
    }),

  // Create Alunta Portal session
  createPortalSession: orgAdminProcedure.mutation(async ({ ctx }) => {
    const userId = ctx.session.user.id;

    const subscription = await resolveActiveSubscription(
      ctx.db,
      ctx.orgId,
      userId,
    );

    assertNotStoreManaged(subscription);
    if (!subscription?.aluntaCustomerId) {
      throw badRequest(
        await tr("serverErrors", "subscription.noActiveAddPayment"),
      );
    }

    const portal = await alunta.portalLinks.create({
      customer_uuid: subscription.aluntaCustomerId,
    });

    return { url: portal.data.url };
  }),

  // Change plan interval via Alunta API
  changePlan: orgAdminProcedure
    .input(z.object({ billingCycle: z.enum(["monthly", "yearly"]) }))
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;
      await assertCheckoutAvailable(ctx.db, userId);

      const subscription = await resolveActiveSubscription(
        ctx.db,
        ctx.orgId,
        userId,
      );

      assertNotStoreManaged(subscription);
      if (!subscription?.aluntaSubscriptionId) {
        throw badRequest(await tr("serverErrors", "subscription.noActive"));
      }

      const interval = input.billingCycle === "yearly" ? 12 : 1;

      await alunta.subscriptions.changeInterval(
        subscription.aluntaSubscriptionId,
        interval,
      );

      // Optimistic local update
      await ctx.db
        .update(subscriptions)
        .set({
          billingCycle: input.billingCycle,
          updatedAt: new Date(),
        })
        .where(eq(subscriptions.id, subscription.id));

      return { success: true };
    }),

  // Cancel subscription (at period end). Årsag og fritekst (#1292) er
  // valgfrie, så ældre klienter kan opsige uden. Friteksten logges aldrig.
  cancel: orgAdminProcedure
    .input(cancelInputSchema)
    .mutation(async ({ ctx, input }) => {
      if (input) await assertSameOrganization(input.organizationId, ctx.orgId);
      const userId = ctx.session.user.id;
      const now = new Date();

      const subscription = await resolveActiveSubscription(
        ctx.db,
        ctx.orgId,
        userId,
      );

      assertNotStoreManaged(subscription);
      if (!subscription?.aluntaSubscriptionId) {
        throw badRequest(await tr("serverErrors", "subscription.noActive"));
      }

      // Er planen allerede slut, er der kun ekstra pladser at stoppe.
      const planOver = subscription.status === "canceled";
      const result = await cancelPlanAndSeats(
        ctx.db,
        subscription,
        planOver ? null : subscription.aluntaSubscriptionId,
      );
      if (!result.ok) {
        const key =
          result.failed === "seats"
            ? "cancelSeatsFailed"
            : result.failed === "lookup"
              ? "cancelNothingDone"
              : result.seatsStopped > 0
                ? "cancelPlanFailedSeatsStopped"
                : "cancelPlanFailed";
        throw new TRPCError({
          code: "BAD_GATEWAY",
          message: await tr("serverErrors", `subscription.${key}`),
        });
      }
      const done = {
        success: true,
        needsReview: result.needsReview,
        seatsStopping: result.seatsStopping,
        unpaid: false,
      };
      if (planOver) {
        await trySyncPaidSeatsOnFree(ctx.db, subscription);
        return done;
      }

      const periodEnd =
        futureEndDate(result.plan, now) ?? subscription.currentPeriodEnd;

      const [saved] = await ctx.db
        .update(subscriptions)
        .set({
          cancelAtPeriodEnd: true,
          canceledAt: subscription.cancelAtPeriodEnd
            ? (subscription.canceledAt ?? now)
            : now,
          currentPeriodEnd: periodEnd,
          updatedAt: now,
        })
        .where(eq(subscriptions.id, subscription.id))
        .returning({ status: subscriptions.status });
      // Opsagt med en ubetalt faktura: Aluntas besked sætter kontoen på Gratis
      // i stedet for at lade den løbe til slutdatoen (#1763). Beskeden kan være
      // kommet før os, og fakturaen kan være betalt imens.
      const unpaid =
        saved?.status === "past_due" ||
        (saved?.status === "canceled" && subscription.status === "past_due");
      // Pladser, der er betalt længere end planen, kan bruges på Gratis. Først
      // efter at rækken er gemt: opslaget hos Alunta tager tid, og en
      // genaktivering imens må ikke blive overskrevet som opsagt.
      await trySyncPaidSeatsOnFree(ctx.db, subscription);
      // Planen er opsagt, men bekræft intet, før pladserne også er det. Et nyt
      // klik gør resten færdigt og sender bekræftelsen.
      if (result.seatsUnconfirmed) {
        throw new TRPCError({
          code: "BAD_GATEWAY",
          message: await tr("serverErrors", "subscription.stopSeatsFailed"),
        });
      }
      // Årsagens tidspunkt sættes én gang pr. opsigelse og afgør, hvem der
      // sender bekræftelsen: et dobbeltklik eller et nyt forsøg sender ikke
      // en til.
      const first = await ctx.db
        .update(subscriptions)
        .set(cancellationReasonFields(input, now))
        .where(
          and(
            eq(subscriptions.id, subscription.id),
            // Er planen genaktiveret imens, er der intet at bekræfte.
            eq(subscriptions.cancelAtPeriodEnd, true),
            isNull(subscriptions.cancellationReasonAt),
          ),
        )
        .returning({ id: subscriptions.id });
      if (first.length === 0) return { ...done, unpaid };

      // Send cancellation confirmation email
      try {
        const user = await ctx.db.query.users.findFirst({
          where: eq(users.id, userId),
          columns: { email: true, name: true },
        });

        if (user?.email) {
          const mb = await resolveMailBrand({ userId });
          const mailLocale = await getRecipientLocale({
            userId,
            fallback: mb?.locale,
          });
          const endDate = periodEnd
            ? new Date(periodEnd).toLocaleDateString(toIntlLocale(mailLocale), {
                day: "numeric",
                month: "long",
                year: "numeric",
                timeZone: "Europe/Copenhagen",
              })
            : await tr(
                "serverMisc",
                "mailFallbacks.endOfPeriod",
                undefined,
                mailLocale,
              );

          await sendCancellationConfirmedEmail({
            to: user.email,
            userName: user.name || "bruger",
            endDate,
            unpaid: unpaid
              ? {
                  // Lukket allerede, eller ingen slutdato: så er der ingen
                  // adgang at beholde ved at betale.
                  canKeepAccess:
                    saved?.status === "past_due" &&
                    result.plan?.end_reason !== "payment_failure" &&
                    futureEndDate(result.plan, now) !== null,
                  subscriptionUrl: `${mb?.appUrl ?? getAppUrl()}/dashboard/settings/subscription`,
                }
              : undefined,
            // Er pladserne ikke stoppet endnu, nævnes de ikke. Siden viser det.
            paidSeats: result.seatsStopping
              ? []
              : await paidSeatsAfterPlan(
                  ctx.db,
                  ctx.orgId,
                  // Ubetalt begynder Gratis nu, ikke på slutdatoen.
                  unpaid ? now : periodEnd,
                ),
            userId,
          });
        }
      } catch (err) {
        console.error("Failed to send cancellation email:", err);
      }

      return { ...done, unpaid };
    }),

  // Slutdatoerne for planen og de ekstra pladser, før kunden bekræfter.
  cancellationPreview: orgAdminProcedure.query(async ({ ctx }) => {
    const subscription = await resolveActiveSubscription(
      ctx.db,
      ctx.orgId,
      ctx.session.user.id,
    );
    if (
      !subscription?.aluntaSubscriptionId ||
      isStoreManaged(subscription) ||
      subscription.cancelAtPeriodEnd ||
      subscription.status === "canceled"
    ) {
      return null;
    }
    try {
      return {
        ...(await previewCancellation(
          ctx.db,
          subscription,
          subscription.aluntaSubscriptionId,
        )),
        // Går til Gratis, når opsigelsen er behandlet (#1763).
        unpaid: subscription.status === "past_due",
      };
    } catch {
      throw new TRPCError({
        code: "BAD_GATEWAY",
        message: await tr("serverErrors", "subscription.seatsLookupFailed"),
      });
    }
  }),

  // Ekstra pladser hos Alunta: fornyes de stadig, eller er de på vej ud?
  seatAddOns: orgAdminProcedure.query(async ({ ctx }) => {
    const subscription = await resolveActiveSubscription(
      ctx.db,
      ctx.orgId,
      ctx.session.user.id,
    );
    if (!subscription?.aluntaSubscriptionId || isStoreManaged(subscription)) {
      return null;
    }
    try {
      return await seatAddOnStatus(
        ctx.db,
        subscription,
        subscription.canceledAt,
      );
    } catch {
      throw new TRPCError({
        code: "BAD_GATEWAY",
        message: await tr("serverErrors", "subscription.seatsLookupFailed"),
      });
    }
  }),

  // Stop fornyelsen af de ekstra pladser alene. Planen røres aldrig, heller
  // ikke når knappen trykkes i en forældet fane (#1683).
  stopSeats: orgAdminProcedure
    .input(seatsInputSchema)
    .mutation(async ({ ctx, input }) => {
      await assertSameOrganization(input.organizationId, ctx.orgId);
      const subscription = await resolveActiveSubscription(
        ctx.db,
        ctx.orgId,
        ctx.session.user.id,
      );
      assertNotStoreManaged(subscription);
      if (!subscription?.aluntaSubscriptionId) {
        throw badRequest(await tr("serverErrors", "subscription.noActive"));
      }
      const result = await cancelPlanAndSeats(ctx.db, subscription, null);
      if (!result.ok) {
        throw new TRPCError({
          code: "BAD_GATEWAY",
          message: await tr("serverErrors", "subscription.stopSeatsFailed"),
        });
      }
      await trySyncPaidSeatsOnFree(ctx.db, subscription);
      return {
        success: true,
        needsReview: result.needsReview,
        seatsStopping: result.seatsStopping,
      };
    }),

  // Behold pladser, kunden selv har stoppet, mens planen løber. Genoptager
  // aldrig planen, og kun pladser, der er bevis for (#1683).
  keepSeats: orgAdminProcedure
    .input(seatsInputSchema)
    .mutation(async ({ ctx, input }) => {
      await assertSameOrganization(input.organizationId, ctx.orgId);
      const subscription = await resolveActiveSubscription(
        ctx.db,
        ctx.orgId,
        ctx.session.user.id,
      );
      assertNotStoreManaged(subscription);
      const planRuns =
        !!subscription?.aluntaSubscriptionId &&
        isLiveAluntaStatus(subscription.status) &&
        !subscription.cancelAtPeriodEnd;
      let result: KeepSeatsResult = "not_allowed";
      if (subscription && planRuns) {
        try {
          result = await keepSeats(ctx.db, subscription);
        } catch {
          throw new TRPCError({
            code: "BAD_GATEWAY",
            message: await tr("serverErrors", "subscription.seatsLookupFailed"),
          });
        }
      }
      if (result === "not_allowed" || result === "ended") {
        throw badRequest(
          await tr("serverErrors", "subscription.seatsNotResumable"),
        );
      }
      if (result !== "resumed") {
        const key = {
          failed: "reactivateSeatsFailed",
          plan_unknown: "seatsLookupFailed",
          may_renew: "stopSeatsFailed",
        }[result];
        throw new TRPCError({
          code: "BAD_GATEWAY",
          message: await tr("serverErrors", `subscription.${key}`),
        });
      }
      return { success: true };
    }),

  // Anmodning om pause i 1-2 måneder i stedet for at opsige (#1292). Ingen
  // ændring hos Alunta eller Stripe: et flag på abonnementet og en mail til
  // administratoren, der sætter pausen op manuelt. Kunden får en kvittering.
  requestPause: orgAdminProcedure
    .input(pauseInputSchema)
    .mutation(async ({ ctx, input }) => {
      await assertSameOrganization(input.organizationId, ctx.orgId);
      const userId = ctx.session.user.id;
      const brand = await accountBrand(ctx.db, userId);
      const subscription = await resolveActiveSubscription(
        ctx.db,
        ctx.orgId,
        userId,
        { stripe: isStripeBillingBrand(brand) },
      );
      if (
        !subscription ||
        !canRequestPause(subscription, {
          stripe: isStripeBillingBrand(brand),
        })
      ) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: await tr("serverErrors", "subscription.noActive"),
        });
      }
      const user = await ctx.db.query.users.findFirst({
        where: eq(users.id, userId),
        columns: { email: true, name: true },
      });
      if (!user?.email) {
        throw new Error(await tr("serverErrors", "common.userNotFound"));
      }
      const recipient = getFeedbackRecipient();
      if (!recipient) {
        throw new Error(await tr("serverErrors", "subscription.requestFailed"));
      }
      const previous = {
        pauseRequestedAt: subscription.pauseRequestedAt ?? null,
        pauseRequestedMonths: subscription.pauseRequestedMonths ?? null,
      };

      return requestSubscriptionPause(input.months as PauseMonths, {
        now: new Date(),
        claim: async ({ months, now, since }) => {
          const claimed = await ctx.db
            .update(subscriptions)
            .set({
              pauseRequestedAt: now,
              pauseRequestedMonths: months,
              updatedAt: now,
            })
            .where(
              and(
                eq(subscriptions.id, subscription.id),
                or(
                  isNull(subscriptions.pauseRequestedAt),
                  lt(subscriptions.pauseRequestedAt, since),
                ),
              ),
            )
            .returning({ id: subscriptions.id });
          return claimed.length > 0;
        },
        release: async (now) => {
          await ctx.db
            .update(subscriptions)
            .set(previous)
            .where(
              and(
                eq(subscriptions.id, subscription.id),
                eq(subscriptions.pauseRequestedAt, now),
              ),
            );
        },
        notifyAdmin: async (months) => {
          try {
            await sendPauseRequestAdminEmail({
              recipient,
              user,
              userId,
              brand,
              stripeBilling: isStripeBillingBrand(brand),
              months,
              subscription,
            });
          } catch {
            console.error("Failed to send pause request to admin", {
              subscriptionId: subscription.id,
            });
            throw new Error(
              await tr("serverErrors", "subscription.requestFailed"),
            );
          }
        },
        notifyCustomer: async (months) => {
          const mb = await resolveMailBrand({ userId });
          await sendPauseRequestedEmail({
            to: user.email,
            userName: user.name || user.email,
            months,
            subscriptionUrl: `${mb?.appUrl ?? getAppUrl()}/dashboard/settings/subscription`,
            userId,
          });
        },
        logError: (message) =>
          console.error(message, { subscriptionId: subscription.id }),
      });
    }),

  // Genaktivér en opsagt plan. Pladserne følger kun med, når siden har vist
  // kunden det (`includeSeats`), og der er bevis for dem.
  reactivate: orgAdminProcedure
    .input(reactivateInputSchema)
    .mutation(async ({ ctx, input }) => {
      if (input) await assertSameOrganization(input.organizationId, ctx.orgId);
      const userId = ctx.session.user.id;

      const subscription = await resolveActiveSubscription(
        ctx.db,
        ctx.orgId,
        userId,
      );

      assertNotStoreManaged(subscription);
      if (!subscription?.aluntaSubscriptionId) {
        throw badRequest(await tr("serverErrors", "subscription.none"));
      }

      const result = await reactivatePlanAndSeats(
        ctx.db,
        subscription,
        subscription.aluntaSubscriptionId,
        subscription.canceledAt,
        { includeSeats: input?.includeSeats ?? false },
      );
      if (!result.ok) {
        throw new TRPCError({
          code: "BAD_GATEWAY",
          message: await tr(
            "serverErrors",
            result.seatsMayRenew
              ? "subscription.stopSeatsFailed"
              : result.notSaved
                ? "subscription.reactivateNotSaved"
                : "subscription.reactivateFailed",
          ),
        });
      }

      await ctx.db
        .update(subscriptions)
        .set({
          cancelAtPeriodEnd: false,
          canceledAt: null,
          // Genaktiveret: opsigelsen tæller ikke længere i admin-digesten, og
          // en senere opsigelse får sit eget tidspunkt (#1292).
          ...CLEARED_CANCELLATION_FIELDS,
          updatedAt: new Date(),
        })
        .where(eq(subscriptions.id, subscription.id));

      // Planen løber igen, men pladserne slutter: sig det, og lad kunden prøve
      // igen fra siden.
      if (result.seatsFailed > 0) {
        throw new TRPCError({
          code: "BAD_GATEWAY",
          message: await tr(
            "serverErrors",
            "subscription.reactivateSeatsFailed",
          ),
        });
      }
      return {
        success: true,
        seatsGone: result.seatsGone,
        seatsUnknown: result.seatsUnknown,
      };
    }),

  // Get invoice history from Alunta
  // Financial detail reads are admin-only: a regular team member shouldn't see
  // the org's invoice amounts, discounts or billing metadata. (Solo users pass
  // orgAdminProcedure — they're their own owner.)
  getInvoiceHistory: orgAdminProcedure.query(async ({ ctx }) => {
    const userId = ctx.session.user.id;

    const subscription = await resolveActiveSubscription(
      ctx.db,
      ctx.orgId,
      userId,
    );

    if (!subscription?.aluntaCustomerId) return [];

    try {
      const response = await alunta.invoices.list({
        customer_uuid: subscription.aluntaCustomerId,
      });

      // Alunta can ignore filters; keep only the account's own invoices.
      const customerId = subscription.aluntaCustomerId;
      return response.data
        .filter((inv) => isOwnAluntaInvoice(inv, customerId))
        .map(toInvoiceHistoryItem);
    } catch {
      // Fallback to empty if API fails
      return [];
    }
  }),

  // The PDF of one of the account's own Alunta invoices, base64-encoded.
  getInvoicePdf: orgAdminProcedure
    .input(z.object({ id: z.string().regex(/^[0-9a-f-]{36}$/i) }))
    .mutation(async ({ ctx, input }) => {
      const subscription = await resolveActiveSubscription(
        ctx.db,
        ctx.orgId,
        ctx.session.user.id,
      );
      const customerId = subscription?.aluntaCustomerId;
      if (!customerId) throw new TRPCError({ code: "NOT_FOUND" });

      const { data: invoice } = await alunta.invoices
        .get(input.id)
        .catch((err: unknown) => {
          const notFound = err instanceof AluntaApiError && err.status === 404;
          throw new TRPCError({ code: notFound ? "NOT_FOUND" : "BAD_GATEWAY" });
        });
      if (!isOwnAluntaInvoice(invoice, customerId)) {
        throw new TRPCError({ code: "NOT_FOUND" });
      }

      const pdf = await alunta.invoices.pdf(input.id).catch(() => {
        throw new TRPCError({ code: "BAD_GATEWAY" });
      });
      const number = aluntaInvoiceNumber(invoice);
      return {
        filename: `faktura-${number ?? input.id}.pdf`,
        base64: Buffer.from(pdf).toString("base64"),
      };
    }),

  // Get upcoming and recent transactions from Alunta
  getTransactions: orgAdminProcedure.query(async ({ ctx }) => {
    const userId = ctx.session.user.id;

    const subscription = await resolveActiveSubscription(
      ctx.db,
      ctx.orgId,
      userId,
    );

    if (!subscription?.aluntaSubscriptionId) return [];

    try {
      const response = await alunta.transactions.list({
        membership_uuid: subscription.aluntaSubscriptionId,
        per_page: "20",
      });

      return response.data.map((tx) => ({
        id: tx.uuid,
        price: tx.price,
        currency: tx.currency,
        periodStart: tx.period_start,
        periodEnd: tx.period_end,
        isInvoiced: tx.is_invoiced,
        planName: tx.plan.name,
      }));
    } catch {
      return [];
    }
  }),

  // Get usage/ROI stats (local DB — no external API needed)
  getUsageStats: moduleReadProcedure("invoices").query(async ({ ctx }) => {
    const userId = ctx.session.user.id;

    const subscription = await resolveActiveSubscription(
      ctx.db,
      ctx.orgId,
      userId,
    );

    // Calculate total cost paid for TimeTrack
    let totalCost = 0;
    if (subscription) {
      const createdAt = subscription.createdAt;
      const now = new Date();
      const monthsActive = Math.max(
        0,
        (now.getFullYear() - createdAt.getFullYear()) * 12 +
          (now.getMonth() - createdAt.getMonth()),
      );

      const trialMonths = subscription.isTrial ? 1 : 0;
      const promoMonths = subscription.promoMonthsFree || 0;
      const paidMonths = Math.max(0, monthsActive - trialMonths - promoMonths);

      // Real monthly cost: tier + seats, monthly-normalised, minus discount —
      // not the hardcoded solo price. So a team customer's ROI reflects what
      // they actually pay.
      const discountPct = subscription.discountPercent || 0;
      const monthlyPrice =
        monthlyListPriceForSubscription(subscription) * (1 - discountPct / 100);
      totalCost = Math.round(paidMonths * monthlyPrice);
    }

    // Calculate total tracked value
    const trackedResult = await ctx.db
      .select({
        totalValue: sql<string>`COALESCE(SUM(
          CAST(${timeEntries.hours} AS numeric) *
          CAST(COALESCE(${timeEntries.billableRate}, '0') AS numeric)
        ), 0)`,
      })
      .from(timeEntries)
      .where(
        and(
          ctx.orgId
            ? eq(timeEntries.organizationId, ctx.orgId)
            : eq(timeEntries.userId, userId),
          revenueFilter(),
        ),
      );

    const totalTrackedValue = Math.round(
      Number.parseFloat(trackedResult[0]?.totalValue || "0"),
    );

    // Calculate total invoiced
    const invoicedResult = await ctx.db
      .select({
        total: sql<string>`COALESCE(SUM(CAST(${invoices.amount} AS numeric)), 0)`,
      })
      .from(invoices)
      .where(
        ctx.orgId
          ? eq(invoices.organizationId, ctx.orgId)
          : eq(invoices.userId, userId),
      );

    const totalInvoiced = Math.round(
      Number.parseFloat(invoicedResult[0]?.total || "0"),
    );

    // Calculate total paid invoices
    const paidResult = await ctx.db
      .select({
        total: sql<string>`COALESCE(SUM(CAST(${invoices.amount} AS numeric)), 0)`,
      })
      .from(invoices)
      .where(
        and(
          ctx.orgId
            ? eq(invoices.organizationId, ctx.orgId)
            : eq(invoices.userId, userId),
          eq(invoices.status, "paid"),
        ),
      );

    const totalPaidInvoices = Math.round(
      Number.parseFloat(paidResult[0]?.total || "0"),
    );

    const roiMultiplier =
      totalCost > 0 ? Math.round((totalInvoiced / totalCost) * 10) / 10 : 0;

    return {
      totalCost,
      totalTrackedValue,
      totalInvoiced,
      totalPaidInvoices,
      roiMultiplier,
    };
  }),

  // Request trial extension (sends email to admin)
  requestTrialExtension: protectedProcedure.mutation(async ({ ctx }) => {
    const userId = ctx.session.user.id;

    const user = await ctx.db.query.users.findFirst({
      where: eq(users.id, userId),
      columns: { email: true, name: true },
    });

    const subscription = await resolveActiveSubscription(
      ctx.db,
      ctx.orgId,
      userId,
    );

    if (!user?.email)
      throw new Error(await tr("serverErrors", "common.userNotFound"));

    try {
      const [
        { resend, DEFAULT_FROM_EMAIL },
        { renderEmail },
        { AdminNotificationEmail },
        react,
      ] = await Promise.all([
        import("@/lib/resend"),
        import("@/lib/email/render-email"),
        import("@/components/email/AdminNotificationEmail"),
        import("react"),
      ]);
      const recipient = getFeedbackRecipient();
      if (!recipient) {
        throw new Error(st("subscription.feedbackEmailMissing"));
      }
      // Mailen går til administratoren: hans sprog.
      const [{ mailT }, { getRecipientLocale }, { toIntlLocale }] =
        await Promise.all([
          import("@/lib/email/locale"),
          import("@/lib/email/recipient-locale"),
          import("@/i18n/format-locale"),
        ]);
      const adminLocale = await getRecipientLocale({ email: recipient });
      const mt = mailT("emailsReports", adminLocale);
      const dato = (d: Date | string | null | undefined) =>
        d
          ? new Date(d).toLocaleDateString(toIntlLocale(adminLocale), {
              timeZone: "Europe/Copenhagen",
            })
          : mt("admin.trialRequestUnknown");
      const { html, text } = await renderEmail(
        react.createElement(AdminNotificationEmail, {
          locale: adminLocale,
          eventTitle: mt("admin.trialRequestTitle"),
          rows: [
            {
              label: mt("admin.trialRequestUser"),
              value: `${user.name || mt("admin.trialRequestNoName")} (${user.email})`,
            },
            { label: mt("admin.trialRequestUserId"), value: userId },
            {
              label: mt("admin.trialRequestStatus"),
              value: subscription?.status || mt("admin.trialRequestUnknown"),
            },
            {
              label: mt("admin.trialRequestEnds"),
              value: dato(subscription?.trialEndsAt),
            },
            {
              label: mt("admin.trialRequestCreated"),
              value: dato(subscription?.createdAt),
            },
          ],
        }),
      );
      await resend.emails.send({
        from: DEFAULT_FROM_EMAIL,
        to: recipient,
        subject: mt("admin.trialRequestSubject", {
          user: user.name || user.email,
        }),
        html,
        text,
      });
    } catch (err) {
      console.error("Failed to send trial extension request:", err);
      throw new Error(await tr("serverErrors", "subscription.requestFailed"));
    }

    return { success: true };
  }),

  // Get active discounts from Alunta for the current subscription
  getDiscounts: orgAdminProcedure.query(async ({ ctx }) => {
    const userId = ctx.session.user.id;

    const subscription = await resolveActiveSubscription(
      ctx.db,
      ctx.orgId,
      userId,
    );

    if (!subscription?.aluntaSubscriptionId) return [];

    try {
      const response = await alunta.subscriptions.listDiscounts(
        subscription.aluntaSubscriptionId,
      );

      return response.data;
    } catch {
      return [];
    }
  }),

  // Get subscription metadata from Alunta
  getSubscriptionMetadata: orgAdminProcedure.query(async ({ ctx }) => {
    const userId = ctx.session.user.id;

    const subscription = await resolveActiveSubscription(
      ctx.db,
      ctx.orgId,
      userId,
    );

    if (!subscription?.aluntaSubscriptionId) return null;

    try {
      const response = await alunta.subscriptions.get(
        subscription.aluntaSubscriptionId,
      );

      return response.data.metadata;
    } catch {
      return null;
    }
  }),
});

/**
 * Mail til administratoren om en pause-anmodning (#1292), i samme form som
 * anmodningen om længere prøveperiode. Kun tekniske felter og kundens
 * kontaktoplysninger; ingen fritekst.
 */
async function sendPauseRequestAdminEmail(args: {
  recipient: string;
  user: { email: string; name: string | null };
  userId: string;
  brand: string;
  /** Brandet faktureres via Stripe (TimeWren); ellers Alunta. */
  stripeBilling: boolean;
  months: number;
  subscription: {
    planTier: string | null;
    billingCycle: string | null;
    currentPeriodEnd: Date | null;
    aluntaSubscriptionId: string | null;
    stripeSubscriptionId: string | null;
  };
}) {
  const [
    { resend, DEFAULT_FROM_EMAIL },
    { renderEmail },
    { AdminNotificationEmail },
    react,
    { mailT },
  ] = await Promise.all([
    import("@/lib/resend"),
    import("@/lib/email/render-email"),
    import("@/components/email/AdminNotificationEmail"),
    import("react"),
    import("@/lib/email/locale"),
  ]);
  const { recipient, user, userId, subscription: sub } = args;
  // Mailen går til administratoren: administratorens sprog.
  const adminLocale = await getRecipientLocale({ email: recipient });
  const mt = mailT("emailsReports", adminLocale);
  // Udbyderen følger brandet; på TimeTrack er et Stripe-id historisk.
  const provider = args.stripeBilling
    ? `Stripe (${sub.stripeSubscriptionId})`
    : `Alunta (${sub.aluntaSubscriptionId})`;
  const { html, text } = await renderEmail(
    react.createElement(AdminNotificationEmail, {
      locale: adminLocale,
      eventTitle: mt("admin.pauseRequestTitle"),
      rows: [
        {
          label: mt("admin.trialRequestUser"),
          value: `${user.name || mt("admin.trialRequestNoName")} (${user.email})`,
        },
        { label: mt("admin.trialRequestUserId"), value: userId },
        {
          label: mt("admin.pauseRequestMonths"),
          value: mt("admin.pauseMonthsValue", { months: args.months }),
        },
        {
          label: mt("admin.pauseRequestPlan"),
          value: `${sub.planTier ?? mt("admin.trialRequestUnknown")}, ${sub.billingCycle ?? ""}`,
        },
        { label: mt("admin.pauseRequestBrand"), value: args.brand },
        { label: mt("admin.pauseRequestProvider"), value: provider },
        {
          label: mt("admin.pauseRequestPeriodEnd"),
          value: sub.currentPeriodEnd
            ? new Date(sub.currentPeriodEnd).toLocaleDateString(
                toIntlLocale(adminLocale),
                { timeZone: "Europe/Copenhagen" },
              )
            : mt("admin.trialRequestUnknown"),
        },
        {
          label: mt("admin.pauseRequestNext"),
          value: mt("admin.pauseRequestHint"),
        },
      ],
    }),
  );
  const result = await resend.emails.send({
    from: DEFAULT_FROM_EMAIL,
    to: recipient,
    subject: mt("admin.pauseRequestSubject", { user: user.name || user.email }),
    html,
    text,
  });
  if (result.error) throw new Error("Resend API error");
}
