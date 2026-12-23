// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadMessages } from "@/i18n/messages/load";
import { SettingsShell } from "./SettingsShell";

vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard/settings",
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("@/hooks/useSettingsAnchor", () => ({
  useSettingsAnchor: () => {},
  openSettingsHref: vi.fn(),
}));
vi.mock("@/hooks/useVisibleSettingsGroups", () => ({
  useVisibleSettingsGroups: () => [
    {
      label: "Konto",
      items: [{ href: "/dashboard/settings", label: "Profil" }],
    },
  ],
}));

const messages = await loadMessages("da");
let container: HTMLElement;
let root: Root;
beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  act(() =>
    root.render(
      <NextIntlClientProvider locale="da" messages={messages}>
        <SettingsShell>
          <p>Indhold</p>
        </SettingsShell>
      </NextIntlClientProvider>,
    ),
  );
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it("keeps the phone menu behind a button on the front page too", () => {
  const menuButton = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Åbn indstillingsmenuen"]',
  );
  expect(menuButton).not.toBeNull();
  // Kun desktopmenuen, der er skjult på mobil, står i siden
  expect(container.querySelectorAll("nav")).toHaveLength(1);

  menuButton?.focus();
  act(() => menuButton?.click());
  const dialog = document.querySelector('[role="dialog"]');
  expect(dialog?.querySelector('a[href="/dashboard/settings"]')).not.toBeNull();
  expect(dialog?.contains(document.activeElement)).toBe(true);
  act(() => {
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
  });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.activeElement).toBe(menuButton);
});
