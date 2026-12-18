// Betaling på TimeWren Cloud med Stripe i EUR (docs/specs/timewren-cloud.md →
// "Betaling på TimeWren"). TimeTrack-konti afvises her og betaler via Alunta
// (subscription.ts), som er uændret.

import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { tr } from "@/i18n/server-text";
import { accountBrand } from "@/lib/auth/account-brand";
import {
  assertSameOrganization,
  assertStripeCheckoutAvailable,
  assertStripeCheckoutOrganization,
} from "@/lib/billing/assert-checkout";
import { isFreeSubscription } from "@/lib/billing/plan-limits";
import { countSeatUsage } from "@/lib/billing/seat-usage";
import {
  createTimewrenCheckout,
  createTimewrenPortal,
  hasLiveStripeSubscription,
  withTimewrenCheckoutLock,
} from "@/lib/billing/timewren-checkout";
import {
  isStripeBillingBrand,
  isTimewrenYearlyEnabled,
  TIMEWREN_TRIAL_DAYS,
  TIMEWREN_YEARLY_MONTHS,
} from "@/lib/billing/timewren-stripe";
import { appUrlForHost } from "@/lib/brands/app-url";
import { timewrenPlans } from "@/lib/brands/timewren-pricing";

import { getStripe } from "@/lib/stripe";
import { orgAdminProcedure, protectedProcedure, router } from "../trpc";
import { resolveActiveSubscription } from "./subscription";

/** Brandets app-URL ud fra requestens host (aldrig timetrack.dk). */
function brandAppUrl(headers: Headers | null | undefined): string {
  return appUrlForHost(headers?.get("host"));
}

const boundOrganization = z.string().min(1).max(100).nullable();

export const timewrenBillingRouter = router({
  /** Planer i EUR og kontoens abonnement til abonnementssiden. */
  overview: protectedProcedure.query(async ({ ctx }) => {
    const userId = ctx.session.user.id;
    const enabled = isStripeBillingBrand(await accountBrand(ctx.db, userId));
    if (!enabled) return { enabled: false as const };

    const sub = await resolveActiveSubscription(ctx.db, ctx.orgId, userId, {
      stripe: true,
    });
    const seatsInUse = ctx.orgId
      ? (await countSeatUsage(ctx.db, ctx.orgId)).total
      : 1;
    const isFree = !sub || isFreeSubscription(sub);
    return {
      enabled: true as const,
      // Sendes med checkout og portal, så de rammer netop denne organisation.
      organizationId: ctx.orgId ?? null,
      trialDays: TIMEWREN_TRIAL_DAYS,
      // Prøveperioden gives kun ved første abonnement.
      trialEligible: !sub?.stripeSubscriptionId,
      seatsInUse,
      // Årsbetaling kun når alle fire årspriser står i miljøet.
      yearlyAvailable: isTimewrenYearlyEnabled(),
      yearlyMonths: TIMEWREN_YEARLY_MONTHS,
      plans: timewrenPlans().map((p) => ({
        tier: p.tier,
        priceEur: p.monthly.EUR,
        yearlyPriceEur: p.yearly.EUR,
        perUser: p.perUser,
        minUsers: p.minUsers,
        maxUsers: p.maxUsers,
        maxActiveClients: p.maxActiveClients,
      })),
      current: {
        tier: isFree ? "free" : (sub?.planTier ?? "free"),
        status: sub?.status ?? "free",
        isFree,
        seatCount: sub?.seatCount ?? 1,
        billingCycle: isFree ? null : (sub?.billingCycle ?? null),
        cancelAtPeriodEnd: !!sub?.cancelAtPeriodEnd,
        currentPeriodEnd: sub?.currentPeriodEnd ?? null,
        trialEndsAt: sub?.status === "trialing" ? sub.trialEndsAt : null,
        hasLiveSubscription: hasLiveStripeSubscription(sub),
        canOpenPortal: !!sub?.stripeCustomerId,
      },
    };
  }),

  /** Stripe Checkout for en betalt plan. Kun ejer/admin. */
  checkout: orgAdminProcedure
    .input(
      z.object({
        tier: z.enum(["privat", "solo", "team", "business"]),
        seats: z.number().int().min(1).max(500).optional(),
        interval: z.enum(["month", "year"]).optional(),
        returnPath: z.string().max(200).optional(),
        organizationId: boundOrganization,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;
      await assertSameOrganization(input.organizationId, ctx.orgId);
      await assertStripeCheckoutAvailable(ctx.db, userId);
      const orgId = ctx.orgId;
      if (!orgId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: await tr("serverErrors", "subscription.noOrganization"),
        });
      }
      await assertStripeCheckoutOrganization(ctx.db, orgId);
      return createTimewrenCheckout({
        stripe: getStripe(),
        userId,
        orgId,
        appUrl: brandAppUrl(ctx.headers),
        withOrgLock: (fn) => withTimewrenCheckoutLock(ctx.db, orgId, fn),
        loadSub: (db) =>
          resolveActiveSubscription(db, orgId, userId, { stripe: true }),
        tier: input.tier,
        seats: input.seats,
        interval: input.interval,
        returnPath: input.returnPath,
      });
    }),

  /** Stripe-kundeportal: skift plan og sæder, kort, opsig, fakturaer. */
  portal: orgAdminProcedure
    .input(z.object({ organizationId: boundOrganization }))
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;
      await assertSameOrganization(input.organizationId, ctx.orgId);
      await assertStripeCheckoutAvailable(ctx.db, userId);
      return createTimewrenPortal({
        stripe: getStripe(),
        appUrl: brandAppUrl(ctx.headers),
        sub: await resolveActiveSubscription(ctx.db, ctx.orgId, userId, {
          stripe: true,
        }),
      });
    }),
});
