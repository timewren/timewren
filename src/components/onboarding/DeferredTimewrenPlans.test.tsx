// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { DeferredTimewrenPlans } from "./DeferredTimewrenPlans";

const mocks = vi.hoisted(() => ({
  hasEntry: false,
  invalidate: vi.fn(async () => undefined),
  dismiss: vi.fn(async () => undefined),
}));
vi.mock("@/providers/trpc-provider", () => ({
  trpc: {
    useUtils: () => ({
      user: { getProfile: { invalidate: mocks.invalidate } },
    }),
    onboarding: {
      hasPersonalTime: { useQuery: () => ({ data: mocks.hasEntry }) },
    },
    user: {
      dismissBanner: { useMutation: () => ({ mutateAsync: mocks.dismiss }) },
    },
  },
}));
vi.mock("@/components/ui/Modal", () => ({
  Modal: ({ children }: { children: ReactNode }) => (
    <div role="dialog">{children}</div>
  ),
}));
vi.mock("@/components/subscription/TimewrenBillingPanel", () => ({
  TimewrenBillingPanel: ({
    onContinueFree,
  }: {
    onContinueFree: () => void;
  }) => (
    <button type="button" onClick={onContinueFree}>
      Free
    </button>
  ),
}));
it.each(["entry", "deadline", "offline"])(
  "waits for the first personal entry or 72 hours (%s)",
  async (trigger) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.useFakeTimers();
    vi.clearAllMocks();
    mocks.hasEntry = false;
    if (trigger === "offline")
      mocks.dismiss.mockRejectedValueOnce(new Error("offline"));
    const host = document.createElement("div");
    const root = createRoot(host);
    const createdAt = new Date();
    const render = () =>
      act(async () =>
        root.render(<DeferredTimewrenPlans createdAt={createdAt} />),
      );
    try {
      await render();
      await act(async () => {
        vi.advanceTimersByTime(72 * 3600000 - 1);
      });
      expect(host.querySelector("[role=dialog]")).toBeNull();
      if (trigger !== "deadline") {
        mocks.hasEntry = true;
        await render();
      } else
        await act(async () => {
          vi.advanceTimersByTime(1);
        });
      expect(host.querySelector("[role=dialog]")).toBeTruthy();
      await act(async () => host.querySelector("button")?.click());
      expect(mocks.dismiss).toHaveBeenCalledExactlyOnceWith({
        key: "timewren-plans",
      });
      expect(mocks.invalidate).toHaveBeenCalledTimes(
        trigger === "offline" ? 0 : 1,
      );
      expect(host.querySelector("[role=dialog]")).toBeNull();
    } finally {
      await act(async () => root.unmount());
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  },
);
