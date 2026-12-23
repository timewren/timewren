// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadMessages } from "@/i18n/messages/load";

const toastError = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({ toast: { error: toastError } }));
vi.mock("@/hooks/useProjectListSummary", () => ({
  useProjectListSummary: () => ({ data: [] }),
}));
vi.mock("@/lib/auth-client", () => ({
  useActiveOrganization: () => ({ data: null }),
  useSession: () => ({ data: null }),
}));
vi.mock("@/providers/trpc-provider", () => {
  const mutation = { useMutation: () => ({ mutateAsync: vi.fn() }) };
  return {
    trpc: {
      useUtils: () => ({}),
      time: { create: mutation },
      autopilot: {
        suggestDay: { useQuery: () => ({ data: undefined }) },
        recordDecision: mutation,
        autoApply: mutation,
        restoreDismissed: mutation,
      },
    },
  };
});

import { DayReviewDrawer } from "./DayReviewDrawer";

let container: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  toastError.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const messages = await loadMessages("da");
  await act(async () =>
    root.render(
      <NextIntlClientProvider locale="da" messages={messages}>
        <DayReviewDrawer isOpen onClose={vi.fn()} />
      </NextIntlClientProvider>,
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

/** Choose a file that is read when the returned function is called. */
async function choose(name: string) {
  const { promise, resolve } = Promise.withResolvers<string>();
  const input = container.querySelector<HTMLInputElement>('input[type="file"]');
  if (!input) throw new Error("no file input");
  const file = Object.assign(new File([""], name), { text: () => promise });
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  return (text: string) => act(async () => resolve(text));
}
const visits = JSON.stringify([
  { url: "https://example.com", time: "2026-12-01T10:00:00Z" },
]);

it("keeps the browser history that was chosen last, whichever is read first", async () => {
  const finishOld = await choose("gammel.json");
  const finishLatest = await choose("ny.json");
  await finishLatest(visits);
  await finishOld(visits);

  expect(container.textContent).toContain("ny.json");
  expect(container.textContent).not.toContain("gammel.json");
});

it("shows no error for a replaced file that cannot be read", async () => {
  const finishOld = await choose("gammel.json");
  const finishLatest = await choose("ny.json");
  await finishLatest(visits);
  await finishOld("ikke json");

  expect(container.textContent).toContain("ny.json");
  expect(toastError).not.toHaveBeenCalled();
});
