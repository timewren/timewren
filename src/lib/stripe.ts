import Stripe from "stripe";

/**
 * The API version our code is written for. Without it the client follows the
 * SDK, so a package update could change field shapes unnoticed. Change it
 * together with the SDK, after reading Stripe's changelog; the webhook
 * endpoint has its own version in Stripe.
 */
export const STRIPE_API_VERSION = "2026-08-26.dahlia";

/** A Stripe client on our pinned API version. */
export function createStripe(
  key: string,
  options: Omit<Stripe.StripeConfig, "apiVersion"> = {},
): Stripe {
  return new Stripe(key, { ...options, apiVersion: STRIPE_API_VERSION });
}

let client: Stripe | null = null;

/**
 * Lazily-instantiated Stripe client using STRIPE_SECRET_KEY.
 *
 * Used for direct Stripe flows (one-time desktop license checkout + the
 * webhook handler). Cloud subscriptions go through Alunta, not this client.
 */
export function getStripe(): Stripe {
  if (!client) {
    const key = process.env.STRIPE_SECRET_KEY;
    if (!key) throw new Error("STRIPE_SECRET_KEY is not configured");
    // Some callers hold a database connection and a lock while Stripe answers,
    // so a slow call must end. The SDK reuses its idempotency key on a retry.
    client = createStripe(key, { timeout: 10_000, maxNetworkRetries: 1 });
  }
  return client;
}
