// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import da from "@/i18n/messages/da/chrome.json";
import { readConsent } from "@/lib/consent";
import { CookieConsentClient } from "./CookieConsentClient";

const path = vi.hoisted(() => ({ value: "/selvstaendig" }));
vi.mock("next/navigation", () => ({ usePathname: () => path.value }));

const el = document.createElement("div");
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // biome-ignore lint/suspicious/noDocumentCookie: nulstil samtykket
  document.cookie = "tt_consent=; path=/; max-age=0";
  localStorage.clear();
  root = createRoot(el);
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});
function render(pathname: string) {
  path.value = pathname;
  act(() => root.render(<CookieConsentClient labels={da.cookies} />));
  const button = (text: string) =>
    [...el.querySelectorAll("button")].find((b) => b.textContent === text);
  return {
    accept: button(da.cookies.acceptAll),
    necessary: button(da.cookies.necessaryOnly),
    choose: button(da.cookies.chooseYourself),
  };
}

describe("cookie-banneret på telefonen", () => {
  // To linjer på 390 px er ca. 104 tegn. Længere tekst dækker heroens knap.
  it("den danske tekst med link kan stå på to linjer", () => {
    const { cookies } = da;
    const text = `${cookies.bannerText.replace("{brand}", "TimeTrack")} ${cookies.readMore}`;
    expect(text.length).toBeLessThanOrEqual(104);
    expect(text).toContain("Google Ads");
  });

  it("de tre valg står i samme række uden tandhjul, og de to første er lige store", () => {
    const { accept, necessary, choose } = render("/selvstaendig");
    const row = accept?.parentElement;
    expect(necessary?.parentElement).toBe(row);
    expect(choose?.parentElement).toBe(row);
    expect(choose?.querySelector("svg")?.getAttribute("class")).toContain(
      "hidden sm:block",
    );
    for (const size of ["min-h-11", "grow", "px-3", "text-sm"]) {
      expect(accept?.className).toContain(size);
      expect(necessary?.className).toContain(size);
    }
  });

  it("beholder dashboardets kort", () => {
    const { accept, choose } = render("/dashboard");
    expect(accept?.className).toContain("px-4");
    expect(accept?.className).not.toContain("grow");
    expect(choose?.querySelector("svg")?.getAttribute("class")).not.toContain(
      "hidden",
    );
  });

  it.each([
    ["accept", true],
    ["necessary", false],
  ] as const)("%s gemmer det samme valg som før", (name, marketing) => {
    const buttons = render("/selvstaendig");
    act(() => buttons[name]?.click());
    expect(readConsent()?.marketing).toBe(marketing);
    expect(el.querySelector("[data-cookie-banner]")).toBeNull();
  });
});
