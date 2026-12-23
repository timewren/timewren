import { and, eq, inArray, isNull, lt, not, or } from "drizzle-orm";
import { isBillingEnabled } from "@/lib/billing/billing-enabled";
import { FREE_TIER_SUBSCRIPTION_FIELDS } from "@/lib/billing/plan-limits";
import { isTimewrenStripeEnabled } from "@/lib/billing/timewren-stripe";
import { timewrenStripeRow } from "@/lib/billing/timewren-trial-rows";
import {
  deliverTrialExpiredNotices,
  queueTrialExpiredNotice,
} from "@/lib/billing/trial-expired-notice";
import { withCronLogging } from "@/lib/cron/log-cron-run";
import { db } from "@/lib/db";
import { subscriptions } from "@/lib/db/schema";
import { notStoreManaged } from "@/lib/store-billing/persist";
import { type CronFailure, captureCronErrors } from "@/lib/utils/sentry";

// Cron schedule: 0 2 * * * (every day at 02:00)
//
// Reverse trial: once a trial's trial_ends_at is in the past AND it never
// completed checkout (no alunta_subscription_id), the subscription drops to
// the permanent Gratis-tier (status + planTier "free", FREE_MAX_SEATS seats)
// instead of hitting a paywall. All data is kept; the user can upgrade any
// time via Alunta checkout, at which point the webhook flips status to
// `active` and sets the paid tier.
//
// Teams land on Gratis too (Mads 1/10-2026: Gratis = 3 brugere). If the org
// has more members than Gratis allows, the owner and the next members in line
// keep access and the rest are locked until the owner upgrades — see
// freeSeatHolderIds / hasActiveSubscription. Orgs that were parked on
// `trial_expired` by the earlier rule (2+ members → paywall) are moved to
// Gratis by the same run.
//
// Each downgraded trial gets one "your trial has ended, you are on Gratis"
// mail to the org's current owner. It is queued in email_delivery_logs
// (status "pending") in the same transaction as the downgrade and sent by
// deliverTrialExpiredNotices, which retries for 7 days and dedupes per
// subscription. It is skipped if the row is no longer on Gratis when the
// queue runs (the owner bought a plan) or the org has no owner. Plan, owner
// and earlier sends are checked again in the update that hands the mail to
// the transport, and a send with an unknown outcome is never repeated with a
// new idempotency key, so it never arrives twice. Expired manual access
// (isTrial false) gets no mail. The
// in-app TrialExpiredWall still shows the same news on the next visit.

const STRIPE_TRIAL_GRACE_MS = 3 * 24 * 60 * 60 * 1000;

export const GET = withCronLogging("trial-expire", async (_request) => {
  // Uden betalingsudbyder (selvhost) findes ingen planer eller prøveperioder
  if (!isBillingEnabled()) {
    return {
      itemsProcessed: 0,
      itemsSucceeded: 0,
      metadata: { skipped: "billing-disabled" },
    };
  }

  const now = new Date();

  // TimeWren Cloud (Stripe): Stripe afslutter selv prøven og opkræver, og
  // webhooken skriver den nye status. Rør kun en TimeWren-Stripe-række, hvis
  // den stadig står som prøve STRIPE_TRIAL_GRACE_MS efter prøvens slutning.
  // Kun når TimeWren-betalingen er slået til, og kun TimeWren-organisationers
  // rækker: TimeTrack-rækker med et historisk Stripe-id er som før.
  const stripeCutoff = new Date(now.getTime() - STRIPE_TRIAL_GRACE_MS);

  const unpaidExpiredFilter = and(
    isNull(subscriptions.aluntaSubscriptionId),
    // Betalt i appen: butikken styrer rækken, aldrig nedgradér den her.
    notStoreManaged(),
    isTimewrenStripeEnabled()
      ? or(
          not(timewrenStripeRow()),
          lt(subscriptions.trialEndsAt, stripeCutoff),
        )
      : undefined,
    or(
      and(
        eq(subscriptions.status, "trialing"),
        lt(subscriptions.trialEndsAt, now),
      ),
      eq(subscriptions.status, "trial_expired"),
    ),
  );

  const downgraded = await db.transaction(async (tx) => {
    // The state before the downgrade decides the mail: time-limited manual
    // access (admin, isTrial false) also ends here, but it was never a trial.
    const candidates = await tx
      .select({
        id: subscriptions.id,
        isTrial: subscriptions.isTrial,
        status: subscriptions.status,
      })
      .from(subscriptions)
      .where(unpaidExpiredFilter);
    if (candidates.length === 0) return [];

    // The filter is evaluated in the update itself, so a checkout that lands
    // mid-run (sets alunta_subscription_id / status) is never downgraded.
    const rows = await tx
      .update(subscriptions)
      .set({ ...FREE_TIER_SUBSCRIPTION_FIELDS, updatedAt: now })
      .where(
        and(
          unpaidExpiredFilter,
          inArray(
            subscriptions.id,
            candidates.map((c) => c.id),
          ),
        ),
      )
      .returning({ id: subscriptions.id, userId: subscriptions.userId });

    // Queue the owner's mail in the same transaction (#1290), so a downgrade
    // is never stored without it, even if Resend is down right now.
    const before = new Map(candidates.map((c) => [c.id, c]));
    for (const row of rows) {
      const prev = before.get(row.id);
      if (prev && (prev.isTrial || prev.status === "trial_expired")) {
        await queueTrialExpiredNotice(tx, row);
      }
    }
    return rows;
  });

  // Tell the owner: what changed, who is paused, one button to the plans.
  // Sends everything in the queue, also mails an earlier run (or the Stripe
  // webhook) could not deliver; a failed one stays queued for the next run.
  const errors: CronFailure[] = [];
  const mail = await deliverTrialExpiredNotices(now, errors);
  captureCronErrors(errors, "/api/cron/trial-expire");

  return {
    itemsProcessed: downgraded.length,
    itemsSucceeded: downgraded.length,
    itemsFailed: mail.failed,
    metadata: {
      downgradedToFree: downgraded.map((e) => e.id),
      mail_sent: mail.sent,
      mail_skipped: mail.skipped,
      mail_retry: mail.failed,
      mail_given_up: mail.expired,
      ...(errors.length > 0 && { errors }),
    },
  };
});
