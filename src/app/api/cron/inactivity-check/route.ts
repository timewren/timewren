import { and, desc, eq, ne } from "drizzle-orm";
import { isBillingEnabled } from "@/lib/billing/billing-enabled";
import { mailStart } from "@/lib/billing/mail-start";
import { usersGoneQuiet } from "@/lib/cron/candidates";
import { getUserOrgId } from "@/lib/cron/get-user-org";
import { withCronLogging } from "@/lib/cron/log-cron-run";
import { db } from "@/lib/db";
import {
  emailPreferences,
  sessions,
  tasks,
  timeEntries,
  users,
} from "@/lib/db/schema";
import { sendInactivityEmail } from "@/lib/email/engagement";
import { wasEmailSentRecently } from "@/lib/email/logger";
import { isTestEmailRecipient } from "@/lib/email/test-recipient";
import { loadReminderUnbilled } from "@/lib/invoicing/reminder-figures";
import { recordActivation } from "@/lib/telemetry/activation";
import {
  type CronFailure,
  captureCronErrors,
  captureRouteError,
} from "@/lib/utils/sentry";

// Cron schedule: 0 10 * * * (Daily at 10:00)

// Days of inactivity before sending reminder
const INACTIVITY_THRESHOLD_DAYS = 14;

export const GET = withCronLogging("inactivity-check", async (_request) => {
  const now = new Date();
  const thresholdDate = new Date(now);
  thresholdDate.setDate(now.getDate() - INACTIVITY_THRESHOLD_DAYS);

  // Get all users who want inactivity reminders
  const usersWithPrefs = await db
    .select({
      user: users,
      prefs: emailPreferences,
    })
    .from(users)
    .leftJoin(emailPreferences, eq(users.id, emailPreferences.userId));

  let sentCount = 0;
  const errors: CronFailure[] = [];

  // Independent of email preferences. A telemetry error must not stop reminders.
  try {
    await recordActivation(db);
  } catch (error) {
    captureRouteError(error, {
      route: "/api/cron/inactivity-check",
      type: "cron",
    });
    errors.push({ error: "Failed to record activation" });
  }

  // I Cloud følger mailen samme startdato som win-back efter 30 og 60 dage.
  // Uden betaling (selvhost) er den en intern påmindelse og altid tændt.
  const remindFrom = isBillingEnabled()
    ? mailStart("WIN_BACK_EMAILS_FROM", now.getTime())
    : new Date(0);
  const candidates = remindFrom
    ? await usersGoneQuiet(thresholdDate, now)
    : null;

  for (const { user, prefs } of usersWithPrefs) {
    if (!remindFrom || !candidates?.has(user.id)) continue;
    // Skip if user has no email or has disabled inactivity reminders
    if (!user.email) continue;
    if (prefs && prefs.inactivityReminder === false) continue;

    try {
      const orgId = await getUserOrgId(user.id);
      if (await isTestEmailRecipient(user.email, user.id, orgId)) continue;

      // Skip if we sent an inactivity email within the last 7 days. Use the
      // tracked timestamp when available, and fall back to the sent_emails log
      // so users WITHOUT a prefs row are still protected from repeats.
      if (prefs?.lastInactivityEmailSentAt) {
        const sevenDaysAgo = new Date(now);
        sevenDaysAgo.setDate(now.getDate() - 7);
        if (prefs.lastInactivityEmailSentAt >= sevenDaysAgo) continue;
      } else if (
        await wasEmailSentRecently(
          user.id,
          "inactivity",
          7 * 24 * 60 * 60 * 1000,
        )
      ) {
        continue;
      }

      // Check last session activity (most recent first)
      const lastSession = await db
        .select({ createdAt: sessions.createdAt })
        .from(sessions)
        .where(eq(sessions.userId, user.id))
        .orderBy(desc(sessions.createdAt))
        .limit(1);

      // Also check last time entry as activity indicator
      const lastTimeEntry = await db
        .select({ createdAt: timeEntries.createdAt })
        .from(timeEntries)
        .where(
          and(
            eq(timeEntries.userId, user.id),
            ...(orgId ? [eq(timeEntries.organizationId, orgId)] : []),
          ),
        )
        .orderBy(desc(timeEntries.createdAt))
        .limit(1);

      // Get the most recent activity
      const lastSessionDate = lastSession[0]?.createdAt;
      const lastTimeEntryDate = lastTimeEntry[0]?.createdAt;

      let lastActivityDate: Date | null = null;
      if (lastSessionDate && lastTimeEntryDate) {
        lastActivityDate =
          lastSessionDate > lastTimeEntryDate
            ? lastSessionDate
            : lastTimeEntryDate;
      } else {
        lastActivityDate = lastSessionDate || lastTimeEntryDate || null;
      }

      // Skip if user has been active recently
      if (lastActivityDate && lastActivityDate >= thresholdDate) continue;

      // Skip if we don't have any activity data (new user with no sessions)
      if (!lastActivityDate) continue;

      // Kun den, der når grænsen på eller efter startdatoen: intet bagud
      const reachedThreshold =
        lastActivityDate.getTime() + INACTIVITY_THRESHOLD_DAYS * 86_400_000;
      if (reachedThreshold < remindFrom.getTime()) continue;

      const daysSinceLastActivity = Math.floor(
        (now.getTime() - lastActivityDate.getTime()) / (1000 * 60 * 60 * 24),
      );

      // Skip if it's been more than 29 days (drip-emails cron handles 30+ days)
      if (daysSinceLastActivity > 29) continue;

      // Get unbilled info
      const { unbilledHours, unbilledValue } = await loadReminderUnbilled(
        db,
        user.id,
        orgId,
      );

      // Get pending tasks count
      const pendingTasksResult = await db
        .select({ id: tasks.id })
        .from(tasks)
        .where(
          and(
            eq(tasks.userId, user.id),
            ...(orgId ? [eq(tasks.organizationId, orgId)] : []),
            ne(tasks.status, "done"),
          ),
        );
      const pendingTasks = pendingTasksResult.length;

      // Send email
      await sendInactivityEmail({
        to: user.email,
        userName: user.name,
        daysSinceLastActivity,
        unbilledHours: unbilledHours > 0 ? unbilledHours : undefined,
        unbilledValue: unbilledValue > 0 ? unbilledValue : undefined,
        pendingTasks: pendingTasks > 0 ? pendingTasks : undefined,
        userId: user.id,
      });

      // Track when we sent it to enforce 7-day cooldown
      if (prefs) {
        await db
          .update(emailPreferences)
          .set({ lastInactivityEmailSentAt: now })
          .where(eq(emailPreferences.id, prefs.id));
      }

      sentCount++;
    } catch {
      console.error("[inactivity-check] Failed to process a recipient");
      errors.push({ error: "Failed to process a recipient" });
    }
  }

  if (errors.length > 0) {
    captureCronErrors(errors, "/api/cron/inactivity-check");
  }

  return {
    itemsProcessed: usersWithPrefs.length,
    itemsSucceeded: sentCount,
    itemsFailed: errors.length,
    metadata: errors.length > 0 ? { errors } : undefined,
  };
});
