// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { HomeQuickStart } from "./HomeQuickStart";

const state = vi.hoisted(() => ({ isRunning: false, startTimer: vi.fn() }));
vi.mock("@/stores/timerStore", () => ({
  useTimerStore: (select: (s: typeof state) => unknown) => select(state),
  isGenuinePause: () => false,
}));
vi.mock("@/providers/trpc-provider", () => ({
  trpc: {
    dashboard: { homeQuickStart: { useQuery: () => ({ data: [] }) } },
    time: { getRecent: { useQuery: () => ({ data: [] }) } },
  },
}));
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("sonner", () => ({ toast: { success: vi.fn() } }));

it.each([true, false])(
  "starts a timer from the email target with no history (projects %s)",
  async (showProjects) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const host = document.createElement("div");
    const root = createRoot(host);
    try {
      state.isRunning = false;
      state.startTimer.mockClear();
      await act(() =>
        root.render(<HomeQuickStart showProjects={showProjects} />),
      );
      const section = host
        .querySelector("#hjem-hurtigstart")
        ?.closest("section");
      section?.querySelector("button")?.click();
      expect(state.startTimer).toHaveBeenCalledWith({});
      state.isRunning = true;
      await act(() =>
        root.render(<HomeQuickStart showProjects={showProjects} />),
      );
      expect(section?.querySelector("button")?.disabled).toBe(true);
    } finally {
      await act(() => root.unmount());
      vi.unstubAllGlobals();
    }
  },
);
