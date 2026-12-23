// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Et opslag, der fejler, må aldrig ligne "du har intet abonnement": kunden
// kunne så købe en gang til.

const mocks = vi.hoisted(() => ({
  details: {} as Record<string, unknown>,
  refetch: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ replace: vi.fn() }),
}));
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
  useLocale: () => "da",
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
vi.mock("@/components/BrandContext", () => ({
  useBrand: () => ({ key: "timetrack" }),
}));
vi.mock("@/components/dashboard-nav", () => ({ PageHeader: () => null }));
vi.mock("@/hooks/useBillingEnabled", () => ({
  useBillingEnabled: () => ({
    enabled: true,
    checkoutAvailable: true,
    provider: "alunta",
    isLoading: false,
  }),
}));
vi.mock("@/lib/auth-client", () => ({
  useActiveOrganization: () => ({ data: undefined, isPending: false }),
  useListOrganizations: () => ({ data: [], isPending: false }),
}));
vi.mock("@/providers/trpc-provider", () => {
  const node = (path: string[]): unknown =>
    new Proxy(() => undefined, {
      get(_target, prop: string) {
        if (prop === "useQuery") {
          return () =>
            path.join(".") === "subscription.getDetails"
              ? mocks.details
              : { data: undefined, isLoading: false };
        }
        if (prop === "useMutation") {
          return () => ({ mutateAsync: vi.fn(), isPending: false });
        }
        if (prop === "useUtils") return () => node(["utils"]);
        return node([...path, prop]);
      },
    });
  return { trpc: node([]) };
});

import SubscriptionPage from "./page";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

async function render() {
  await act(async () => root.render(<SubscriptionPage />));
}

const button = (text: string) =>
  [...container.querySelectorAll("button")].find((b) =>
    b.textContent?.includes(text),
  );

beforeEach(() => {
  mocks.refetch.mockClear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe("abonnementssiden", () => {
  it.each([
    ["opslaget fejlede", { isError: true }],
    ["opslaget aldrig blev sendt (offline)", { isPaused: true }],
  ])("viser en hentefejl og ingen planknap, når %s", async (_name, state) => {
    mocks.details = {
      data: undefined,
      isLoading: false,
      isFetching: false,
      refetch: mocks.refetch,
      ...state,
    };

    await render();

    expect(container.textContent).toContain("states.loadFailed");
    expect(container.textContent).not.toContain("states.none");
    expect(button("states.choosePlan")).toBeUndefined();

    await act(async () => button("states.retry")?.click());
    expect(mocks.refetch).toHaveBeenCalledOnce();
  });

  it("viser planknappen efter et svar uden abonnement", async () => {
    mocks.details = {
      data: null,
      isLoading: false,
      isError: false,
      refetch: mocks.refetch,
    };

    await render();

    expect(container.textContent).toContain("states.none");
    expect(button("states.choosePlan")).toBeDefined();
  });
});
