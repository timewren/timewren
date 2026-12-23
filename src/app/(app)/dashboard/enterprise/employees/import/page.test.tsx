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
vi.mock("@/providers/trpc-provider", () => ({
  trpc: {
    useUtils: () => ({}),
    enterprise: {
      importEmployees: { useMutation: () => ({ mutate: vi.fn() }) },
    },
  },
}));

import EmployeeImportPage from "./page";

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
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const messages = await loadMessages("da");
  await act(async () =>
    root.render(
      <NextIntlClientProvider locale="da" messages={messages}>
        <EmployeeImportPage />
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
const csv = (name: string) => `name,email\n${name},${name}@example.test`;

it("shows the file that was chosen last, whichever is read first", async () => {
  await choose("gammel.csv");
  await choose("ny.csv");
  const [old, latest] = SlowReader.all;
  await latest.finish(csv("ny"));
  await old.finish(csv("gammel"));

  expect(container.textContent).toContain("ny@example.test");
  expect(container.textContent).not.toContain("gammel@example.test");
});
