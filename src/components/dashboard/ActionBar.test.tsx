// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadMessages } from "@/i18n/messages/load";
import { ActionBar } from "./ActionBar";

const data = vi.hoisted(() => ({ packages: [] as unknown[] }));
vi.mock("@/hooks/useModules", () => ({
  useModules: () => ({ isEnabled: () => true, isPlaceholder: false }),
}));
vi.mock("@/providers/trpc-provider", () => ({
  trpc: {
    tasks: { getStats: { useQuery: () => ({ data: { overdue: 2 } }) } },
    prepaid: { list: { useQuery: () => ({ data: data.packages }) } },
    clients: { listWithStats: { useQuery: () => ({ data: [] }) } },
  },
}));

const card = (remainingHours: string, daysLeft: number) => ({
  remainingHours,
  totalHours: "20",
  expiryDate: new Date(Date.now() + daysLeft * 86_400_000),
});

let container: HTMLElement;
let root: Root;
beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-22T11:00:00Z") });
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});
async function show(packages: unknown[]) {
  data.packages = packages;
  const messages = await loadMessages("da");
  act(() =>
    root.render(
      <NextIntlClientProvider locale="da" messages={messages}>
        <ActionBar />
      </NextIntlClientProvider>,
    ),
  );
  return [...container.querySelectorAll('[role="listitem"]')].map(
    (item) => item.querySelector("p")?.textContent,
  );
}

it("leaves the cards KlippekortAlerts already names to that banner", async () => {
  // Lav saldo og udløb inden for 7 dage står allerede øverst på Overblik
  const titles = await show([card("1", 90), card("15", 0), card("15", 7)]);
  expect(titles).toHaveLength(1);
  expect(titles[0]).toContain("2");
});

it("still warns about cards that expire in 8 to 14 days", async () => {
  const titles = await show([
    card("15", 7),
    card("15", 8),
    card("15", 14),
    card("15", 15),
  ]);
  expect(titles).toContain("2 klippekort udløber snart");
});

it("leaves a card that is both low and close to expiry to the banner", async () => {
  // Lav (3 af 20) og kritisk (1 af 20) saldo står allerede i KlippekortAlerts
  const titles = await show([card("1", 10), card("3", 10), card("15", 10)]);
  expect(titles).toContain("1 klippekort udløber snart");
});
