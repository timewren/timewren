// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import home from "@/i18n/messages/da/home.json";
import { loadMessages } from "@/i18n/messages/load";
import { HomeQuickStart } from "./HomeQuickStart";

const messages = await loadMessages("da");
const quickStart = vi.hoisted(() => ({ result: {} as object }));
vi.mock("@/providers/trpc-provider", () => ({
  trpc: {
    dashboard: { homeQuickStart: { useQuery: () => quickStart.result } },
    time: { getRecent: { useQuery: () => ({ data: [] }) } },
  },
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
const render = () =>
  act(async () =>
    root.render(
      <NextIntlClientProvider locale="da" messages={messages}>
        <HomeQuickStart showProjects />
      </NextIntlClientProvider>,
    ),
  );
const emptyText = home.quickStart.empty;

it("shows a failed load as an error with a retry, not as an empty account", async () => {
  const refetch = vi.fn();
  quickStart.result = {
    data: undefined,
    isLoading: false,
    error: new Error("Serveren svarede ikke"),
    refetch,
  };
  await render();
  const alert = document.querySelector('[role="alert"]');
  expect(alert?.textContent).toContain(home.quickStart.loadError);
  expect(container.textContent).not.toContain(emptyText);
  await act(async () => alert?.querySelector("button")?.click());
  expect(refetch).toHaveBeenCalledOnce();
});

it("still explains itself on an account that really is empty", async () => {
  quickStart.result = { data: [], isLoading: false, error: null };
  await render();
  expect(document.querySelector('[role="alert"]')).toBeNull();
  expect(container.textContent).toContain(emptyText);
});
