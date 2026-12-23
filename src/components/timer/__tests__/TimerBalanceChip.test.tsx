// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TimerBalanceChip } from "../TimerBalanceChip";

const h = vi.hoisted(() => ({
  packages: [] as Record<string, unknown>[],
  sessionId: "s1" as string | null,
  listOptions: [] as Record<string, unknown>[],
  budgetOptions: [] as Record<string, unknown>[],
  warn: vi.fn(),
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));
vi.mock("sonner", () => ({ toast: { warning: h.warn } }));
vi.mock("@/hooks/useModules", () => ({
  useModules: () => ({ isEnabled: () => true, isPlaceholder: false }),
}));
vi.mock("@/providers/trpc-provider", () => ({
  trpc: {
    prepaid: {
      listForTime: {
        useQuery: (_input: unknown, opts: Record<string, unknown>) => {
          h.listOptions.push(opts);
          return { data: h.packages };
        },
      },
    },
    timerSync: {
      getState: {
        useQuery: () => ({
          data: {
            sessionId: h.sessionId,
            prepaidChoice: {
              clientId: "c1",
              mode: "package",
              packageId: "p1",
            },
          },
        }),
      },
    },
    projects: {
      monthlyBudget: {
        useQuery: (_input: unknown, opts: Record<string, unknown>) => {
          h.budgetOptions.push(opts);
          return { data: undefined };
        },
      },
    },
  },
}));

const pkg = (remainingHours: string) => ({
  id: "p1",
  name: "Kort",
  clientId: "c1",
  remainingHours,
  totalHours: "10.00",
  overdraftPolicy: null,
});

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const render = (props: { elapsedSeconds: number; isRunning: boolean }) =>
  act(async () =>
    root.render(<TimerBalanceChip clientId="c1" projectId="pr1" {...props} />),
  );

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  root = createRoot(host);
  h.warn.mockReset();
  h.listOptions.length = 0;
  h.budgetOptions.length = 0;
  h.sessionId = "s1";
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it("henter saldoen igen løbende, mens timeren kører, og ikke når den står stille", async () => {
  h.packages = [pkg("5.00")];
  await render({ elapsedSeconds: 60, isRunning: true });
  // Hvert minut, fast: hverken 0 (konstant) eller en time (for sjældent)
  expect(h.listOptions.at(-1)?.refetchInterval).toBe(60_000);
  expect(h.listOptions.at(-1)?.enabled).toBe(true);
  await render({ elapsedSeconds: 60, isRunning: false });
  expect(h.listOptions.at(-1)?.refetchInterval).toBe(false);

  // En kollegas registrering når frem ved næste hentning: lav saldo og advarsel
  h.packages = [pkg("0.50")];
  await render({ elapsedSeconds: 60, isRunning: true });
  expect(h.warn).toHaveBeenCalledOnce();
  expect(host.textContent).toContain("prepaidLeft");
});

it("advarer igen i en ny session på samme lave saldo, uden at baren genindlæses", async () => {
  h.packages = [pkg("0.50")];
  await render({ elapsedSeconds: 60, isRunning: true });
  await render({ elapsedSeconds: 120, isRunning: true });
  expect(h.warn).toHaveBeenCalledOnce();

  // Stoppet og startet igen: ny session fra serveren
  h.sessionId = "s2";
  await render({ elapsedSeconds: 5, isRunning: true });
  expect(h.warn).toHaveBeenCalledTimes(2);

  // Uden serverens session-id: en nulstillet timer starter forfra
  h.sessionId = null;
  await render({ elapsedSeconds: 5, isRunning: true });
  expect(h.warn).toHaveBeenCalledTimes(3);
  await render({ elapsedSeconds: 0, isRunning: false });
  await render({ elapsedSeconds: 5, isRunning: true });
  expect(h.warn).toHaveBeenCalledTimes(4);
});

it("henter projektets budget hvert minut, når kunden ikke har et klippekort", async () => {
  h.packages = [];
  await render({ elapsedSeconds: 60, isRunning: true });
  expect(h.budgetOptions.at(-1)).toMatchObject({
    enabled: true,
    refetchInterval: 60_000,
  });
  await render({ elapsedSeconds: 60, isRunning: false });
  expect(h.budgetOptions.at(-1)?.refetchInterval).toBe(false);
});

it("advarer ikke igen, når serveren bekræfter den lokale start (null → s1)", async () => {
  h.packages = [pkg("0.50")];
  h.sessionId = null;
  await render({ elapsedSeconds: 5, isRunning: true });
  expect(h.warn).toHaveBeenCalledOnce();
  h.sessionId = "s1";
  await render({ elapsedSeconds: 35, isRunning: true });
  await render({ elapsedSeconds: 65, isRunning: true });
  expect(h.warn).toHaveBeenCalledOnce();
  // En ny session derefter advarer stadig
  h.sessionId = "s2";
  await render({ elapsedSeconds: 5, isRunning: true });
  expect(h.warn).toHaveBeenCalledTimes(2);
});
