import { and, eq, like, sql } from "drizzle-orm";
import { extensionStoreUrl } from "@/lib/app-stores";
import { isBillingEnabled } from "@/lib/billing/billing-enabled";
import {
  getsFirstPaymentNotice,
  hasFirstPaymentNotice,
  isReminderDue,
  remindOrNotify,
  retryFirstPaymentMails,
  startTimeLimit,
} from "@/lib/billing/first-payment-notice";
import { mailStart } from "@/lib/billing/mail-start";
import { brand } from "@/lib/brand";
import { getAppUrl } from "@/lib/config";
import { usersDueForDrip } from "@/lib/cron/candidates";
import { getUserOrgId } from "@/lib/cron/get-user-org";
import { withCronLogging } from "@/lib/cron/log-cron-run";
import { db } from "@/lib/db";
import {
  clients,
  emailPreferences,
  invoices,
  members,
  prepaidPackages,
  projects,
  sentEmails,
  sessions,
  subscriptions,
  tasks,
  timeEntries,
  users,
} from "@/lib/db/schema";
import { nonDemoTime } from "@/lib/demo/time";
import {
  sendDripAiFeaturesEmail,
  sendDripClientNoKlippekortEmail,
  sendDripDayTwoEmail,
  sendDripExtensionTipsEmail,
  sendDripFirstWeekStatsEmail,
  sendDripGettingStartedEmail,
  sendDripKlippekortTipsEmail,
  sendDripNeedHelpEmail,
  sendDripNoTimeEntryEmail,
  sendDripTimeNoInvoiceEmail,
  sendDripUpgradeReminderEmail,
  sendDripWinBack30Email,
  sendDripWinBack60Email,
} from "@/lib/email/drip";
import { heldTips, holdTip } from "@/lib/email/held-tips";
import type { EmailType } from "@/lib/email/logger";
import { resolveMailBrand } from "@/lib/email/mail-brand";
import { sendPendingWelcome } from "@/lib/email/signup-welcome";
import { isTestEmailRecipient } from "@/lib/email/test-recipient";
import {
  dueReminder,
  remindUnverified,
} from "@/lib/email/verification-reminder";
import { loadReminderUnbilled } from "@/lib/invoicing/reminder-figures";
import {
  ACTIVATION_DRIP_MAX_AGE_DAYS,
  DRIP_COOLDOWN_HOURS,
  isDayTwoDue,
  isWithinDripSendWindow,
  pickActivationDrip,
  shouldSendKlippekortTips,
} from "@/lib/onboarding/activation";
import { isStoreManaged } from "@/lib/store-billing/state";
import { isTestAccountEmail } from "@/lib/test-accounts";
import { copenhagenParts, copenhagenWallTime } from "@/lib/time/copenhagen";
import { type CronFailure, captureCronErrors } from "@/lib/utils/sentry";

export const GET = withCronLogging("drip-emails", async (_request) => {
  // Uden betalingsudbyder (selvhost) findes ingen planer eller prøveperioder:
  // opgraderings- og win-back-mails springes over, aktiveringsmails sendes
  const billingEnabled = isBillingEnabled();

  const now = new Date();
  const winBackFrom = mailStart("WIN_BACK_EMAILS_FROM", now.getTime());

  // Aldrig mails om natten — heller ikke ved manuel/forsinket kørsel (#91)
  if (!isWithinDripSendWindow(now)) {
    return {
      itemsProcessed: 0,
      itemsSucceeded: 0,
      itemsFailed: 0,
      metadata: { skipped: "outside_send_window" },
    };
  }

  // Only the 09:00 Copenhagen tick runs the full lifecycle sequence.
  const { year, month, day, hour } = copenhagenParts(now);
  const daily = hour === 9;
  const hourMs = 3_600_000;
  // At reopening, include entries that reached 20 hours since yesterday's
  // last permitted tick. Use local wall time across both DST transitions.
  const earliest =
    hour === 8
      ? new Date(
          copenhagenWallTime(year, month, day - 1, 19).getTime() - 20 * hourMs,
        )
      : new Date(now.getTime() - 24 * hourMs);
  const latest = new Date(now.getTime() - 20 * hourMs);
  // Bekræftelsespåmindelser (1 og 24 timer efter tilmelding) kører hver time
  const reminderFloor = new Date(now.getTime() - 48 * hourMs);
  const usersWithPrefs = await db
    .select({
      user: users,
      prefs: emailPreferences,
    })
    .from(users)
    .leftJoin(emailPreferences, eq(users.id, emailPreferences.userId))
    .where(
      daily
        ? undefined
        : sql`(exists (
      select 1 from ${timeEntries} where ${timeEntries.userId} = ${users.id}
      and ${timeEntries.createdAt} between ${earliest.toISOString()} and ${latest.toISOString()}
    ) or (${users.emailVerified} = false and ${users.signupReminders} in (0, 1)
      and ${users.createdAt} > ${reminderFloor.toISOString()}))`,
    );

  let sentCount = 0;
  const errors: CronFailure[] = [];
  const outOfTime = startTimeLimit();

  const candidates = daily ? await usersDueForDrip(now) : null;

  for (const { user, prefs } of usersWithPrefs) {
    if (candidates && !candidates.has(user.id)) continue;
    // Fravalget gælder onboarding-mails, ikke linket, der bekræfter adressen
    if (user.emailVerified && prefs?.dripEmails === false) continue;

    if (isTestAccountEmail(user.email)) continue;
    // Hourly runs handle day two and verification reminders. The pending
    // welcome stays on the daily run.
    if (!daily && user.emailVerified && user.signupReminders !== null) continue;
    if (
      !user.emailVerified &&
      !dueReminder(
        (now.getTime() - user.createdAt.getTime()) / 3600000,
        user.signupReminders,
      )
    )
      continue;

    // Drip-mailene følger kontoens brand (afsenderne slår users.brand op),
    // så TimeWren-konti får TimeWren-udgaven.

    try {
      const orgId = await getUserOrgId(user.id);
      const isTestWorkspace = await isTestEmailRecipient(
        user.email,
        user.id,
        orgId,
      );
      if (!user.emailVerified) {
        if (!isTestWorkspace && (await remindUnverified(user, now)))
          sentCount++;
        continue;
      }
      if (isTestWorkspace && !billingEnabled) continue;
      if (!isTestWorkspace && user.signupReminders !== null) {
        if (await sendPendingWelcome(user)) sentCount++;
        continue;
      }

      const daysSinceSignup = Math.floor(
        (now.getTime() - new Date(user.createdAt).getTime()) /
          (1000 * 60 * 60 * 24),
      );

      // Get all drip emails already sent to this user
      const sentDripEmails = await db
        .select({ emailType: sentEmails.emailType, sentAt: sentEmails.sentAt })
        .from(sentEmails)
        .where(
          and(
            eq(sentEmails.userId, user.id),
            like(sentEmails.emailType, "drip_%"),
          ),
        );

      const sentTypes = new Set(sentDripEmails.map((e) => e.emailType));

      // Helper to check if an email type was already sent
      const alreadySent = (type: EmailType) => sentTypes.has(type);

      // The welcome mail must not consume the only eligible window. The
      // day-two mail itself counts towards the subsequent 48-hour cooldown.
      if (
        !isTestWorkspace &&
        !alreadySent("drip_day_two") &&
        daysSinceSignup <= ACTIVATION_DRIP_MAX_AGE_DAYS
      ) {
        // Anchor on the first real entry (example data from seedDemoData
        // does not count); see isDayTwoDue for the return check.
        const [span] = await db
          .select({
            firstEntry: sql<Date | null>`min(${timeEntries.createdAt})`.mapWith(
              timeEntries.createdAt,
            ),
            lastEntry: sql<Date | null>`max(${timeEntries.createdAt})`.mapWith(
              timeEntries.createdAt,
            ),
          })
          .from(timeEntries)
          .where(and(eq(timeEntries.userId, user.id), nonDemoTime()));
        if (
          isDayTwoDue(
            span?.firstEntry ?? null,
            span?.lastEntry ?? null,
            earliest,
            latest,
          )
        ) {
          await sendDripDayTwoEmail({
            to: user.email,
            userName: user.name,
            userId: user.id,
          });
          sentCount++;
          continue;
        }
      }
      if (!daily) continue;

      // Get last activity date
      const lastActivity = isTestWorkspace
        ? null
        : await getLastActivityDate(user.id, orgId);
      const daysSinceLastActivity = lastActivity
        ? Math.floor(
            (now.getTime() - lastActivity.getTime()) / (1000 * 60 * 60 * 24),
          )
        : null;

      const isActive =
        daysSinceLastActivity !== null && daysSinceLastActivity < 14;

      const missesWinBack = (days: 30 | 60) =>
        billingEnabled &&
        daysSinceLastActivity !== null &&
        daysSinceLastActivity >= days &&
        !alreadySent(`drip_win_back_${days}`);
      // Kun den, der når grænsen på eller efter startdatoen, får mailen
      const reachedAfterStart = (days: 30 | 60) =>
        winBackFrom !== null &&
        lastActivity !== null &&
        lastActivity.getTime() + days * 24 * hourMs >= winBackFrom.getTime();

      // Priority-ordered evaluation — max ONE email per user per day
      // 1. Win-back 60d
      if (missesWinBack(60) && reachedAfterStart(60)) {
        await sendDripWinBack60Email({
          to: user.email,
          userName: user.name,
          userId: user.id,
        });
        sentCount++;
        continue;
      }

      // 2. Win-back 30d
      if (missesWinBack(30) && reachedAfterStart(30)) {
        const { unbilledHours, unbilledValue, pendingTasks } =
          await getUserActivityData(user.id, orgId);
        await sendDripWinBack30Email({
          to: user.email,
          userName: user.name,
          userId: user.id,
          unbilledHours: unbilledHours > 0 ? unbilledHours : undefined,
          unbilledValue: unbilledValue > 0 ? unbilledValue : undefined,
          pendingTasks: pendingTasks > 0 ? pendingTasks : undefined,
        });
        sentCount++;
        continue;
      }

      // 3. Prøven slutter inden for 5 dage, og der er valgt en plan hos Alunta.
      // Alle andre prøver får trial-reminder-jobbets mails. Det springer
      // Alunta-prøver over, fordi Alunta skulle melde udløbet, men
      // `subscription.trial_ending` står ikke blandt Aluntas webhooks.
      if (billingEnabled && !alreadySent("drip_upgrade_reminder")) {
        const sub = await db.query.subscriptions.findFirst({
          where: eq(subscriptions.userId, user.id),
        });
        // Opsagt: kvitteringen har allerede slutdatoen.
        if (
          sub?.isTrial &&
          sub.trialEndsAt &&
          sub.aluntaSubscriptionId &&
          (sub.status === "trialing" || sub.status === "active") &&
          !sub.cancelAtPeriodEnd &&
          !isStoreManaged(sub)
        ) {
          if (
            isReminderDue(new Date(sub.trialEndsAt), now) &&
            !(await isTestEmailRecipient(
              user.email,
              user.id,
              sub.organizationId ?? orgId,
            ))
          ) {
            const sendReminder = (endsAt: Date, idempotencyKey?: string) =>
              sendDripUpgradeReminderEmail({
                to: user.email,
                userName: user.name,
                userId: user.id,
                endsAt,
                idempotencyKey,
              });
            // Dækket af varslet før første betaling: den neutrale mail sendes
            // kun, hvis varslet ikke kan komme.
            if (sub.trialStartsAt && getsFirstPaymentNotice(sub, user, now)) {
              const outcome = await remindOrNotify(
                {
                  userId: user.id,
                  to: user.email,
                  trialStartsAt: sub.trialStartsAt,
                  aluntaSubscriptionId: sub.aluntaSubscriptionId,
                },
                now,
                `${getAppUrl()}/dashboard/settings/subscription`,
                sendReminder,
                errors,
                outOfTime,
              );
              // Alunta svarer ikke, eller adressen er spærret: ingen anden
              // mail i stedet, vi prøver igen.
              if (outcome === "waiting" || outcome === "skipped") continue;
              if (outcome) {
                sentCount++;
                continue;
              }
            } else if (
              // Er varslet slukket igen midt i prøven, har kunden allerede
              // fået dato og beløb.
              !sub.trialStartsAt ||
              !(await hasFirstPaymentNotice(user.id, sub.trialStartsAt, now))
            ) {
              await sendReminder(new Date(sub.trialEndsAt));
              sentCount++;
              continue;
            }
          }
        }
      }

      if (isTestWorkspace) continue;

      // Holdt tilbage af startdatoen: ingen af de faste mails i stedet, fx
      // "har du brug for hjælp", før brugeren er aktiv igen.
      if (missesWinBack(60) || missesWinBack(30)) continue;

      // Højst én drip-mail pr. 48 timer, så aktiveringsmails og den faste
      // sekvens ikke lander dag efter dag (#91). Win-back og den tidskritiske
      // betalingspåmindelse ovenfor er undtaget.
      const cooldownStart = now.getTime() - DRIP_COOLDOWN_HOURS * 3_600_000;
      const held = await heldTips(user.id);
      if (
        [...sentDripEmails, ...held].some(
          (e) => new Date(e.sentAt).getTime() > cooldownStart,
        )
      ) {
        continue;
      }

      // Tips om funktioner kræver, at brugeren selv har slået dem til. Er de
      // slået fra, optager et tip stadig sin plads i rækken, når det står for
      // tur: ingen anden mail i stedet, og den næste kommer tidligst, når den
      // ville være kommet efter tippet (se held-tips.ts).
      const wantsTips = prefs?.tipsAndTricks === true;
      const isNewAccount = daysSinceSignup < ACTIVATION_DRIP_MAX_AGE_DAYS;
      if (!wantsTips)
        for (const { emailType } of held) sentTypes.add(emailType);
      const hold = async (type: EmailType) => {
        // Efter et tip er der intet i rækken til en ældre konto.
        if (isNewAccount) await holdTip(user, type, now);
      };

      // 3b. Aktivering (#91/#175): adfærdstriggede mails til nye brugere
      if (daysSinceSignup <= ACTIVATION_DRIP_MAX_AGE_DAYS) {
        const dripType = pickActivationDrip(
          await getActivationDripInput(
            user.id,
            orgId,
            user.createdAt,
            now,
            sentTypes,
          ),
        );
        if (dripType === "drip_client_no_klippekort" && !wantsTips) {
          await hold(dripType);
          continue;
        }
        if (dripType) {
          const params = {
            to: user.email,
            userName: user.name,
            userId: user.id,
          };
          if (dripType === "drip_no_time_48h") {
            await sendDripNoTimeEntryEmail(params);
          } else if (dripType === "drip_time_no_invoice") {
            const { unbilledHours } = await getUserActivityData(user.id, orgId);
            await sendDripTimeNoInvoiceEmail({ ...params, unbilledHours });
          } else {
            await sendDripClientNoKlippekortEmail(params);
          }
          sentCount++;
          continue;
        }
      }

      // 4. Klippekort tips (30+ dage, aktiv). Klippekort er med på alle planer.
      const tipsInput = {
        canManageBilling: true,
        daysSinceSignup,
        isActive,
        sent: sentTypes,
      };
      if (shouldSendKlippekortTips(tipsInput)) {
        if (!wantsTips) {
          await hold("drip_klippekort_tips");
          continue;
        }
        await sendDripKlippekortTipsEmail({
          to: user.email,
          userName: user.name,
          userId: user.id,
        });
        sentCount++;
        continue;
      }

      // 5. First week stats (day 21+, active). Kun nye konti: "dine første
      // uger" giver ingen mening år senere.
      if (
        isNewAccount &&
        daysSinceSignup >= 21 &&
        isActive &&
        !alreadySent("drip_first_week_stats")
      ) {
        const { totalHours, clientCount, projectCount } = await getUserStats(
          user.id,
          orgId,
        );
        await sendDripFirstWeekStatsEmail({
          to: user.email,
          userName: user.name,
          userId: user.id,
          totalHoursTracked: totalHours,
          clientCount,
          projectCount,
        });
        sentCount++;
        continue;
      }

      // 6. AI features (day 14+, active)
      if (
        daysSinceSignup >= 14 &&
        isActive &&
        !alreadySent("drip_ai_features")
      ) {
        if (!wantsTips) {
          await hold("drip_ai_features");
          continue;
        }
        await sendDripAiFeaturesEmail({
          to: user.email,
          userName: user.name,
          userId: user.id,
        });
        sentCount++;
        continue;
      }

      // 7. Extension tips (day 10+, active). Kun brands med en butiksside
      // (#1302): mailen handler kun om udvidelsen.
      if (
        daysSinceSignup >= 10 &&
        isActive &&
        !alreadySent("drip_extension_tips") &&
        extensionStoreUrl(
          (await resolveMailBrand({ userId: user.id, email: user.email }))
            ?.key ?? brand.id,
        )
      ) {
        if (!wantsTips) {
          await hold("drip_extension_tips");
          continue;
        }
        await sendDripExtensionTipsEmail({
          to: user.email,
          userName: user.name,
          userId: user.id,
        });
        sentCount++;
        continue;
      }

      // De sidste to er hjælp til at komme i gang, ikke til gamle konti.
      if (!isNewAccount) continue;

      // 8. Need help (day 7+)
      if (
        daysSinceSignup >= 7 &&
        !alreadySent("drip_need_help") &&
        // Churn-playbooken har allerede sendt samme mail med booking (#1297)
        !alreadySent("drip_trial_booking")
      ) {
        const hasEntries = await db
          .select({ id: timeEntries.id })
          .from(timeEntries)
          .where(
            and(
              eq(timeEntries.userId, user.id),
              ...(orgId ? [eq(timeEntries.organizationId, orgId)] : []),
            ),
          )
          .limit(1);
        await sendDripNeedHelpEmail({
          to: user.email,
          userName: user.name,
          userId: user.id,
          hasTimeEntries: hasEntries.length > 0,
        });
        sentCount++;
        continue;
      }

      // 9. Getting started (day 3+)
      if (daysSinceSignup >= 3 && !alreadySent("drip_getting_started")) {
        const hasClient = await db
          .select({ id: clients.id })
          .from(clients)
          .where(
            and(
              eq(clients.userId, user.id),
              ...(orgId ? [eq(clients.organizationId, orgId)] : []),
            ),
          )
          .limit(1);
        await sendDripGettingStartedEmail({
          to: user.email,
          userName: user.name,
          userId: user.id,
          hasClient: hasClient.length > 0,
        });
        sentCount++;
      }
    } catch {
      console.error("[drip-emails] Failed to process a recipient");
      errors.push({ error: "Failed to process a recipient" });
    }
  }

  if (billingEnabled && !daily) {
    sentCount += await retryFirstPaymentMails(
      now,
      `${getAppUrl()}/dashboard/settings/subscription`,
      (user, endsAt, idempotencyKey) =>
        sendDripUpgradeReminderEmail({
          to: user.email,
          userName: user.name,
          userId: user.id,
          endsAt,
          idempotencyKey,
        }),
      errors,
      outOfTime,
    );
  }

  if (errors.length > 0) {
    captureCronErrors(errors, "/api/cron/drip-emails");
  }

  return {
    itemsProcessed: usersWithPrefs.length,
    itemsSucceeded: sentCount,
    itemsFailed: errors.length,
    metadata: errors.length > 0 ? { errors } : undefined,
  };
});

// ============================================
// Helper functions
// ============================================

/**
 * Fakta til aktiveringsmails (#91). Kunde/klippekort/faktura er org-data og
 * kun relevante for ejere/admins — almindelige medlemmer kan kun få
 * "ingen tidspost"-mailen.
 */
async function getActivationDripInput(
  userId: string,
  orgId: string | null,
  createdAt: Date,
  now: Date,
  sent: ReadonlySet<string>,
) {
  const [firstEntry] = await db
    .select({ at: sql<Date | null>`min(${timeEntries.createdAt})` })
    .from(timeEntries)
    .where(eq(timeEntries.userId, userId));
  const firstEntryAt = firstEntry?.at ? new Date(firstEntry.at) : null;

  const base = {
    signupAt: new Date(createdAt),
    hoursSinceSignup:
      (now.getTime() - new Date(createdAt).getTime()) / 3_600_000,
    daysSinceFirstEntry: firstEntryAt
      ? (now.getTime() - firstEntryAt.getTime()) / 86_400_000
      : null,
    sent,
  };

  let canManage = true;
  if (orgId) {
    const membership = await db.query.members.findFirst({
      where: and(eq(members.userId, userId), eq(members.organizationId, orgId)),
      columns: { role: true },
    });
    canManage = membership?.role === "owner" || membership?.role === "admin";
  }
  if (!canManage) {
    return {
      ...base,
      hasClient: false,
      hasKlippekort: false,
      hasInvoice: false,
      unbilledHours: 0,
      canManageBilling: false,
    };
  }

  const [client, pkg, invoice] = await Promise.all([
    db
      .select({ id: clients.id })
      .from(clients)
      .where(
        orgId ? eq(clients.organizationId, orgId) : eq(clients.userId, userId),
      )
      .limit(1),
    db
      .select({ id: prepaidPackages.id })
      .from(prepaidPackages)
      .where(
        orgId
          ? eq(prepaidPackages.organizationId, orgId)
          : eq(prepaidPackages.userId, userId),
      )
      .limit(1),
    db
      .select({ id: invoices.id })
      .from(invoices)
      .where(
        orgId
          ? eq(invoices.organizationId, orgId)
          : eq(invoices.userId, userId),
      )
      .limit(1),
  ]);

  const { unbilledHours } = firstEntryAt
    ? await getUserActivityData(userId, orgId)
    : { unbilledHours: 0 };

  return {
    ...base,
    hasClient: client.length > 0,
    hasKlippekort: pkg.length > 0,
    hasInvoice: invoice.length > 0,
    unbilledHours,
    canManageBilling: true,
  };
}

async function getLastActivityDate(
  userId: string,
  orgId: string | null,
): Promise<Date | null> {
  const lastSession = await db
    .select({ createdAt: sessions.createdAt })
    .from(sessions)
    .where(eq(sessions.userId, userId))
    .orderBy(sql`${sessions.createdAt} DESC`)
    .limit(1);

  const lastTimeEntry = await db
    .select({ createdAt: timeEntries.createdAt })
    .from(timeEntries)
    .where(
      and(
        eq(timeEntries.userId, userId),
        ...(orgId ? [eq(timeEntries.organizationId, orgId)] : []),
      ),
    )
    .orderBy(sql`${timeEntries.createdAt} DESC`)
    .limit(1);

  const sessionDate = lastSession[0]?.createdAt;
  const entryDate = lastTimeEntry[0]?.createdAt;

  if (sessionDate && entryDate) {
    return sessionDate > entryDate ? sessionDate : entryDate;
  }
  return sessionDate || entryDate || null;
}

async function getUserActivityData(userId: string, orgId: string | null) {
  const { unbilledHours, unbilledValue } = await loadReminderUnbilled(
    db,
    userId,
    orgId,
  );

  const pendingTasksResult = await db
    .select({ id: tasks.id })
    .from(tasks)
    .where(
      and(
        eq(tasks.userId, userId),
        ...(orgId ? [eq(tasks.organizationId, orgId)] : []),
        eq(tasks.status, "open"),
      ),
    );

  return {
    unbilledHours,
    unbilledValue,
    pendingTasks: pendingTasksResult.length,
  };
}

async function getUserStats(userId: string, orgId: string | null) {
  const hoursResult = await db
    .select({
      total: sql<string>`COALESCE(SUM(CAST(${timeEntries.hours} AS NUMERIC)), 0)`,
    })
    .from(timeEntries)
    .where(
      and(
        eq(timeEntries.userId, userId),
        ...(orgId ? [eq(timeEntries.organizationId, orgId)] : []),
      ),
    );

  const clientCountResult = await db
    .select({ count: sql<string>`COUNT(*)` })
    .from(clients)
    .where(
      and(
        eq(clients.userId, userId),
        ...(orgId ? [eq(clients.organizationId, orgId)] : []),
      ),
    );

  const projectCountResult = await db
    .select({ count: sql<string>`COUNT(*)` })
    .from(projects)
    .where(
      and(
        eq(projects.userId, userId),
        ...(orgId ? [eq(projects.organizationId, orgId)] : []),
      ),
    );

  return {
    totalHours: Number.parseFloat(hoursResult[0]?.total || "0"),
    clientCount: Number.parseInt(clientCountResult[0]?.count || "0", 10),
    projectCount: Number.parseInt(projectCountResult[0]?.count || "0", 10),
  };
}
