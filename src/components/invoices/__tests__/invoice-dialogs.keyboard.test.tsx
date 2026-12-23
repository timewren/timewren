// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import common from "@/i18n/messages/da/common.json";
import invoices from "@/i18n/messages/da/invoices.json";
import { EconomicExportModal } from "../EconomicExportModal";
import { GenerateFromTimeEntriesModal } from "../GenerateFromTimeEntriesModal";

const state = vi.hoisted(() => ({ isPending: false }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/providers/trpc-provider", () => {
  const empty = { useQuery: () => ({ data: undefined, isLoading: false }) };
  return {
    trpc: {
      invoices: {
        getUninvoicedSummary: empty,
        generateFromTimeEntries: {
          useMutation: () => ({ mutate: vi.fn(), isPending: state.isPending }),
        },
      },
      integrations: {
        getEconomicLayouts: empty,
        getEconomicPaymentTerms: empty,
        getEconomicProducts: empty,
        getEconomicLineSettings: empty,
      },
    },
  };
});

let container: HTMLElement;
let root: Root;
beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const dialogs: [
  string,
  string,
  (onClose: () => void, busy: boolean) => ReactNode,
][] = [
  [
    "invoice from time",
    invoices.generate.title,
    (onClose, busy) => {
      state.isPending = busy;
      return <GenerateFromTimeEntriesModal isOpen onClose={onClose} />;
    },
  ],
  [
    "e-conomic export",
    invoices.economic.title,
    (onClose, busy) => (
      <EconomicExportModal
        isOpen
        onClose={onClose}
        onExport={vi.fn()}
        isLoading={busy}
      />
    ),
  ],
];

describe.each(dialogs)("%s", (_, title, element) => {
  const render = (onClose: () => void, busy: boolean) =>
    act(async () =>
      root.render(
        <NextIntlClientProvider locale="da" messages={{ invoices, common }}>
          {element(onClose, busy)}
        </NextIntlClientProvider>,
      ),
    );
  const pressEscape = () =>
    act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });

  it("has a name, takes focus and closes on Escape", async () => {
    const onClose = vi.fn();
    await render(onClose, false);
    const dialog = document.querySelector('[role="dialog"]');
    const name = document.getElementById(
      dialog?.getAttribute("aria-labelledby") ?? "",
    );
    expect(name?.textContent).toBe(title);
    expect(dialog?.contains(document.activeElement)).toBe(true);
    await pressEscape();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("cannot be closed while it is saving", async () => {
    const onClose = vi.fn();
    await render(onClose, true);
    await pressEscape();
    for (const b of document.querySelectorAll("button"))
      await act(async () => b.click());
    expect(onClose).not.toHaveBeenCalled();
  });
});
