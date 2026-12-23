// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadMessages } from "@/i18n/messages/load";

const calls = vi.hoisted(() => ({ preview: vi.fn(), import: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/hooks/usePlanGate", () => ({
  usePlanGate: () => ({ isLoading: false, clientLimit: 3 }),
}));
vi.mock("@/providers/trpc-provider", () => ({
  trpc: {
    onboarding: {
      updateImportInfo: { useMutation: () => ({ mutateAsync: vi.fn() }) },
    },
    integrations: {
      previewImportClients: {
        useMutation: () => ({ mutateAsync: calls.preview }),
      },
      importEffihub: { useMutation: () => ({ mutateAsync: calls.import }) },
    },
  },
}));

import ImportEffihubPage from "./page";

let container: HTMLDivElement;
let root: Root;
const submit = () =>
  container.querySelector('button[type="submit"]') as HTMLButtonElement;

async function choose(index: number, file: File) {
  const input =
    container.querySelectorAll<HTMLInputElement>('input[type="file"]')[index];
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  calls.preview.mockReset().mockResolvedValue({
    newClients: [{ key: "Birk", name: "Birk" }],
    existingClients: 0,
    capacity: { limit: 3, active: 2, remaining: 1, upgradeUrl: null },
  });
  calls.import.mockReset().mockResolvedValue({});
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const messages = await loadMessages("da");
  await act(async () =>
    root.render(
      <NextIntlClientProvider locale="da" messages={messages}>
        <ImportEffihubPage />
      </NextIntlClientProvider>,
    ),
  );
  // Every file input, so the test does not depend on their order
  const inputs = container.querySelectorAll('input[type="file"]').length;
  for (let i = 0; i < inputs; i++) await choose(i, new File(["a"], "a.csv"));
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("drops the check when a file is replaced while the files are read", async () => {
  const slow = new File(["gammel"], "gammel.csv");
  let arrive: (text: string) => void = () => {};
  const text = new Promise<string>((resolve) => {
    arrive = resolve;
  });
  Object.defineProperty(slow, "text", { value: () => text });
  await choose(0, slow);
  await act(async () => submit().click());
  expect(submit().disabled).toBe(true);

  await choose(0, new File(["ny"], "ny.csv"));
  await act(async () => arrive("gammel"));
  expect(calls.preview).not.toHaveBeenCalled();
  expect(submit().disabled).toBe(false);

  await act(async () => submit().click());
  expect(calls.preview).toHaveBeenCalledOnce();
  await act(async () => submit().click());
  expect(calls.import).toHaveBeenCalledOnce();
});
