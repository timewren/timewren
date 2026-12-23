// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadMessages } from "@/i18n/messages/load";

vi.mock("@/hooks/useProjectListSummary", () => ({
  useProjectListSummary: () => ({ data: [] }),
}));
vi.mock("@/providers/trpc-provider", () => ({
  trpc: { time: { bulkImport: { useMutation: () => ({ mutate: vi.fn() }) } } },
}));

import { CSVImportModal } from "./CSVImportModal";

/** A reader that is done when the test says so. */
class SlowReader {
  static all: SlowReader[] = [];
  onload: ((e: { target: { result: string } }) => void) | null = null;
  constructor() {
    SlowReader.all.push(this);
  }
  readAsText() {}
  async finish(text: string) {
    await act(async () => this.onload?.({ target: { result: text } }));
  }
}

let container: HTMLDivElement;
let root: Root;
let render: (isOpen: boolean) => Promise<void>;
const onClose = vi.fn();

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("FileReader", SlowReader);
  SlowReader.all = [];
  onClose.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const messages = await loadMessages("da");
  render = (isOpen) =>
    act(async () =>
      root.render(
        <NextIntlClientProvider locale="da" messages={messages}>
          <CSVImportModal
            isOpen={isOpen}
            onClose={onClose}
            onSuccess={vi.fn()}
          />
        </NextIntlClientProvider>,
      ),
    );
  await render(true);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const fileInput = () =>
  container.querySelector<HTMLInputElement>('input[type="file"]');

async function choose(name: string) {
  const input = fileInput();
  if (!input) throw new Error("no file input");
  Object.defineProperty(input, "files", {
    value: [new File([""], name)],
    configurable: true,
  });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
/** An unknown format, so the modal shows the columns of the file. */
const csv = (column: string) => `${column},x\n1,2`;

it("shows the file that was chosen last, whichever is read first", async () => {
  await choose("gammel.csv");
  await choose("ny.csv");
  const [old, latest] = SlowReader.all;
  await latest.finish(csv("Ny kolonne"));
  await old.finish(csv("Gammel kolonne"));

  expect(container.textContent).toContain("Ny kolonne");
  expect(container.textContent).not.toContain("Gammel kolonne");
});

it("starts over when it was closed while a file was read", async () => {
  await choose("gammel.csv");
  await act(async () => {
    container.querySelector<HTMLButtonElement>('[aria-label="Luk"]')?.click();
  });
  expect(onClose).toHaveBeenCalled();
  await render(false);
  await SlowReader.all[0].finish(csv("Gammel kolonne"));
  await render(true);

  expect(fileInput()).not.toBeNull();
  expect(container.textContent).not.toContain("Gammel kolonne");
});
