import { WEBHOOK_STATUS_NEEDS_REVIEW } from "@/lib/billing/duplicate-subscriptions";
import type { db as DbHandle } from "@/lib/db";
import { webhookEvents } from "@/lib/db/schema";

/** `webhook_events.event_type`. */
const STORE_OVERLAP_EVENT = "store_overlap";

/**
 * Stripe og App Store/Google Play opkræver samme konto. Sand for den første,
 * der melder det: `event_id` er unik, så gentagne og samtidige events giver
 * én besked pr. konto. webhook-cleanup sletter rækken efter 90 dage som andre
 * hændelser; er sagen stadig uløst, kommer der derefter en ny besked.
 */
export async function claimStoreOverlap(
  db: typeof DbHandle,
  subscriptionRowId: string,
): Promise<boolean> {
  const rows = await db
    .insert(webhookEvents)
    .values({
      eventId: `${STORE_OVERLAP_EVENT}:${subscriptionRowId}`,
      source: "stripe",
      eventType: STORE_OVERLAP_EVENT,
      status: WEBHOOK_STATUS_NEEDS_REVIEW,
      errorMessage: `Rækken ${subscriptionRowId} opkræves både af Stripe og af en butik. Intet er opsagt.`,
    })
    .onConflictDoNothing()
    .returning({ id: webhookEvents.id });
  return rows.length > 0;
}
