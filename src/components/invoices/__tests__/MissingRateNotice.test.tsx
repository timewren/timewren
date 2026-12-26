// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import common from "@/i18n/messages/da/common.json";
import invoices from "@/i18n/messages/da/invoices.json";

const state = vi.hoisted(() => ({ hoursWithoutRate: 0 }));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/providers/trpc-provider", () => ({
  trpc: {
    invoices: {
      getUninvoicedSummary: {
        useQuery: () => ({
          isLoading: false,
          data: [
            {
              client: { id: "c1", name: "Kunde A/S" },
              entryIds: ["e1"],
              entryCount: 1,
              totalHours: 3,
              registeredHours: 3,
              totalAmount: 0,
              hoursWithoutRate: state.hoursWithoutRate,
              projects: [],
            },
          ],
        }),
      },
      generateFromTimeEntries: {
        useMutation: () => ({ mutate: vi.fn(), isPending: false }),
      },
    },
  },
}));

import { GenerateFromTimeEntriesModal } from "../GenerateFromTimeEntriesModal";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const render = (node: React.ReactNode) =>
  act(async () =>
    root.render(
      <NextIntlClientProvider locale="da" messages={{ invoices, common }}>
        {node}
      </NextIntlClientProvider>,
    ),
  );

const notice = () => container.querySelector('p[role="status"]')?.textContent;

it.each([
  [3, true],
  [0, false],
])(
  "generate dialog with %s hours without a rate: notice %s",
  async (hoursWithoutRate, shown) => {
    state.hoursWithoutRate = hoursWithoutRate;
    await render(<GenerateFromTimeEntriesModal isOpen onClose={vi.fn()} />);
    const client = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Kunde A/S"),
    );
    await act(async () => client?.click());
    expect(container.textContent).toContain("Generér faktura (");
    expect(notice()?.includes("har ingen timepris") ?? false).toBe(shown);
  },
);
