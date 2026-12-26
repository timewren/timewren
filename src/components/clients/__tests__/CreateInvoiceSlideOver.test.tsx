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
        time: { list: { invalidate: vi.fn() } },
      }),
      invoices: {
        getNextInvoiceNumber: { useQuery: () => ({ data: "1" }) },
        create: { useMutation: () => ({ mutateAsync: state.create }) },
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
  state.push.mockReset();
  state.billyDays.mockReset();
});

const slideOver = (hoursWithoutRate: number) => (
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
      totalValue={500}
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

it.each([
  [2, true],
  [0, false],
])("with %s hours without a rate: notice %s", (hoursWithoutRate, shown) => {
  const html = renderToStaticMarkup(slideOver(hoursWithoutRate));
  expect(html).toContain("Kunde A/S");
  expect(html.includes("har ingen timepris")).toBe(shown);
});
