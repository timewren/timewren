import { and, eq, isNull, lt, or } from "drizzle-orm";
import { withCronLogging } from "@/lib/cron/log-cron-run";
import { db } from "@/lib/db";
import { calendarConnections } from "@/lib/db/schema";
import { registerWebhookChannel } from "@/lib/integrations/google-calendar";
import {
  type CronFailure,
  captureCronErrors,
  cronFailure,
} from "@/lib/utils/sentry";

// Cron schedule: 0 3 * * * (Daily at 03:00)
// Renews Google's push channels before they expire (after 7 days). One channel
// per user: child calendars share the login and are synced with the parent.

/** Renew this long before expiry, so a failed run has another chance. */
const RENEW_BEFORE_MS = 2 * 24 * 60 * 60 * 1000;

export const GET = withCronLogging(
  "calendar-webhook-renew",
  async (_request) => {
    const connections = await db.query.calendarConnections.findMany({
      where: and(
        eq(calendarConnections.provider, "google"),
        eq(calendarConnections.syncEnabled, true),
        isNull(calendarConnections.parentConnectionId),
        or(
          isNull(calendarConnections.webhookExpiry),
          lt(
            calendarConnections.webhookExpiry,
            new Date(Date.now() + RENEW_BEFORE_MS),
          ),
        ),
      ),
    });

    let renewed = 0;
    let failed = 0;

    const errors: CronFailure[] = [];
    for (const conn of connections) {
      try {
        const result = await registerWebhookChannel(conn.userId);
        if (result.success) {
          renewed++;
        } else {
          failed++;
          errors.push(
            cronFailure(conn.id, result.error ?? "Fornyelse fejlede"),
          );
          console.error(
            `[Webhook Renew] Failed for ${conn.id}: ${result.error}`,
          );
        }
      } catch (err) {
        failed++;
        errors.push(cronFailure(conn.id, err));
        console.error(`[Webhook Renew] Error for ${conn.id}:`, err);
      }
    }

    captureCronErrors(errors, "/api/cron/calendar-webhook-renew");

    return {
      ...(errors.length > 0 && { metadata: { errors } }),
      itemsProcessed: connections.length,
      itemsSucceeded: renewed,
      itemsFailed: failed,
    };
  },
);
