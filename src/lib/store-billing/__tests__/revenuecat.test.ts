import { expect, it } from "vitest";
import { revenueSnapshot } from "../revenuecat";
import { hasActiveWebSubscription } from "../state";

const event = {
  type: "INITIAL_PURCHASE",
  store: "PLAY_STORE",
  product_id: "solo:yearly",
  original_transaction_id: "GPA.1",
  purchased_at_ms: 1000,
  expiration_at_ms: 9000,
  event_timestamp_ms: 2000,
  environment: "PRODUCTION",
} as const;
it("blocks a live row that Stripe bills", () => {
  expect(hasActiveWebSubscription({ status: "active" }, true)).toBe(true);
});
it("allows a live row that neither Alunta nor Stripe bills (#1497)", () => {
  expect(hasActiveWebSubscription({ status: "active" }, false)).toBe(false);
});
it("matches only the right brand, base plan and store", () => {
  expect(revenueSnapshot(event, "timetrack", 3000)).toMatchObject({
    planTier: "solo",
    cycle: "yearly",
    periodEnd: new Date(9000),
  });
  expect(revenueSnapshot(event, "timewren", 3000)).toBeNull();
  expect(
    revenueSnapshot(
      { ...event, product_id: "timewren_private_monthly:monthly" },
      "timewren",
      3000,
    ),
  ).toMatchObject({ planTier: "privat" });
  expect(
    revenueSnapshot({ ...event, store: "APP_STORE" }, "timetrack", 3000),
  ).toBeNull();
});
it("keeps access through cancellation and grace but not expiration", () => {
  const derive = (type: string) =>
    revenueSnapshot({ ...event, type }, "timetrack", 3000);
  expect(derive("CANCELLATION")).toMatchObject({
    storeState: "active",
    autoRenew: false,
  });
  expect(derive("EXPIRATION")).toMatchObject({ storeState: "expired" });
  expect(derive("PRODUCT_CHANGE")).toBeNull();
  expect(
    revenueSnapshot(
      { ...event, type: "BILLING_ISSUE", grace_period_expiration_at_ms: 15000 },
      "timetrack",
      10000,
    ),
  ).toMatchObject({ storeState: "grace_period", periodEnd: new Date(15000) });
});

it.each([
  ["EXPIRATION", "SUBSCRIPTION_PAUSED", "paused"],
  ["EXPIRATION", "BILLING_ERROR", "billing_retry"],
  ["CANCELLATION", "BILLING_ERROR", "billing_retry"],
  ["EXPIRATION", "UNSUBSCRIBE", "expired"],
])("preserves Play recovery state for %s / %s", (type, reason, storeState) => {
  const reasonField =
    type === "EXPIRATION" ? "expiration_reason" : "cancel_reason";
  expect(
    revenueSnapshot(
      { ...event, type, [reasonField]: reason },
      "timetrack",
      10000,
    ),
  ).toMatchObject({ storeState });
});
