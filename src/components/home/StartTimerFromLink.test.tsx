// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  search: "start=timer&plan=solo",
  recent: [] as Array<{ clientId: string | null; projectId: string | null }>,
  running: false,
  startTimer: vi.fn(),
  replace: vi.fn(),
  input: undefined as unknown,
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(h.search),
  useRouter: () => ({ replace: h.replace }),
  usePathname: () => "/dashboard",
}));
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), info: vi.fn() } }));
vi.mock("@/providers/trpc-provider", () => ({
  trpc: {
    time: {
      getRecent: {
        useQuery: (input: unknown, opts: { enabled: boolean }) => {
          h.input = input;
          return opts.enabled
            ? { data: h.recent, isSuccess: true }
            : { data: undefined, isSuccess: false };
        },
      },
    },
  },
}));
vi.mock("@/stores/timerStore", () => ({
  useTimerStore: {
    getState: () => ({ isRunning: h.running, startTimer: h.startTimer }),
  },
  isGenuinePause: () => false,
}));

const { StartTimerFromLink } = await import("./StartTimerFromLink");

async function render(showProjects = true) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  await act(async () =>
    root.render(<StartTimerFromLink showProjects={showProjects} />),
  );
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
}

beforeEach(() => {
  h.search = "start=timer&plan=solo";
  h.recent = [];
  h.running = false;
  h.startTimer.mockReset();
  h.replace.mockReset();
});

it("starter timeren på sidste kunde og projekt og fjerner kun start-parameteren", async () => {
  h.recent = [{ clientId: "k1", projectId: "p1" }];
  await render();
  expect(h.startTimer).toHaveBeenCalledWith({
    clientId: "k1",
    projectId: "p1",
  });
  expect(h.replace).toHaveBeenCalledWith("/dashboard?plan=solo", {
    scroll: false,
  });
  // Eksempeldata må ikke bestemme kunden (dækket mod databasen i
  // time-getrecent-real.dbtest.ts).
  expect(h.input).toEqual({ limit: 1, realOnly: true });
});

it("starter uden kunde for en bruger uden tidligere tid", async () => {
  await render();
  expect(h.startTimer).toHaveBeenCalledWith({
    clientId: undefined,
    projectId: undefined,
  });
});

it("rører ikke en timer, der allerede kører", async () => {
  h.running = true;
  await render();
  expect(h.startTimer).not.toHaveBeenCalled();
  expect(h.replace).toHaveBeenCalled();
});

it("gør intet uden parameteren", async () => {
  h.search = "";
  await render();
  expect(h.startTimer).not.toHaveBeenCalled();
  expect(h.replace).not.toHaveBeenCalled();
});

it("bruger ikke projektet, når projektmodulet er slået fra", async () => {
  h.recent = [{ clientId: "k1", projectId: "p1" }];
  await render(false);
  expect(h.startTimer).toHaveBeenCalledWith({
    clientId: "k1",
    projectId: undefined,
  });
});
