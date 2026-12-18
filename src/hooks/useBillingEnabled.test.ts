import { expect, it, vi } from "vitest";
import { useBillingEnabled } from "./useBillingEnabled";

const query = vi.hoisted(() => vi.fn());
vi.mock("@/providers/trpc-provider", () => ({
  trpc: { subscription: { billingEnabled: { useQuery: query } } },
}));

it.each([
  ["loading", undefined, false],
  ["error", undefined, false],
  ["error", "alunta", false],
  ["success", "stripe", false],
  ["success", "alunta", true],
])(
  "allows onboarding prices only for confirmed Alunta (%s, %s)",
  (status, provider, expected) => {
    query.mockReturnValue({
      isLoading: status === "loading",
      isSuccess: status === "success",
      data: provider
        ? { enabled: true, checkoutAvailable: true, provider }
        : undefined,
    });
    expect(useBillingEnabled().showOnboardingPrices).toBe(expected);
  },
);
