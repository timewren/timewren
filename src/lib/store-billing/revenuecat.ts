import { z } from "zod";
import type { BrandKey } from "@/lib/brands/registry";
import { productsForBrand } from "./products";
import type { StoreSnapshot } from "./state";

export function revenueConfig(brand: BrandKey) {
  const prefix = `REVENUECAT_${brand.toUpperCase()}`;
  const secret = process.env[`${prefix}_WEBHOOK_SECRET`];
  const ios = process.env[`${prefix}_IOS_APP_ID`];
  const android = process.env[`${prefix}_ANDROID_APP_ID`];
  return secret && ios && android ? { secret, ios, android } : null;
}

export const revenueEvent = z.object({
  id: z.string().min(1).max(240),
  type: z.string().max(80),
  app_id: z.string(),
  app_user_id: z.string().min(1).max(255),
  store: z.string(),
  environment: z.enum(["PRODUCTION", "SANDBOX"]),
  product_id: z.string(),
  original_transaction_id: z.string().min(1).max(240),
  purchased_at_ms: z.number().int().positive(),
  expiration_at_ms: z.number().int().positive(),
  event_timestamp_ms: z.number().int().positive(),
  grace_period_expiration_at_ms: z.number().int().nullish(),
  cancel_reason: z.string().nullish(),
  expiration_reason: z.string().nullish(),
});

/** Nævner hverken konto, produkt eller købs-id, og ikke altid butikken. */
export const revenueTransfer = z.object({
  id: revenueEvent.shape.id,
  type: z.literal("TRANSFER"),
  store: z.string().nullish(),
  environment: z.string().nullish(),
  transferred_from: z.array(z.string()).nullish(),
});

type EventData = Omit<
  z.infer<typeof revenueEvent>,
  "app_id" | "id" | "app_user_id"
>;

export function revenueSnapshot(
  e: EventData,
  brand: BrandKey,
  now: number,
): StoreSnapshot | null {
  const apple = e.store === "APP_STORE";
  if (!apple && e.store !== "PLAY_STORE") return null;
  const product = productsForBrand(brand).find((p) =>
    apple
      ? p.platform === "ios" && p.productId === e.product_id
      : p.platform === "android" &&
        e.product_id === `${p.productId}:${p.basePlanId}`,
  );
  if (!product) return null;
  const end = Math.max(
    e.expiration_at_ms,
    e.grace_period_expiration_at_ms ?? 0,
  );
  let state: StoreSnapshot["storeState"] =
    end > now
      ? end > e.expiration_at_ms
        ? "grace_period"
        : "active"
      : "expired";
  let autoRenew: boolean | null = null;
  switch (e.type) {
    case "INITIAL_PURCHASE":
    case "RENEWAL":
    case "UNCANCELLATION":
      autoRenew = true;
      break;
    case "SUBSCRIPTION_EXTENDED":
    case "REFUND_REVERSED":
      break;
    case "CANCELLATION":
    case "SUBSCRIPTION_PAUSED":
      autoRenew = false;
      if (!apple && e.cancel_reason === "BILLING_ERROR" && end <= now)
        state = "billing_retry";
      if (e.cancel_reason === "CUSTOMER_SUPPORT" && e.expiration_at_ms <= now)
        state = "revoked";
      break;
    case "EXPIRATION":
      // Loss of access at the end of grace does not rule out Play recovery.
      if (e.expiration_reason === "SUBSCRIPTION_PAUSED") state = "paused";
      else if (!apple && e.expiration_reason === "BILLING_ERROR")
        state = "billing_retry";
      else state = "expired";
      break;
    case "BILLING_ISSUE":
      if (end <= now) state = "billing_retry";
      break;
    default:
      return null;
  }
  return {
    provider: apple ? "apple" : "google",
    productId: product.productId,
    planTier: product.planTier,
    cycle: product.cycle,
    environment: e.environment === "PRODUCTION" ? "Production" : "Sandbox",
    storeState: state,
    periodStart: new Date(e.purchased_at_ms),
    periodEnd: new Date(end),
    eventAt: new Date(e.event_timestamp_ms),
    // Play order IDs are not purchase tokens. Namespace them in the unique transaction column.
    originalTransactionId: apple
      ? e.original_transaction_id
      : `play:${e.original_transaction_id}`,
    autoRenew,
  };
}
