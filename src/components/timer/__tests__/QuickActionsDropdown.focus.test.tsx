// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import timer from "@/i18n/messages/da/timer.json";
import { QuickActionsDropdown } from "../QuickActionsDropdown";

vi.mock("@/providers/trpc-provider", () => {
  const list = { useQuery: () => ({ data: [] }) };
  return {
    trpc: {
      time: { getRecent: list },
      timerTemplates: {
        list,
        recordUsage: { useMutation: () => ({ mutate: vi.fn() }) },
      },
    },
  };
});

function Page() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" id="opener" onClick={() => setOpen(true)}>
        Hurtig start
      </button>
      <QuickActionsDropdown
        isOpen={open}
        onClose={() => setOpen(false)}
        onStartTimer={() => {}}
        onCreateTemplate={() => {}}
      />
    </>
  );
}

it("returns focus to the button that opened it", async () => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <NextIntlClientProvider locale="da" messages={{ timer }}>
        <Page />
      </NextIntlClientProvider>,
    ),
  );
  const opener = document.getElementById("opener") as HTMLElement;
  opener.focus();
  await act(async () => opener.click());
  expect(
    document.querySelector('[role="dialog"]')?.contains(document.activeElement),
  ).toBe(true);
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.activeElement).toBe(opener);
  act(() => root.unmount());
  container.remove();
});
