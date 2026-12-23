// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { NavigationClient } from "./NavigationClient";

vi.mock("next/navigation", () => ({ usePathname: () => "/" }));

const labels = {
  mainMenu: "Hovedmenu",
  homeLabel: "Forside",
  login: "Log ind",
  tryFree: "Prøv gratis",
  openMenu: "Åbn menu",
  closeMenu: "Luk menu",
  primary: {},
  secondary: {},
};

afterEach(() => vi.unstubAllGlobals());

it("viser signup ved siden af menuknappen på telefonen og beholder den i menuen", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const el = document.createElement("div");
  const root = createRoot(el);
  act(() => root.render(<NavigationClient labels={labels} />));
  const top = el.querySelector('[data-signup-location="nav_mobile_top"]');
  const menu = el.querySelector<HTMLElement>("[aria-controls=nav-mobile]");
  expect(top?.textContent).toBe("Prøv gratis");
  expect(top?.getAttribute("href")).toMatch(/\/register$/);
  // Samme række som menuknappen, kun under lg og med fuld trykflade.
  expect(top?.parentElement).toBe(menu?.parentElement);
  expect(top?.parentElement?.className).toContain("lg:hidden");
  expect(top?.className).toContain("min-h-11");
  act(() => menu?.click());
  expect(
    el.querySelector('#nav-mobile [data-signup-location="nav_mobile"]'),
  ).not.toBeNull();
  act(() => root.unmount());
});
