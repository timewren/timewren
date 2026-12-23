// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadMessages } from "@/i18n/messages/load";

const pass = vi.hoisted(
  () =>
    ({ children }: { children: ReactNode }) =>
      children,
);
vi.mock("@/components/ModuleGuard", () => ({ ModuleGuard: pass }));
vi.mock("@/components/RoleGuard", () => ({ RoleGuard: pass }));
vi.mock("@/components/dashboard-nav", () => ({ PageHeader: () => null }));
const calls = vi.hoisted(() => ({ import: vi.fn() }));
vi.mock("@/providers/trpc-provider", () => ({
  trpc: {
    enterprise: {
      importTimeEntries: { useMutation: () => ({ mutateAsync: calls.import }) },
    },
  },
}));

import TimelogImportPage from "./page";

/** A reader that is done when the test says so. */
class SlowReader {
  static all: SlowReader[] = [];
  result = "";
  onload: (() => void) | null = null;
  constructor() {
    SlowReader.all.push(this);
  }
  readAsText() {}
  async finish(text: string) {
    this.result = text;
    await act(async () => this.onload?.());
  }
}

let container: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("FileReader", SlowReader);
  SlowReader.all = [];
  calls.import.mockReset().mockResolvedValue({});
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const messages = await loadMessages("da");
  await act(async () =>
    root.render(
      <NextIntlClientProvider locale="da" messages={messages}>
        <TimelogImportPage />
      </NextIntlClientProvider>,
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function choose(name: string) {
  const input = container.querySelector(
    'input[type="file"]',
  ) as HTMLInputElement;
  Object.defineProperty(input, "files", {
    value: [new File([""], name)],
    configurable: true,
  });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
const csv = (client: string) =>
  `email,date,hours,client,project\na@example.test,2026-11-20,1,${client},Web`;

it("tests the file that was chosen last, whichever is read first", async () => {
  await choose("gammel.csv");
  await choose("ny.csv");
  const [old, latest] = SlowReader.all;
  await latest.finish(csv("Ny"));
  await old.finish(csv("Gammel"));

  const test = container.querySelectorAll("button")[1];
  await act(async () => test.click());
  expect(calls.import.mock.calls[0][0].rows).toEqual([
    expect.objectContaining({ clientName: "Ny" }),
  ]);
});
