// @vitest-environment happy-dom
/**
 * Mobilindtastning på sagen: materialet tastes på én linje og sendes med
 * kostpris, avance og moms, og kundens underskrift bliver til stidata, som
 * serveren godtager (src/lib/jobs/signature.ts).
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signatureSchema } from "@/lib/jobs/signature";

const mocks = vi.hoisted(() => ({
  upload: vi.fn(async (_input: Record<string, unknown>) => ({
    id: "f1",
    url: "/api/project-files/f1",
  })),
  create: vi.fn(async (input: Record<string, unknown>) => ({
    id: "11111111-1111-4111-8111-111111111111",
    ...input,
  })),
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
  useLocale: () => "da",
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("../uploadProjectFile", () => ({ uploadProjectFile: mocks.upload }));
vi.mock("@/providers/trpc-provider", () => ({
  trpc: {
    useUtils: () => ({
      jobs: {
        expenses: { list: { invalidate: vi.fn() } },
        summary: { invalidate: vi.fn() },
      },
    }),
    jobs: {
      expenses: {
        list: { useQuery: () => ({ data: [] }) },
        create: {
          useMutation: () => ({ mutateAsync: mocks.create, isPending: false }),
        },
        archive: { useMutation: () => ({ mutate: vi.fn() }) },
      },
    },
  },
}));

import { JobExpensesSection } from "../JobExpensesSection";
import { SignaturePad, strokesToPath } from "../SignaturePad";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  mocks.create.mockClear();
  mocks.upload.mockClear();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

/** Sæt en værdi som brugeren (React lytter på input-eventet). */
function type(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )?.set;
  act(() => {
    setter?.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function inputByLabel(text: string): HTMLInputElement {
  const label = [...container.querySelectorAll("label")].find(
    (l) => l.textContent?.trim() === text,
  );
  const id = label?.getAttribute("for");
  const el = id
    ? container.querySelector<HTMLInputElement>(`#${CSS.escape(id)}`)
    : null;
  if (!el) throw new Error(`Intet felt med label ${text}`);
  return el;
}

describe("materiale på én linje (mobil)", () => {
  it("sender beskrivelse, antal, kostpris og avance og viser salgsprisen", async () => {
    act(() => {
      root.render(<JobExpensesSection projectId="p1" canWrite />);
    });
    type(inputByLabel("expenses.description"), "Gips 13 mm");
    type(inputByLabel("expenses.quantity"), "6");
    type(inputByLabel("expenses.unitCost"), "79,95");

    // Avance ligger under "Mere"
    const more = [...container.querySelectorAll("button")].find(
      (b) => b.textContent === "common.more",
    );
    act(() => more?.click());
    type(inputByLabel("expenses.markup"), "15");

    // 79,95 + 15 % = 91,94 pr. enhed
    expect(container.textContent).toContain(
      'expenses.salePreview {"price":"91,94"}',
    );

    const form = container.querySelector("form");
    await act(async () => {
      form?.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
    });
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.create.mock.calls[0][0]).toMatchObject({
      projectId: "p1",
      description: "Gips 13 mm",
      quantity: "6",
      unit: "stk",
      unitCost: "79,95",
      markupPercent: "15",
      costIncludesVat: false,
      billable: true,
    });
    // Formularen er klar til næste linje
    expect(inputByLabel("expenses.description").value).toBe("");
  });

  it("et tal, der ikke kan læses helt, sendes ikke", async () => {
    act(() => {
      root.render(<JobExpensesSection projectId="p1" canWrite />);
    });
    type(inputByLabel("expenses.description"), "Fliser");
    type(inputByLabel("expenses.unitCost"), "12abc");
    expect(container.textContent).toContain("expenses.invalidNumber");
    await act(async () => {
      container
        .querySelector("form")
        ?.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        );
    });
    expect(mocks.create).not.toHaveBeenCalled();

    // Dansk tusindtal er gyldigt: 1.234,56 er ikke 1,23
    type(inputByLabel("expenses.unitCost"), "1.234,56");
    expect(container.textContent).toContain(
      'expenses.salePreview {"price":"1.234,56"}',
    );
  });

  it("momsfri kvittering og fast salgspris sendes med", async () => {
    act(() => {
      root.render(<JobExpensesSection projectId="p1" canWrite />);
    });
    type(inputByLabel("expenses.description"), "Leje af stillads");
    type(inputByLabel("expenses.unitCost"), "500");
    act(() =>
      [...container.querySelectorAll("button")]
        .find((b) => b.textContent === "common.more")
        ?.click(),
    );
    const vat = inputByLabel(
      "expenses.vatRate",
    ) as unknown as HTMLSelectElement;
    act(() => {
      vat.value = "0";
      vat.dispatchEvent(new Event("change", { bubbles: true }));
    });
    type(inputByLabel("expenses.unitPrice"), "650");
    expect(container.textContent).toContain(
      'expenses.salePreview {"price":"650,00"}',
    );
    await act(async () => {
      container
        .querySelector("form")
        ?.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        );
    });
    expect(mocks.create.mock.calls[0][0]).toMatchObject({
      unitCost: "500",
      unitPrice: "650",
      vatRate: "0",
    });
  });

  it("en kvittering, der ikke blev uploadet, kan sendes igen til samme materiale", async () => {
    mocks.upload.mockRejectedValueOnce(new Error("netværk"));
    act(() => {
      root.render(<JobExpensesSection projectId="p1" canWrite />);
    });
    type(inputByLabel("expenses.description"), "Gips");
    type(inputByLabel("expenses.unitCost"), "80");
    const file = new File(["x"], "kvittering.jpg", { type: "image/jpeg" });
    const input = container.querySelector<HTMLInputElement>(
      'input[type="file"]',
    ) as HTMLInputElement;
    Object.defineProperty(input, "files", {
      value: [file],
      configurable: true,
    });
    act(() => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => {
      container
        .querySelector("form")
        ?.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        );
    });
    expect(mocks.upload).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("expenses.receiptFailedFor");

    const retry = [...container.querySelectorAll("button")].find(
      (b) => b.textContent === "expenses.retryReceipt",
    );
    await act(async () => {
      retry?.click();
    });
    expect(mocks.upload).toHaveBeenCalledTimes(2);
    expect(mocks.upload.mock.calls[1][0]).toMatchObject({
      file,
      expenseId: "11111111-1111-4111-8111-111111111111",
      kind: "receipt",
    });
    expect(container.textContent).not.toContain("expenses.receiptFailedFor");
  });

  it("uden skriveadgang vises ingen formular", () => {
    act(() => {
      root.render(<JobExpensesSection projectId="p1" canWrite={false} />);
    });
    expect(container.querySelector("form")).toBeNull();
  });
});

describe("underskrift med fingeren", () => {
  it("stregerne bliver til stidata, som serveren godtager", () => {
    const path = strokesToPath([
      [
        [10.4, 20.6],
        [30, 40],
      ],
      [[100, 120]],
    ]);
    expect(path).toBe("M 10 21 L 30 40 M 100 120");
    expect(signatureSchema.safeParse(path).success).toBe(true);
    expect(signatureSchema.safeParse('<path onload="x">').success).toBe(false);
  });

  it("melder en underskrift efter en streg og null efter Ryd eller enkelttryk", () => {
    const onChange = vi.fn();
    act(() => {
      root.render(
        <SignaturePad
          label="Skriv under"
          clearLabel="Ryd"
          onChange={onChange}
        />,
      );
    });
    const svg = container.querySelector("svg") as SVGSVGElement;
    svg.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 600, height: 200 }) as DOMRect;
    // happy-dom mangler pointer capture
    (svg as unknown as { setPointerCapture: () => void }).setPointerCapture =
      () => {};
    const fire = (type: string, x: number, y: number) =>
      act(() => {
        svg.dispatchEvent(
          new PointerEvent(type, { bubbles: true, clientX: x, clientY: y }),
        );
      });
    fire("pointerdown", 10, 10);
    fire("pointermove", 50, 60);
    fire("pointermove", 90, 80);
    fire("pointerup", 90, 80);

    const last = onChange.mock.calls.at(-1)?.[0];
    expect(last).toBe("M 10 10 L 50 60 L 90 80");

    const clear = [...container.querySelectorAll("button")].find(
      (b) => b.textContent === "Ryd",
    );
    act(() => clear?.click());
    expect(onChange.mock.calls.at(-1)?.[0]).toBeNull();

    // Tre enkelttryk uden bevægelse tegner intet og er ingen underskrift
    for (const [x, y] of [
      [10, 10],
      [200, 100],
      [400, 150],
    ]) {
      fire("pointerdown", x, y);
      fire("pointerup", x, y);
    }
    expect(onChange.mock.calls.at(-1)?.[0]).toBeNull();
  });
});
