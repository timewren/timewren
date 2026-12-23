import { lt } from "drizzle-orm";
import { sweepExpiredImpersonations } from "@/lib/admin/impersonation-audit";
import { rollUpAiUsage } from "@/lib/ai/usage-rollup";
import { withCronLogging } from "@/lib/cron/log-cron-run";
import {
  cronLogCutoff,
  getCronLogRetentionDays,
} from "@/lib/cron/log-retention";
import { db } from "@/lib/db";
import { affectedRows } from "@/lib/db/affected-rows";
import {
  cronJobLogs,
  deviceAuthCodes,
  deviceIdempotencyKeys,
  stripeWebhookEvents,
  timerEvents,
  webhookEvents,
} from "@/lib/db/schema";
import { runRetention } from "@/lib/retention/run";
import { TIMER_EVENT_RETENTION_DAYS } from "@/lib/timer/events";
import { captureCronErrors, cronFailure } from "@/lib/utils/sentry";
import { cleanupOldDeliveries } from "@/lib/webhooks/delivery";

/**
 * Cron job to clean up old webhook delivery logs
 * Keeps successful deliveries for 30 days, failed for 90 days
 * Also cleans up Stripe webhook event idempotency records older than 90 days
 * the timer event log (timer_events) older than 30 days, cron_job_logs
 * older than CRON_LOG_RETENTION_DAYS (default 90), and logs and removes
 * expired impersonation sessions. AI log rows older than 90 days become
 * anonymous daily totals (src/lib/ai/usage-rollup.ts). Other log tables follow
 * src/lib/retention/policies.ts: counted only, until a period is set.
 *
 * Schedule: Daily at 3 AM (configured externally)
 */
export const GET = withCronLogging("webhook-cleanup", async (_request) => {
  const now = new Date();
  console.warn(
    `[Webhook Cleanup] Starting cleanup job at ${now.toISOString()}`,
  );

  // En fejl logges og rapporteres én gang af withCronLogging.
  const deliveryResults = await cleanupOldDeliveries();

  // Clean up old webhook events (older than 90 days)
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - 90);

  const deletedLegacy = await db
    .delete(stripeWebhookEvents)
    .where(lt(stripeWebhookEvents.createdAt, cutoff));
  const legacyEventsDeleted = affectedRows(deletedLegacy);

  const deletedNew = await db
    .delete(webhookEvents)
    .where(lt(webhookEvents.createdAt, cutoff));
  const webhookEventsDeleted = affectedRows(deletedNew);

  // Timerens hændelseslog (A6) er et fejlsøgningsspor, ikke historik:
  // 30 dage rækker til at undersøge en kundeklage.
  const timerCutoff = new Date();
  timerCutoff.setDate(timerCutoff.getDate() - TIMER_EVENT_RETENTION_DAYS);
  const deletedTimerEvents = await db
    .delete(timerEvents)
    .where(lt(timerEvents.createdAt, timerCutoff));
  const timerEventsDeleted = affectedRows(deletedTimerEvents);

  // Engangskoder fra enheds-login gælder 5 minutter. Et døgn efter udløb
  // er de (brugte som ubrugte) kun døde rækker.
  const deviceCodeCutoff = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const deletedDeviceCodes = await db
    .delete(deviceAuthCodes)
    .where(lt(deviceAuthCodes.expiresAt, deviceCodeCutoff));
  const deviceCodesDeleted = affectedRows(deletedDeviceCodes);

  // Idempotensnøgler gælder 24 timer; derefter er de døde rækker.
  const deletedIdempotencyKeys = await db
    .delete(deviceIdempotencyKeys)
    .where(lt(deviceIdempotencyKeys.createdAt, deviceCodeCutoff));
  const idempotencyKeysDeleted = affectedRows(deletedIdempotencyKeys);

  // Impersonation sessions that expired without anyone touching them again:
  // delete them and write the expiry to the admin audit log (#1375).
  const impersonationsExpired = await sweepExpiredImpersonations(db, now);

  // Cron-loggen (#1367): CRON_LOG_RETENTION_DAYS (standard 90, mindst to
  // gange det længste forventede interval, så tavshedstjekket stadig ser
  // sidste kørsel). Admin-oversigten kigger ikke længere tilbage end dette.
  const cronLogRetentionDays = getCronLogRetentionDays();
  const deletedCronLogs = await db
    .delete(cronJobLogs)
    .where(lt(cronJobLogs.startedAt, cronLogCutoff(now, cronLogRetentionDays)));
  const cronLogsDeleted = affectedRows(deletedCronLogs);

  // A failure here must not stop the rest; it counts as a failed item.
  const aiUsage = await rollUpAiUsage(db, { now }).catch((error: unknown) => {
    console.error(
      "[Webhook Cleanup] AI log roll-up failed:",
      error instanceof Error ? error.message : error,
    );
    return null;
  });

  // Last, so its time limit never holds back the clean-ups above.
  const retention = await runRetention(db, { now });
  // Fejlteksten logges af runRetention; alarmen nævner kun tabellen.
  captureCronErrors(
    [
      ...retention.failed.map((table) =>
        cronFailure(table, `Retention fejlede for ${table}`),
      ),
      ...(aiUsage
        ? []
        : [
            cronFailure(
              "ai_processing_logs",
              "Sammenlægning af AI-loggen fejlede",
            ),
          ]),
    ],
    "/api/cron/webhook-cleanup",
  );
  const retentionDeleted = Object.values(retention.deleted).reduce(
    (sum, rows) => sum + rows,
    0,
  );

  const totalDeleted =
    retentionDeleted +
    (aiUsage?.rows ?? 0) +
    cronLogsDeleted +
    legacyEventsDeleted +
    webhookEventsDeleted +
    timerEventsDeleted +
    deviceCodesDeleted +
    idempotencyKeysDeleted +
    impersonationsExpired;

  console.warn(
    `[Webhook Cleanup] Completed: deliveries cleaned. Legacy events: ${legacyEventsDeleted}, webhook events: ${webhookEventsDeleted}`,
  );

  return {
    itemsProcessed: totalDeleted,
    itemsSucceeded: totalDeleted,
    itemsFailed: retention.failed.length + (aiUsage ? 0 : 1),
    metadata: {
      ...deliveryResults,
      cronLogsDeleted,
      cronLogRetentionDays,
      legacyEventsDeleted,
      webhookEventsDeleted,
      timerEventsDeleted,
      deviceCodesDeleted,
      idempotencyKeysDeleted,
      impersonationsExpired,
      aiUsage,
      retention,
    },
  };
});
