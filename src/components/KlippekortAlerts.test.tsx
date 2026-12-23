// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadMessages } from "@/i18n/messages/load";
import { ActionBar } from "./dashboard/ActionBar";
import { KlippekortAlerts } from "./KlippekortAlerts";

const data = vi.hoisted(() => ({
  expiring: [] as unknown[],
  low: [] as unknown[],
  active: [] as unknown[],
}));
vi.mock("@/hooks/useModules", () => ({
  useModules: () => ({ isEnabled: () => true, isPlaceholder: false }),
}));
vi.mock("@/providers/trpc-provider", () => ({
  trpc: {
    prepaid: {
      getExpiring: { useQuery: () => ({ data: data.expiring }) },
      getLowBalance: { useQuery: () => ({ data: data.low }) },
      list: { useQuery: () => ({ data: data.active }) },
    },
    tasks: { getStats: { useQuery: () => ({ data: { overdue: 0 } }) } },
    clients: { listWithStats: { useQuery: () => ({ data: [] }) } },
  },
}));

const expiring = (id: string, remainingHours: number, days: number) => ({
  id,
  name: `Kort ${id}`,
  clientName: "Acme",
  remainingHours,
  totalHours: 20,
  daysUntilExpiry: days,
  daysSinceExpiry: 0,
  isExpired: false,
});
const low = (id: string, remainingHours: string) => ({
  id,
  name: `Kort ${id}`,
  client: { name: "Acme" },
  remainingHours,
  totalHours: "20",
});

let container: HTMLElement;
let root: Root;
beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  data.active = [];
});
async function show(expiringCards: unknown[], lowCards: unknown[]) {
  data.expiring = expiringCards;
  data.low = lowCards;
  const messages = await loadMessages("da");
  act(() =>
    root.render(
      <NextIntlClientProvider locale="da" messages={messages}>
        <KlippekortAlerts />
        <ActionBar />
      </NextIntlClientProvider>,
    ),
  );
}
const lines = () =>
  [...container.querySelectorAll("p.font-medium")].map(
    (title) => title.parentElement?.textContent ?? "",
  );

it("names a card that both expires and runs low once, with both facts", async () => {
  await show([expiring("a", 1, 5)], [low("a", "1")]);
  expect(lines()).toHaveLength(1);
  expect(lines()[0]).toContain("om 5 dage");
  expect(lines()[0]).toContain("1 timer tilbage");
  // Kritisk saldo vinder over et udløb, der alene kun er en advarsel
  expect(container.querySelector(".bg-red-50")).not.toBeNull();

  // Den lave saldo dukker ikke op igen, når linjen er lukket
  act(() => container.querySelector("button")?.click());
  expect(lines()).toHaveLength(0);
});

it("keeps the low balance line for a card that expires later", async () => {
  await show(
    [expiring("a", 1, 15), expiring("b", 15, 5)],
    [low("a", "1"), low("c", "3")],
  );
  expect(lines()).toHaveLength(3);
  expect(lines().join()).toContain("Kort a har kun 1");
  expect(lines().join()).toContain("Kort b");
  expect(lines().join()).toContain("Kort c");
});

it.each([8, 14])(
  "warns once, with the expiry, about a low card that expires in %i days",
  async (days) => {
    data.active = [
      {
        remainingHours: "3",
        totalHours: "20",
        expiryDate: new Date(Date.now() + days * 86_400_000),
      },
    ];
    await show([expiring("a", 3, days)], [low("a", "3")]);
    expect(lines()).toHaveLength(1);
    expect(lines()[0]).toContain(`om ${days} dage`);
    expect(lines()[0]).toContain("3 timer tilbage");
    // ActionBar må ikke nævne det samme kort igen
    expect(container.querySelector('[role="listitem"]')).toBeNull();
  },
);

it("leaves a card with plenty of hours that expires in 10 days to ActionBar", async () => {
  data.active = [
    {
      remainingHours: "15",
      totalHours: "20",
      expiryDate: new Date(Date.now() + 10 * 86_400_000),
    },
  ];
  await show([expiring("a", 15, 10)], []);
  expect(lines()).toHaveLength(0);
  expect(container.querySelectorAll('[role="listitem"]')).toHaveLength(1);
});
