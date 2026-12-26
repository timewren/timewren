// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import common from "@/i18n/messages/en/common.json";
import invoices from "@/i18n/messages/en/invoices.json";
import pdf from "@/i18n/messages/en/pdf.json";

const state = vi.hoisted(() => ({
  save: vi.fn(),
  preview: {} as Record<string, unknown>,
}));
vi.mock("@/providers/trpc-provider", () => ({
  trpc: {
    useUtils: () => ({}),
    invoices: {
      setMissingPrices: {
        useMutation: () => ({ mutate: state.save, isPending: false }),
      },
      sendPreview: {
        useQuery: () => ({
          data: state.preview,
          isError: false,
          isFetching: false,
        }),
      },
    },
  },
}));

import {
  isPriceMissingError,
  MissingPricePanel,
  parsePrice,
} from "../MissingPricePanel";
import { SendInvoiceDialog } from "../SendInvoiceDialog";

const line = (id: string, description: string) => ({
  lineId: id,
  timeEntryId: `entry-${id}`,
  description,
  quantity: "2.00",
});
const LINES = [line("l1", "Design"), line("l2", "Meeting")];

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.save.mockReset();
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
      <NextIntlClientProvider locale="en" messages={{ invoices, common, pdf }}>
        {node}
      </NextIntlClientProvider>,
    ),
  );
const panel = (status: string, lines = LINES) => (
  <MissingPricePanel invoiceId="i1" status={status} lines={lines} />
);
const prices = () => [
  ...document.querySelectorAll<HTMLInputElement>('input[type="text"]'),
];
const free = () => [
  ...document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
];
const button = (text: string) =>
  [...document.querySelectorAll("button")].find((b) =>
    b.textContent?.includes(text),
  ) as HTMLButtonElement;
const type = (input: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

it("shows nothing without missing prices", async () => {
  await render(panel("draft", []));
  expect(container.innerHTML).toBe("");
});

it("saves a price for one line and a confirmed 0 for another", async () => {
  await render(panel("draft"));
  expect(container.textContent).toContain("Design");
  expect(container.textContent).toContain("Meeting");
  expect(button("Save prices").disabled).toBe(true);
  await type(prices()[0], "700,50");
  await act(async () => free()[1].click());
  await act(async () => button("Save prices").click());
  expect(state.save).toHaveBeenCalledWith({
    id: "i1",
    lines: [
      { lineId: "l1", timeEntryId: "entry-l1", unitPrice: "700.50" },
      { lineId: "l2", timeEntryId: "entry-l2", confirmZero: true },
    ],
  });
});

it("does not skip a price it cannot read, and 0 is only the checkbox", async () => {
  await render(panel("draft"));
  await type(prices()[0], "700");
  await type(prices()[1], "0");
  expect(prices()[1].getAttribute("aria-invalid")).toBe("true");
  expect(button("Save prices").disabled).toBe(true);
  await act(async () => free()[1].click());
  expect(button("Save prices").disabled).toBe(false);
});

it("only lets a 0 be confirmed on an issued invoice", async () => {
  await render(panel("sent"));
  expect(prices()).toHaveLength(0);
  expect(free()).toHaveLength(2);
  expect(container.textContent).toContain("credit note");
});

it.each([
  [LINES, true],
  [[], false],
])("send dialog with missing prices %#", async (missingPriceLines, stopped) => {
  state.preview = {
    invoiceNumber: "1001",
    clientName: "Client Ltd",
    email: "client@example.test",
    total: 1250,
    currency: "DKK",
    lineCount: 3,
    status: "draft",
    uncertainProviderEmail: null,
    missingPriceLines,
  };
  await render(
    <SendInvoiceDialog invoiceId="i1" onClose={vi.fn()} onSend={vi.fn()} />,
  );
  expect(document.body.textContent?.includes("Some lines have no price")).toBe(
    stopped,
  );
  const send = button("client@example.test");
  expect(send.disabled).toBe(stopped);
});

it("reads prices with a comma or a point", () => {
  expect(
    ["700", "700,5", " 1 200.50 ", "0", "-5", "7,005", "x", ""].map(parsePrice),
  ).toEqual(["700", "700.5", "1200.50", null, null, null, null, null]);
});

it("knows the refusal, and no other error", () => {
  expect(
    isPriceMissingError({ data: { appCode: "INVOICE_PRICE_MISSING" } }),
  ).toBe(true);
  for (const other of [null, new Error("x"), { data: null }, { data: {} }]) {
    expect(isPriceMissingError(other)).toBe(false);
  }
});
