// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import common from "@/i18n/messages/da/common.json";
import invoices from "@/i18n/messages/da/invoices.json";
import { BillyExportModal } from "../BillyExportModal";
import { DineroExportModal } from "../DineroExportModal";

vi.mock("@/providers/trpc-provider", () => {
  const products = {
    products: [{ id: "p", name: "Timer" }],
    defaultProductId: "p",
  };
  const accounts = [{ accountNumber: 1000, name: "Salg" }];
  const query = (data?: unknown) => ({
    useQuery: () => ({ data, isLoading: false }),
  });
  const mutation = { useMutation: () => ({ mutate: vi.fn() }) };
  return {
    trpc: {
      integrations: {
        getBillyProducts: query(products),
        getBillyLineSettings: query(),
        setBillyLineSettings: mutation,
        getDineroAccounts: query(accounts),
        getDineroLineSettings: query(),
        setDineroLineSettings: mutation,
      },
    },
  };
});
vi.mock("@/components/invoices/ExportQuestions", async (original) => ({
  ...(await original<object>()),
  useExportQuestions: () => ({
    questions: [],
    ready: true,
    answersFor: () => ({}),
  }),
}));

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

describe.each([
  ["Billy", BillyExportModal],
  ["Dinero", DineroExportModal],
])("payment days in the %s export", (_, Modal) => {
  const onExport = vi.fn();
  const render = (invoicePaymentDays?: number, isOpen = true) =>
    act(async () =>
      root.render(
        <NextIntlClientProvider locale="da" messages={{ invoices, common }}>
          <Modal
            isOpen={isOpen}
            onClose={() => {}}
            onExport={onExport}
            invoiceId="i"
            invoicePaymentDays={invoicePaymentDays}
          />
        </NextIntlClientProvider>,
      ),
    );
  const field = () => {
    const input = document.querySelector<HTMLInputElement>(
      'input[type="number"][aria-describedby]',
    );
    if (!input) throw new Error("no field for payment days");
    return input;
  };
  const type = (value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(field(), value);
      field().dispatchEvent(new Event("input", { bubbles: true }));
    });
  const submit = () =>
    act(async () => {
      field()
        .closest("form")
        ?.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        );
    });

  beforeEach(() => onExport.mockClear());

  it("shows the invoice's own days and leaves them to the server", async () => {
    await render(30);
    expect(field().value).toBe("30");
    await submit();
    expect(onExport).toHaveBeenCalledOnce();
    expect(onExport.mock.calls[0][0].paymentTermsDays).toBeUndefined();
  });

  it("sends the days the user types, also 0", async () => {
    await render(30);
    await type("8");
    await submit();
    expect(onExport.mock.calls[0][0].paymentTermsDays).toBe(8);
    await type("0");
    await submit();
    expect(onExport.mock.calls[1][0].paymentTermsDays).toBe(0);
  });

  it("accepts an invoice's own terms above 365 days", async () => {
    await render(400);
    expect(field().value).toBe("400");
    expect(field().max).toBe("400");
    await render(30);
    expect(field().max).toBe("365");
  });

  it("is empty for several invoices, so each keeps its own", async () => {
    await render(undefined);
    expect(field().value).toBe("");
    await submit();
    expect(onExport.mock.calls[0][0].paymentTermsDays).toBeUndefined();
  });

  it("forgets the typed days when it is opened again", async () => {
    await render(30);
    await type("8");
    await render(30, false);
    await render(45);
    expect(field().value).toBe("45");
  });
});
