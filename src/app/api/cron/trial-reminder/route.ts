import { and, eq, gte, lte } from "drizzle-orm";
import { isBillingEnabled } from "@/lib/billing/billing-enabled";
import {
  MAX_REPORT_MS,
  reportMissedNotices,
  sendFirstPaymentNotices,
  startTimeLimit,
} from "@/lib/billing/first-payment-notice";
import { mailStart } from "@/lib/billing/mail-start";
import { deliverPlanEndNotices } from "@/lib/billing/plan-end-notice";
import { isTimewrenStripeEnabled } from "@/lib/billing/timewren-stripe";
import { timewrenStripeRow } from "@/lib/billing/timewren-trial-rows";
import { getAppUrl } from "@/lib/config";
import { withCronLogging } from "@/lib/cron/log-cron-run";
import { db } from "@/lib/db";
import { sentEmails, subscriptions, users } from "@/lib/db/schema";
import { sendTrialEndingEmail } from "@/lib/email/billing";
import { notStoreManaged } from "@/lib/store-billing/persist";
import { excludeTestOrganization, excludeTestUsers } from "@/lib/test-accounts";
import {
  type CronFailure,
  captureCronErrors,
  cronFailure,
} from "@/lib/utils/sentry";

// Cron schedule: 0 9 * * * (every day at 09:00 Europe/Copenhagen)
//
// Tells users that their trial ends in ~7 days or ~1 day, when they have
// not set up an Alunta subscription. A trial with an Alunta subscription
// gets one email from the drip-emails job instead, or, when
// FIRST_PAYMENT_NOTICE_FROM is set, the notices before the first payment
// (first-payment-notice.ts), which this job sends. When a notice cannot be sent,
// drip-emails falls back to its own email.
//
// Dedupe: each reminder cadence (7d / 1d) is its own email_type in
// sent_emails (written by withEmailLogging in sendTrialEndingEmail), so a user
// gets at most one of each across a trial.
//
// Also sends the two service mails to customers who cancelled: about seven days
// before the paid period ends and when it has ended (#1298). They are off until
// PLAN_END_NOTICE_FROM is set, see deliverPlanEndNotices.

interface ReminderWindow {
  templateKey: "trial_reminder_7d" | "trial_reminder_1d";
  minDaysBefore: number;
  maxDaysBefore: number;
}

const WINDOWS: ReminderWindow[] = [
  // 7-day reminder: trial ends in 6.5–7.5 days from now
  { templateKey: "trial_reminder_7d", minDaysBefore: 6.5, maxDaysBefore: 7.5 },
  // 1-day reminder: trial ends within 1.5 days. No lower bound beyond "not
  // over yet": a trial that was shortened to end today, or whose email failed
  // yesterday, still gets it. The dedupe below keeps it at one.
  { templateKey: "trial_reminder_1d", minDaysBefore: 0, maxDaysBefore: 1.5 },
];

export const GET = withCronLogging("trial-reminder", async (_request) => {
  // Uden betalingsudbyder (selvhost) findes ingen planer eller prøveperioder
  if (!isBillingEnabled()) {
    return {
      itemsProcessed: 0,
      itemsSucceeded: 0,
      metadata: { skipped: "billing-disabled" },
    };
  }

  const appUrl = getAppUrl();
  const upgradeUrl = `${appUrl}/dashboard/settings/subscription`;

  let sent7d = 0;
  let sent1d = 0;
  let skippedAlreadySent = 0;
  let skippedHasAlunta = 0;
  let skippedHasStripe = 0;
  const stripeTrials = isTimewrenStripeEnabled();
  let skippedDemo = 0;
  let failed = 0;

  const errors: CronFailure[] = [];
  const now = new Date();

  for (const window of WINDOWS) {
    const windowStart = new Date(now);
    windowStart.setTime(
      windowStart.getTime() + window.minDaysBefore * 24 * 60 * 60 * 1000,
    );
    const windowEnd = new Date(now);
    windowEnd.setTime(
      windowEnd.getTime() + window.maxDaysBefore * 24 * 60 * 60 * 1000,
    );

    // Pull trialing subs whose trial ends inside this window, with the
    // user joined for email + name + demo flag.
    const candidates = await db
      .select({
        subId: subscriptions.id,
        userId: subscriptions.userId,
        organizationId: subscriptions.organizationId,
        trialEndsAt: subscriptions.trialEndsAt,
        aluntaSubscriptionId: subscriptions.aluntaSubscriptionId,
        isTimewrenStripe: timewrenStripeRow(),
        userName: users.name,
        userEmail: users.email,
        isDemo: users.isDemo,
      })
      .from(subscriptions)
      .leftJoin(users, eq(subscriptions.userId, users.id))
      .where(
        and(
          eq(subscriptions.status, "trialing"),
          gte(subscriptions.trialEndsAt, windowStart),
          lte(subscriptions.trialEndsAt, windowEnd),
          // Betalt i appen: ingen opgraderingsmail med web-links.
          notStoreManaged(),
          excludeTestUsers(),
          excludeTestOrganization(subscriptions.organizationId),
        ),
      );

    for (const c of candidates) {
      // Skip demo accounts
      if (c.isDemo) {
        skippedDemo++;
        continue;
      }
      // A plan is chosen at Alunta, so "no plan, then Free" would be wrong.
      // drip-emails tells them (drip_upgrade_reminder).
      if (c.aluntaSubscriptionId) {
        skippedHasAlunta++;
        continue;
      }
      // TimeWren Cloud: kortet er registreret ved Stripe Checkout, og Stripe
      // opkræver selv ved prøvens udløb. "Vælg en plan, ellers Gratis" er
      // forkert her; varslet med beløb og dato sendes af Stripe-webhooken
      // (trial_will_end). Kun når TimeWren-betalingen er slået til, og kun for
      // TimeWren-organisationer: en TimeTrack-prøve med et historisk Stripe-id
      // får sin påmindelse som før.
      if (c.isTimewrenStripe && stripeTrials) {
        skippedHasStripe++;
        continue;
      }
      if (!c.userEmail) continue;

      // Dedupe: have we already sent this exact template to this user
      // in the past 30 days?
      const thirtyDaysAgo = new Date();
      thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
      const existing = await db
        .select({ id: sentEmails.id })
        .from(sentEmails)
        .where(
          and(
            eq(sentEmails.userId, c.userId),
            eq(sentEmails.emailType, window.templateKey),
            gte(sentEmails.sentAt, thirtyDaysAgo),
          ),
        )
        .limit(1);

      if (existing.length > 0) {
        skippedAlreadySent++;
        continue;
      }

      try {
        await sendTrialEndingEmail({
          to: c.userEmail,
          userName: c.userName || "bruger",
          upgradeUrl,
          endsAt: c.trialEndsAt,
          userId: c.userId,
          organizationId: c.organizationId,
          templateKey: window.templateKey,
        });
        if (window.templateKey === "trial_reminder_7d") sent7d++;
        else sent1d++;
      } catch (err) {
        console.error(`[trial-reminder] Failed to send ${window.templateKey}`);
        failed++;
        errors.push(cronFailure(c.subId, err, window.templateKey));
      }
    }
  }

  const noticeFrom = mailStart("FIRST_PAYMENT_NOTICE_FROM", now.getTime());
  const outOfTime = startTimeLimit();
  // Meldingen først og med sin egen tid: den kører kun her, mens varslerne
  // prøves igen hver time.
  let missed = 0;
  if (noticeFrom) {
    try {
      const report = await reportMissedNotices(
        now,
        errors,
        startTimeLimit(MAX_REPORT_MS),
      );
      missed = report.missed;
      failed += report.failed;
    } catch (err) {
      console.error("[trial-reminder] Failed to look for missed notices");
      failed++;
      errors.push(cronFailure(undefined, err, "first_payment_report"));
    }
  }
  const notices = noticeFrom
    ? await sendFirstPaymentNotices(
        { now, start: noticeFrom, subscriptionUrl: upgradeUrl, outOfTime },
        errors,
      )
    : null;
  failed += (notices?.failed ?? 0) + missed;

  const planEndFailures: CronFailure[] = [];
  const planEndSent = await deliverPlanEndNotices(now, planEndFailures);
  failed += planEndFailures.length;
  errors.push(...planEndFailures);

  const totalSent = sent7d + sent1d + (notices?.sent ?? 0) + planEndSent;

  captureCronErrors(errors, "/api/cron/trial-reminder");

  return {
    itemsProcessed:
      totalSent +
      skippedAlreadySent +
      skippedHasAlunta +
      skippedHasStripe +
      skippedDemo +
      (notices?.notSent ?? 0) +
      failed,
    itemsSucceeded: totalSent,
    itemsFailed: failed,
    metadata: {
      sent_7d: sent7d,
      sent_1d: sent1d,
      ...(planEndSent > 0 && { sent_plan_end: planEndSent }),
      skipped_already_sent: skippedAlreadySent,
      skipped_has_alunta: skippedHasAlunta,
      skipped_has_stripe: skippedHasStripe,
      skipped_demo: skippedDemo,
      ...(notices && { first_payment: notices.counts }),
      ...(missed > 0 && { first_payment_missed: missed }),
      ...(errors.length > 0 && { errors }),
    },
  };
});
