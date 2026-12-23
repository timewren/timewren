import { and, eq, isNotNull } from "drizzle-orm";
import type Stripe from "stripe";
import type { db as DbHandle } from "@/lib/db";
import { organizations, subscriptions } from "@/lib/db/schema";
import { TIMEWREN_STRIPE_BRAND } from "./timewren-stripe";

/** Statuses that give access, in Stripe and in our own table. */
const ACCESS = new Set(["active", "trialing", "past_due"]);
/** A new subscription's webhook may still be on its way. */
const GRACE_MS = 60 * 60 * 1000;

export interface TimewrenComparison {
  checked: number;
  /** Active in Stripe, but no active row here: someone pays without access. */
  paidWithoutAccess: string[];
  /** Active here, but ended or unknown in Stripe: access without payment. */
  accessWithoutPayment: string[];
}

/**
 * Compare Stripe's TimeWren subscriptions with ours. Read-only: a difference
 * means a lost or rejected webhook, and a person decides what to do.
 */
export async function compareTimewrenSubscriptions(
  db: Pick<typeof DbHandle, "select">,
  stripe: {
    subscriptions: {
      list(params: Stripe.SubscriptionListParams): AsyncIterable<{
        id: string;
        status: string;
        created: number;
        metadata?: Stripe.Metadata | null;
      }>;
    };
  },
  now: Date = new Date(),
): Promise<TimewrenComparison> {
  const inStripe = new Map<string, { status: string; created: number }>();
  for await (const sub of stripe.subscriptions.list({
    status: "all",
    limit: 100,
  })) {
    if (sub.metadata?.brand === TIMEWREN_STRIPE_BRAND) {
      inStripe.set(sub.id, { status: sub.status, created: sub.created });
    }
  }
  // Read after Stripe, so a webhook handled meanwhile is not a difference.
  const rows = await db
    .select({
      stripeId: subscriptions.stripeSubscriptionId,
      status: subscriptions.status,
    })
    .from(subscriptions)
    .innerJoin(
      organizations,
      eq(organizations.id, subscriptions.organizationId),
    )
    .where(
      and(
        isNotNull(subscriptions.stripeSubscriptionId),
        eq(organizations.brand, TIMEWREN_STRIPE_BRAND),
      ),
    );
  const activeHere = new Set(
    rows.filter((r) => ACCESS.has(r.status ?? "")).map((r) => r.stripeId),
  );

  return {
    checked: inStripe.size,
    paidWithoutAccess: [...inStripe]
      .filter(
        ([id, sub]) =>
          ACCESS.has(sub.status) &&
          !activeHere.has(id) &&
          now.getTime() - sub.created * 1000 > GRACE_MS,
      )
      .map(([id]) => id),
    accessWithoutPayment: [...activeHere].filter(
      (id): id is string =>
        id !== null && !ACCESS.has(inStripe.get(id)?.status ?? ""),
    ),
  };
}
