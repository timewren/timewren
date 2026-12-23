import { cancelOrphanedTimewrenSubscriptions } from "@/lib/billing/timewren-cancel";
import { compareTimewrenSubscriptions } from "@/lib/billing/timewren-compare";
import { isTimewrenStripeEnabled } from "@/lib/billing/timewren-stripe";
import { withCronLogging } from "@/lib/cron/log-cron-run";
import { db } from "@/lib/db";
import { notifyAdmin } from "@/lib/notifications/admin";
import { getStripe } from "@/lib/stripe";
import { captureRouteError } from "@/lib/utils/sentry";

/**
 * Én gang i døgnet (kørslen kl. 06:35 UTC): sammenlign Stripes abonnementer
 * med vores, og alarmér ved forskelle. Kun læsning; et menneske retter.
 * Ligger her frem for i sin egen cron, så ingen server skal have ny crontab.
 */
async function dailyComparison(now: Date) {
  if (now.getUTCHours() !== 6) return;
  try {
    const { paidWithoutAccess, accessWithoutPayment } =
      await compareTimewrenSubscriptions(db, getStripe(), now);
    if (paidWithoutAccess.length + accessWithoutPayment.length === 0) return;
    const reason = `Stripe og TimeWren er uenige: ${paidWithoutAccess.length} betaler uden adgang (${paidWithoutAccess.join(", ") || "ingen"}), ${accessWithoutPayment.length} har adgang uden abonnement i Stripe (${accessWithoutPayment.join(", ") || "ingen"}).`;
    void notifyAdmin("subscription_mismatch", { reason });
    captureRouteError(new Error("Stripe and TimeWren subscriptions differ"), {
      route: "/api/cron/timewren-orphan-subs",
      type: "cron",
      extra: { paidWithoutAccess, accessWithoutPayment },
    });
  } catch (error) {
    captureRouteError(error, {
      route: "/api/cron/timewren-orphan-subs",
      type: "cron",
    });
  }
}

// Cron schedule: 35 * * * * (hver time)
//
// Genforsøget for TimeWren-opsigelser ved sletning: sletningen af en konto
// eller organisation opsiger abonnementet i Stripe efter commit. Fejler
// Stripe dér (fx 503), eller betales et checkout fra en anden fane efter
// sletningen, findes abonnementet stadig i Stripe med et organisations-id,
// der ikke findes mere. Denne afstemning opsiger dem, indtil Stripe
// bekræfter, og den udløber åbne TimeWren-checkouts for slettede
// organisationer. Uden STRIPE_SECRET_KEY (selvhost): no-op.
export const GET = withCronLogging("timewren-orphan-subs", async () => {
  if (!isTimewrenStripeEnabled()) {
    return { itemsProcessed: 0, metadata: { skipped: "stripe-disabled" } };
  }
  await dailyComparison(new Date());
  const result = await cancelOrphanedTimewrenSubscriptions(db, getStripe());
  if (result.failed.length > 0 || result.failedCheckouts.length > 0) {
    captureRouteError(
      new Error(
        `${result.failed.length} TimeWren-abonnement(er) og ${result.failedCheckouts.length} checkout(s) for slettede organisationer kunne ikke stoppes i Stripe`,
      ),
      {
        route: "/api/cron/timewren-orphan-subs",
        type: "cron",
        extra: {
          subscriptionIds: result.failed,
          checkoutIds: result.failedCheckouts,
        },
      },
    );
  }
  return {
    itemsProcessed: result.orphaned + result.expiredCheckouts.length,
    itemsSucceeded: result.canceled.length + result.expiredCheckouts.length,
    itemsFailed: result.failed.length + result.failedCheckouts.length,
    metadata: result,
  };
});
