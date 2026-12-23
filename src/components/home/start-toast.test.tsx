// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useTimerStore } from "@/stores/timerStore";
import { FirstTimer } from "./FirstTimer";
import { HomeQuickStart } from "./HomeQuickStart";
import { HomeToday } from "./HomeToday";

const h = vi.hoisted(() => ({
  success: vi.fn(),
  items: [] as unknown[],
  recent: [] as unknown[],
  entries: [] as unknown[],
}));
vi.mock("sonner", () => ({
  toast: { success: h.success, info: vi.fn(), warning: vi.fn() },
}));
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
  useLocale: () => "da",
}));
vi.mock("@/i18n/shared-text", () => ({ sharedT: (_: string, k: string) => k }));
vi.mock("@/providers/trpc-provider", () => ({
  trpc: {
    useUtils: () => ({}),
    onboarding: {
      createExampleProject: { useMutation: () => ({ isPending: false }) },
    },
    dashboard: {
      homeQuickStart: { useQuery: () => ({ data: h.items }) },
      homeToday: {
        useQuery: () => ({
          data: { date: "2026-12-22", totalHours: 1, entries: h.entries },
        }),
      },
    },
    time: { getRecent: { useQuery: () => ({ data: h.recent }) } },
    coverage: { getSummary: { useQuery: () => ({ data: undefined }) } },
  },
}));

const entry = { description: "Møde", projectId: null, clientId: null };
const host = document.createElement("div");
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  h.success.mockClear();
  h.items = [];
  h.recent = [];
  h.entries = [];
  useTimerStore.setState(useTimerStore.getInitialState());
  root = createRoot(host);
});
afterEach(async () => {
  await act(() => root.unmount());
  useTimerStore.setState(useTimerStore.getInitialState());
  vi.unstubAllGlobals();
});

it.each([
  ["first timer", <FirstTimer key="a" allowExample={false} />, () => {}],
  ["empty quick start", <HomeQuickStart key="b" showProjects />, () => {}],
  [
    "continue last",
    <HomeQuickStart key="c" showProjects />,
    () => {
      h.recent = [{ ...entry, entryId: "e1" }];
    },
  ],
  [
    "most used",
    <HomeQuickStart key="d" showProjects />,
    () => {
      h.items = [{ key: "k", clientId: "c1", clientName: "Kunde" }];
    },
  ],
  [
    "continue today's entry",
    <HomeToday key="e" />,
    () => {
      h.entries = [{ ...entry, id: "e1", hours: 1, isBilled: false }];
    },
  ],
])("says started once on a fast double click: %s", async (_, ui, prepare) => {
  prepare();
  await act(() => root.render(ui));
  const button = host.querySelector("button");
  // Begge klik rammer, før React har låst knappen.
  await act(() => {
    button?.click();
    button?.click();
  });
  expect(useTimerStore.getState().isRunning).toBe(true);
  expect(h.success).toHaveBeenCalledTimes(1);
});
