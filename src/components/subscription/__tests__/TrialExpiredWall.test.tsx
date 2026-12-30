// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadMessages } from "@/i18n/messages/load";

const h = vi.hoisted(() => ({ signOut: vi.fn(), toastError: vi.fn() }));
vi.mock("@/lib/auth-client", () => ({ signOut: h.signOut }));
vi.mock("sonner", () => ({ toast: { error: h.toastError } }));
vi.mock("@/hooks/useBillingEnabled", () => ({
  useBillingEnabled: () => ({ enabled: true, provider: "alunta" }),
}));
vi.mock("@/components/subscription/TimewrenBillingPanel", () => ({
  TimewrenBillingPanel: () => null,
}));
vi.mock("@/providers/trpc-provider", () => {
  const useMutation = () => ({ mutate: vi.fn(), isPending: false });
  return {
    trpc: {
      foundingTier: { getMyTier: { useQuery: () => ({ data: undefined }) } },
      subscription: {
        createCheckoutSession: { useMutation },
        createPortalSession: { useMutation },
      },
      timewrenBilling: { portal: { useMutation } },
    },
  };
});

import { TrialExpiredWall } from "../TrialExpiredWall";

let root: ReturnType<typeof createRoot> | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  h.signOut.mockReset();
  h.toastError.mockReset();
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  vi.unstubAllGlobals();
});

it.each([
  ["lykkes", null, [["/login"]], 0],
  ["fejler", { status: 503 }, [], 1],
])("når log ud %s", async (_name, error, visits, toasts) => {
  h.signOut.mockResolvedValue({ data: null, error });
  const messages = (await loadMessages("da")) as never;
  const el = document.createElement("div");
  root = createRoot(el);
  await act(async () =>
    root?.render(
      <NextIntlClientProvider locale="da" messages={messages}>
        <TrialExpiredWall subscription={null} />
      </NextIntlClientProvider>,
    ),
  );
  const assign = vi.fn();
  vi.stubGlobal("location", { assign });
  const button = [...el.querySelectorAll("button")].find(
    (b) => b.textContent === "Log ud",
  );
  expect(button).toBeDefined();
  await act(async () => button?.click());
  expect(assign.mock.calls).toEqual(visits);
  expect(h.toastError).toHaveBeenCalledTimes(toasts);
});
