// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadMessages } from "@/i18n/messages/load";
import { DemoDataBanner } from "./DemoDataBanner";

const clear = vi.hoisted(() => vi.fn());
vi.mock("@/components/BrandContext", () => ({
  useBrand: () => ({ name: "TimeTrack" }),
}));
vi.mock("@/providers/trpc-provider", () => ({
  trpc: {
    useUtils: () => ({ invalidate: vi.fn() }),
    onboarding: {
      demoStatus: {
        useQuery: () => ({ data: { hasDemoData: true, clientIds: ["c1"] } }),
      },
      clearDemoData: {
        useMutation: () => ({ mutate: clear, isPending: false }),
      },
    },
  },
}));

let container: HTMLElement;
let root: Root;
beforeEach(async () => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  clear.mockClear();
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  const messages = await loadMessages("da");
  act(() =>
    root.render(
      <NextIntlClientProvider locale="da" messages={messages}>
        <DemoDataBanner />
      </NextIntlClientProvider>,
    ),
  );
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
const dialogButton = (text: string) =>
  [
    ...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
  ].find((b) => b.textContent?.includes(text));

it("asks in the app's own dialog before demo data is cleared", () => {
  const native = vi.fn(() => true);
  vi.stubGlobal("confirm", native);
  act(() => container.querySelector("button")?.click());
  expect(native).not.toHaveBeenCalled();
  expect(clear).not.toHaveBeenCalled();
  act(() => dialogButton("Annuller")?.click());
  expect(clear).not.toHaveBeenCalled();
  act(() => container.querySelector("button")?.click());
  act(() => dialogButton("Ryd demo-data")?.click());
  expect(clear).toHaveBeenCalledOnce();
});
