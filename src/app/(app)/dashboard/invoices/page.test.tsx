// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import common from "@/i18n/messages/da/common.json";
import invoices from "@/i18n/messages/da/invoices.json";

const uninvoicedQuery = vi.hoisted(() => vi.fn());
const listRef = vi.hoisted(() => ({ current: [] as unknown[] }));
const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));

vi.mock("next/navigation", () => ({
  useRouter: () => router,
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/hooks/usePermission", () => ({
  usePermission: () => ({ canWrite: true }),
}));
vi.mock("@/hooks/useDebounce", () => ({ useDebounce: (v: unknown) => v }));
vi.mock("@/components/ModuleGuard", () => ({
  ModuleGuard: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/components/RoleModuleGuard", () => ({
  RoleModuleGuard: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/components/dashboard-nav", () => ({
  PageHeader: ({ actions }: { actions: React.ReactNode }) => actions,
}));
vi.mock("@/components/invoices/RecurringInvoicesPanel", () => ({
  RecurringInvoicesPanel: () => null,
}));
vi.mock("@/components/invoices/SendInvoiceDialog", () => ({
  SendInvoiceDialog: () => null,
}));
vi.mock("@/providers/trpc-provider", () => {
  const none = { useQuery: () => ({ data: undefined }) };
  const mutation = { useMutation: () => ({ mutate: vi.fn() }) };
  return {
    trpc: {
      useUtils: () => ({}),
      onboarding: { getCompanyProfile: none },
      invoices: {
        list: { useQuery: () => ({ data: listRef.current, isLoading: false }) },
        getStats: none,
        numberSeriesAudit: none,
        getUninvoicedSummary: {
          useQuery: (_input: unknown, options?: { enabled?: boolean }) => {
            if (options?.enabled !== false) uninvoicedQuery();
            return { data: undefined, isLoading: false, isError: false };
          },
        },
        update: mutation,
        sendEmail: mutation,
        generateFromTimeEntries: mutation,
      },
    },
  };
});

import InvoicesPage from "./page";

function invoice(n: number) {
  return {
    id: `i${n}`,
    invoiceNumber: `2026-${String(n).padStart(4, "0")}`,
    kind: "invoice",
    status: n % 2 ? "paid" : "sent",
    amount: "1000",
    issueDate: new Date(2026, 0, 1, 12, n),
    dueDate: null,
    client: { name: n === 1 ? "Sjælden Kunde" : `Kunde ${n}` },
  };
}

let root: Root;
let host: HTMLDivElement;

function render({ desktop = true, count = 301 } = {}) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.matchMedia = vi.fn(() => ({
    matches: desktop,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })) as never;
  listRef.current = Array.from({ length: count }, (_, i) => invoice(i + 1));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root.render(
      <NextIntlClientProvider
        locale="da"
        messages={{ invoices, common }}
        onError={() => {}}
      >
        <InvoicesPage />
      </NextIntlClientProvider>,
    ),
  );
}

const rows = () => host.querySelectorAll('[role="row"][tabindex="0"]');
const cards = () => host.querySelectorAll('a[href^="/dashboard/invoices/i"]');
const button = (text: RegExp) =>
  [...host.querySelectorAll("button")].find((b) =>
    text.test(b.textContent ?? ""),
  );

beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("fakturalisten", () => {
  it("tegner kun tabellen på en bred skærm og kun kort på en smal", () => {
    render({ count: 3 });
    expect([rows().length, cards().length]).toEqual([3, 0]);
    act(() => root.unmount());
    host.remove();
    render({ count: 3, desktop: false });
    expect([rows().length, cards().length]).toEqual([0, 3]);
  });

  it("viser 50 ad gangen og holder sig under 2.000 DOM-noder", () => {
    render();
    expect(rows()).toHaveLength(50);
    expect(host.querySelectorAll("*").length).toBeLessThan(2000);
    // Antallet i bunden er alle fakturaer, ikke kun de viste.
    expect(host.textContent).toContain("301 fakturaer");
    act(() => button(/Vis \d+ flere/)?.click());
    expect(rows()).toHaveLength(100);
  });

  it("viser ingen knap, når alt er vist", () => {
    render({ count: 50 });
    expect(rows()).toHaveLength(50);
    expect(button(/Vis \d+ flere/)).toBeUndefined();
  });

  it("søger i alle fakturaer, også dem der ikke er vist", () => {
    render();
    // Den ældste faktura ligger sidst.
    expect(host.textContent).not.toContain("Sjælden Kunde");
    const input = host.querySelector("input") as HTMLInputElement;
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(input, "sjælden");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(rows()).toHaveLength(1);
    expect(host.textContent).toContain("Sjælden Kunde");
  });

  it("folder listen sammen igen, når filteret skifter", () => {
    render();
    act(() => button(/Vis \d+ flere/)?.click());
    expect(rows()).toHaveLength(100);
    // 151 betalte fakturaer, så 100 rækker ville kunne vises uden nulstilling.
    act(() => button(/^Betalt/)?.click());
    expect(host.textContent).toContain("151 fakturaer");
    expect(rows()).toHaveLength(50);
  });

  it("henter ikke ufaktureret tid, før dialogen åbnes", () => {
    render({ count: 3 });
    expect(uninvoicedQuery).not.toHaveBeenCalled();
    act(() => button(/^Fra tid/i)?.click());
    expect(uninvoicedQuery).toHaveBeenCalled();
  });
});
