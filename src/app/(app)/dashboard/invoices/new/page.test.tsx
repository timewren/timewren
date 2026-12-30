// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// Samme reference på tværs af renders; en test skifter den ud som ved en refetch
const state = vi.hoisted(() => ({
  entries: [] as Record<string, string | null>[],
  create: vi.fn(),
  refetch: vi.fn(),
  toastError: vi.fn(),
  selectClient: (_id: string) => {},
}));
const entries = (...rows: [string, string, string | null][]) =>
  rows.map(([id, hours, billableRate]) => ({
    id,
    hours,
    billableRate,
    date: "2026-12-01",
    description: id,
  }));
const defaultEntries = () =>
  entries(["a", "1.50", "600"], ["b", "2.00", "500"]);
vi.mock("next-intl", async (original) => ({
  ...(await original<typeof import("next-intl")>()),
  useTranslations: () => (key: string, values?: { amount?: string }) =>
    values?.amount ? `${key} ${values.amount}` : key,
  useLocale: () => "da",
}));
vi.mock("sonner", () => ({
  toast: { error: state.toastError, info: vi.fn(), success: vi.fn() },
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams("clientId=c1"),
}));
vi.mock("@/components/ui/ClientSearchCombobox", () => ({
  ClientSearchCombobox: (props: { onChange: (id: string) => void }) => {
    state.selectClient = props.onChange;
    return null;
  },
}));
vi.mock("@/providers/trpc-provider", () => {
  const query = (data?: unknown) => ({ useQuery: () => ({ data }) });
  return {
    trpc: {
      useUtils: () => ({
        invoices: { getUninvoicedTimeEntries: { invalidate: state.refetch } },
      }),
      clients: { list: query() },
      invoiceTemplates: { list: query() },
      onboarding: {
        getCompanyProfile: query(),
        activationStatus: query(),
      },
      invoices: {
        getNextInvoiceNumber: query(),
        getUninvoicedTimeEntries: {
          useQuery: () => ({ data: state.entries }),
        },
        create: {
          // As the real one: the error handler finishes before the call fails.
          useMutation: (opts: { onError: (error: unknown) => unknown }) => ({
            mutateAsync: async (input: unknown) => {
              try {
                return await state.create(input);
              } catch (error) {
                await opts.onError(error);
                throw error;
              }
            },
          }),
        },
      },
    },
  };
});

import NewInvoicePage from "./page";

let root: Root;
let container: HTMLDivElement;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.entries = defaultEntries();
  state.create.mockReset();
  state.refetch.mockReset();
  state.toastError.mockReset();
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  await act(async () => root.render(<NewInvoicePage />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const amount = () => container.querySelector("#amount") as HTMLInputElement;

const toggle = (index: number) =>
  act(async () =>
    container
      .querySelectorAll<HTMLInputElement>('input[type="checkbox"]')
      [index].click(),
  );

// React lytter kun på værdien, når den sættes uden om dens egen setter
const type = (value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set?.call(amount(), value);
    amount().dispatchEvent(new Event("input", { bubbles: true }));
  });

it("points out selected time without a rate, but not an agreed 0", async () => {
  state.entries = entries(["a", "1.00", "0.00"], ["b", "2.00", null]);
  await act(async () => root.render(<NewInvoicePage />));
  expect(container.textContent?.match(/missingRate\.entry/g)).toHaveLength(1);
  await toggle(0);
  expect(container.querySelector('p[role="status"]')).toBeNull();
  await toggle(1);
  expect(container.querySelector('p[role="status"]')).not.toBeNull();
  // A typed amount stands, so no time counts as 0 in it.
  await type("800");
  expect(container.querySelector('p[role="status"]')).toBeNull();
});

it("leaves the amount empty while no entries are selected", () => {
  expect(amount().value).toBe("");
});

it("calculates the amount from the selected entries only", async () => {
  await toggle(0);
  expect(amount().value).toBe("900.00");
  await toggle(1);
  expect(amount().value).toBe("1900.00");
});

it("clears an auto-filled amount when the selection is emptied", async () => {
  await toggle(0);
  await toggle(0);
  expect(amount().value).toBe("");
});

it("keeps a hand-typed amount when the selection is emptied", async () => {
  await toggle(0);
  await type("1234");
  await toggle(0);
  expect(amount().value).toBe("1234");
});

// En timer stoppet i en anden fane genhenter listen med de samme data
it("keeps a hand-typed amount when the entries are refetched", async () => {
  await toggle(0);
  await type("800");
  state.entries = defaultEntries();
  await act(async () => root.render(<NewInvoicePage />));
  expect(amount().value).toBe("800");
});

it("recalculates when a refetch changes a selected entry", async () => {
  await toggle(0);
  state.entries = entries(["a", "2.00", "600"]);
  await act(async () => root.render(<NewInvoicePage />));
  expect(amount().value).toBe("1200.00");
});

it("clears the selection when the client changes", async () => {
  await toggle(0);
  await act(async () => state.selectClient("c2"));
  await act(async () => state.selectClient("c1"));
  expect(amount().value).toBe("");
  expect(container.querySelectorAll("input:checked")).toHaveLength(0);
});

it("shows the same total in the field and in the summary", async () => {
  state.entries = entries(["a", "0.05", "650.50"]);
  await act(async () => root.render(<NewInvoicePage />));
  await toggle(0);
  const summary = container.querySelector("span.text-lg");
  // Feltet kræver punktum; opsummeringen skrives som dansk tekst.
  expect(amount().value).toBe("32.53");
  expect(summary?.textContent).toBe("new.amountKr 32,53");
});

it("submits a hand-typed amount without any entries", async () => {
  await type("5000");
  // Ikke requestSubmit: happy-dom regner forkert på step="0.01"
  await act(async () => {
    container
      .querySelector("form")
      ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  await vi.waitFor(() => expect(state.create).toHaveBeenCalled());
  expect(state.create).toHaveBeenCalledWith(
    expect.objectContaining({ amount: "5000", timeEntryIds: [] }),
  );
});

it("fetches the time again when it changed, and sends the new amount", async () => {
  const submit = () =>
    act(async () => {
      container
        .querySelector("form")
        ?.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        );
    });
  await toggle(0);
  state.create
    .mockRejectedValueOnce(new Error("The time changed"))
    .mockResolvedValueOnce({ id: "i1" });
  state.refetch.mockImplementation(async () => {
    state.entries = entries(["a", "2.00", "600"]);
  });
  await submit();
  await vi.waitFor(() => expect(state.refetch).toHaveBeenCalledTimes(1));
  expect(state.toastError).toHaveBeenCalledWith("The time changed");
  expect(state.create).toHaveBeenCalledTimes(1);
  await act(async () => root.render(<NewInvoicePage />));
  expect(amount().value).toBe("1200.00");
  await submit();
  await vi.waitFor(() => expect(state.create).toHaveBeenCalledTimes(2));
  expect(state.create).toHaveBeenLastCalledWith(
    expect.objectContaining({ amount: "1200.00", timeEntryIds: ["a"] }),
  );
});

it("saves a draft instead when the server refuses a missing price", async () => {
  state.entries = entries(["b", "2.00", null]);
  await act(async () => root.render(<NewInvoicePage />));
  await toggle(0);
  state.create
    .mockRejectedValueOnce(
      Object.assign(new Error("no price"), {
        data: { appCode: "INVOICE_PRICE_MISSING" },
      }),
    )
    .mockResolvedValueOnce({ id: "i1" });
  await act(async () => {
    container
      .querySelector("form")
      ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  await vi.waitFor(() => expect(state.create).toHaveBeenCalledTimes(2));
  expect(state.create).toHaveBeenLastCalledWith(
    expect.objectContaining({
      amount: "0.00",
      status: "draft",
      timeEntryIds: ["b"],
    }),
  );
});

it("drops an entry that has been billed elsewhere since it was selected", async () => {
  await toggle(0);
  await toggle(1);
  state.entries = entries(["b", "2.00", "500"]);
  await act(async () => root.render(<NewInvoicePage />));
  expect(amount().value).toBe("1000.00");
  await act(async () => {
    container
      .querySelector("form")
      ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  await vi.waitFor(() => expect(state.create).toHaveBeenCalled());
  expect(state.create).toHaveBeenCalledWith(
    expect.objectContaining({ amount: "1000.00", timeEntryIds: ["b"] }),
  );
});
