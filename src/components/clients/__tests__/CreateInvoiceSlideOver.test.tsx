// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import clients from "@/i18n/messages/da/clients.json";
import common from "@/i18n/messages/da/common.json";
import invoices from "@/i18n/messages/da/invoices.json";

const state = vi.hoisted(() => ({
  create: vi.fn(),
  refetch: vi.fn(),
  push: vi.fn(),
  billyDays: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: state.push }),
}));
vi.mock("@/components/invoices/BillyExportModal", () => ({
  BillyExportModal: (props: { invoicePaymentDays?: number }) => {
    state.billyDays(props.invoicePaymentDays);
    return null;
  },
}));
vi.mock("@/components/invoices/DineroExportModal", () => ({
  DineroExportModal: () => null,
}));
vi.mock("@/components/invoices/SendInvoiceDialog", () => ({
  SendInvoiceDialog: () => null,
}));
vi.mock("@/providers/trpc-provider", () => {
  const mutation = { useMutation: () => ({ isPending: false }) };
  return {
    trpc: {
      useUtils: () => ({
        invoices: { list: { invalidate: vi.fn() } },
        time: { list: { invalidate: state.refetch } },
      }),
      invoices: {
        getNextInvoiceNumber: { useQuery: () => ({ data: "1" }) },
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
        sendEmail: mutation,
      },
      integrations: {
        exportInvoiceToBilly: mutation,
        exportInvoiceToDinero: mutation,
      },
    },
  };
});

import { CreateInvoiceSlideOver } from "../CreateInvoiceSlideOver";

beforeEach(() => {
  state.create.mockReset().mockResolvedValue({
    id: "i1",
    issueDate: new Date("2026-12-01T00:00:00Z"),
    dueDate: new Date("2026-12-31T00:00:00Z"),
  });
  state.refetch.mockReset();
  state.push.mockReset();
  state.billyDays.mockReset();
});

const slideOver = (hoursWithoutRate: number, totalValue = 500) => (
  <NextIntlClientProvider
    locale="da"
    messages={{ clients, common, invoices }}
    onError={() => {}}
  >
    <CreateInvoiceSlideOver
      isOpen
      onClose={vi.fn()}
      clientId="c1"
      clientName="Kunde A/S"
      selectedEntryIds={["e1", "e2"]}
      totalHours={3}
      totalValue={totalValue}
      hoursWithoutRate={hoursWithoutRate}
      onSuccess={vi.fn()}
    />
  </NextIntlClientProvider>
);

it.each([
  [2, "draft"],
  [0, "sent"],
])(
  "an export with %s hours without a rate is saved as %s",
  async (hoursWithoutRate, status) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    await act(async () => root.render(slideOver(hoursWithoutRate)));
    const click = (text: string) =>
      act(async () => {
        const found = [
          ...document.querySelectorAll<HTMLElement>("button"),
        ].filter((el) => el.textContent?.includes(text));
        found.at(-1)?.click();
      });
    await click("Billy");
    await click(clients.createInvoice.title);
    expect(state.create).toHaveBeenCalledWith(
      expect.objectContaining({ status, timeEntryIds: ["e1", "e2"] }),
    );
    // The user chose no date, so the server uses the client's terms, and the
    // export starts with the days on the invoice it made.
    expect(state.create.mock.calls[0]?.[0].dueDate).toBeUndefined();
    if (status === "sent") expect(state.billyDays).toHaveBeenLastCalledWith(30);
    // A draft that lacks a price opens where the price is set.
    expect(state.push.mock.calls).toEqual(
      status === "draft" ? [["/dashboard/invoices/i1#missing-prices"]] : [],
    );
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  },
);

it("fetches the time again when it changed, and sends the new amount", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  await act(async () => root.render(slideOver(0)));
  const button = () => {
    const found = [...document.querySelectorAll("button")].at(-1);
    if (!found) throw new Error("The dialog has no button");
    return found;
  };
  let fetched = () => {};
  state.refetch.mockReturnValue(
    new Promise<void>((resolve) => {
      fetched = resolve;
    }),
  );
  state.create.mockRejectedValueOnce(new Error("The time changed"));
  await act(async () => button().click());
  expect(state.refetch).toHaveBeenCalledTimes(1);
  // The old amount cannot be sent again while the time is being fetched.
  expect(button().disabled).toBe(true);
  await act(async () => {
    root.render(slideOver(0, 750));
    fetched();
  });
  expect(document.body.textContent).toContain("750");
  await act(async () => button().click());
  expect(state.create).toHaveBeenCalledTimes(2);
  expect(state.create.mock.calls[1]?.[0].amount).toBe("750.00");
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it.each<[string, string[], string | undefined]>([
  ["no date", [], undefined],
  ["a date", ["2027-01-15"], "2027-01-15"],
  ["a date and clears it", ["2027-01-15", ""], undefined],
])("sends the due date when the user picks %s", async (_, picks, dueDate) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  await act(async () => root.render(slideOver(0)));
  const input = document.querySelector<HTMLInputElement>("input[type=date]");
  if (!input) throw new Error("The form has no due date field");
  // The field is empty, and the hint says where the date comes from.
  expect(input.value).toBe("");
  const hint = input.getAttribute("aria-describedby") ?? "";
  expect(document.getElementById(hint)?.textContent).toBe(
    invoices.new.dueDateHint,
  );
  const setValue = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )?.set;
  for (const value of picks) {
    await act(async () => {
      setValue?.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  const submit = [...document.querySelectorAll("button")].findLast((el) =>
    el.textContent?.includes(clients.createInvoice.title),
  );
  await act(async () => submit?.click());
  expect(state.create).toHaveBeenCalledTimes(1);
  expect(state.create.mock.calls[0]?.[0].dueDate).toBe(dueDate);
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it.each([
  [2, true],
  [0, false],
])("with %s hours without a rate: notice %s", (hoursWithoutRate, shown) => {
  const html = renderToStaticMarkup(slideOver(hoursWithoutRate));
  expect(html).toContain("Kunde A/S");
  expect(html.includes("har ingen timepris")).toBe(shown);
});
