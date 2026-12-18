import { and, eq, inArray, sql } from "drizzle-orm";
import type { db as DbHandle } from "@/lib/db";
import { emailDeliveryLogs } from "@/lib/db/schema";

type Db = typeof DbHandle;

// Uden runtime-import af @/lib/db, så Stripe-webhooken kan bruge køen med
// sin egen transaktion (og dens tests uden DATABASE_URL).

/** templateType i email_delivery_logs for "din prøve er slut" (#1290). */
export const TRIAL_EXPIRED_TEMPLATE = "trial_expired";

/** Status på en kø-række i email_delivery_logs, før mailen er afleveret. */
export const TRIAL_EXPIRED_PENDING = "pending";

/**
 * Status på en kø-række, en kørsel har taget og er ved at forberede. Intet er
 * sendt endnu, så en kørsel, der dør her, efterlader en række, den næste
 * kørsel kan tage igen.
 */
export const TRIAL_EXPIRED_PREPARING = "preparing";

/** Abonnementet, en trial_expired-række i email_delivery_logs gælder. */
export const trialExpiredSubscriptionId = sql<string>`${emailDeliveryLogs.metadata}->>'subscriptionId'`;

/**
 * Sæt "din prøve er slut" i kø for en række, der lige er faldet fra prøve til
 * Gratis (#1290). Kaldes i samme transaktion som nedgraderingen (trial-expire
 * og Stripe-webhooken), så nedgraderingen aldrig gemmes uden beskeden.
 * deliverTrialExpiredNotices sender den. Står rækken allerede i kø, sker
 * intet.
 */
export async function queueTrialExpiredNotice(
  executor: Pick<Db, "select" | "insert">,
  sub: { id: string; userId: string },
): Promise<void> {
  const [queued] = await executor
    .select({ id: emailDeliveryLogs.id })
    .from(emailDeliveryLogs)
    .where(
      and(
        eq(emailDeliveryLogs.templateType, TRIAL_EXPIRED_TEMPLATE),
        inArray(emailDeliveryLogs.status, [
          TRIAL_EXPIRED_PENDING,
          TRIAL_EXPIRED_PREPARING,
        ]),
        eq(trialExpiredSubscriptionId, sub.id),
      ),
    )
    .limit(1);
  if (queued) return;
  await executor.insert(emailDeliveryLogs).values({
    // Modtager og emne skrives, når mailen er sendt (den aktuelle ejer).
    to: "",
    subject: "",
    templateType: TRIAL_EXPIRED_TEMPLATE,
    status: TRIAL_EXPIRED_PENDING,
    userId: sub.userId,
    metadata: { subscriptionId: sub.id },
  });
}
