// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import OnboardingPage from "@/app/(app)/dashboard/onboarding/page";
import { OnboardingModal } from "./OnboardingModal";

const h = vi.hoisted(() => ({
  write: vi.fn(async () => ({})),
  retry: vi.fn(),
  billing: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({}),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("@/lib/auth-client", () => ({ useSession: () => ({}) }));
vi.mock("@/providers/trpc-provider", () => {
  const node: object = new Proxy(() => node, {
    get: (_, key) =>
      key === "billingEnabled"
        ? { useQuery: h.billing }
        : key === "useQuery"
          ? () => ({})
          : key === "useMutation"
            ? () => ({ mutateAsync: h.write, mutate: vi.fn() })
            : node,
  });
  return { trpc: node };
});
vi.mock("./SubscriptionStep", () => ({ SubscriptionStep: () => "prices" }));
vi.mock("./CompanyInfoStep", () => ({ CompanyInfoStep: () => "company" }));
vi.mock("./CompleteStep", () => ({ CompleteStep: () => null }));
vi.mock("./DataImportStep", () => ({ DataImportStep: () => null }));
vi.mock("./FirstClientStep", () => ({ FirstClientStep: () => null }));

it.each([OnboardingPage, OnboardingModal])(
  "%s waits for confirmed billing before writing",
  async (Guide) => {
    vi.clearAllMocks();
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      const data = {
        enabled: true,
        checkoutAvailable: true,
        provider: "alunta",
      };
      h.billing.mockReturnValue({
        isLoading: false,
        isError: true,
        isSuccess: false,
        data,
        refetch: h.retry,
      });
      await act(async () => root.render(<Guide />));
      expect(h.write).not.toHaveBeenCalled();
      expect(container.textContent).not.toContain("prices");
      await act(async () => container.querySelector("button")?.click());
      expect(h.retry).toHaveBeenCalledTimes(1);
      h.billing.mockReturnValue({ isSuccess: true, data });
      await act(async () => root.render(<Guide />));
      expect(container.textContent).toContain("prices");
      expect(h.write).not.toHaveBeenCalled();
      h.billing.mockReturnValue({
        isSuccess: true,
        data: { ...data, provider: "stripe" },
      });
      await act(async () => root.render(<Guide />));
      expect(h.write).toHaveBeenCalledTimes(1);
      expect(container.textContent).toContain("company");
    } finally {
      act(() => root.unmount());
    }
  },
);
