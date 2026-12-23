// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writeConsent } from "@/lib/consent";
import { AttributionCapture } from "./AttributionCapture";

vi.mock("next/navigation", () => ({ usePathname: () => location.pathname }));
afterEach(() => {
  vi.unstubAllGlobals();
  // biome-ignore lint/suspicious/noDocumentCookie: reset the test cookie
  document.cookie = "tt_attr=; path=/; max-age=0";
  // biome-ignore lint/suspicious/noDocumentCookie: reset the consent cookie
  document.cookie = "tt_consent=; path=/; max-age=0";
  localStorage.clear();
});
// Alt nedenfor, undtagen samtykke-testene, er en besøgende med samtykke
beforeEach(() => consent(true));

function consent(marketing: boolean) {
  writeConsent({ necessary: true, marketing, timestamp: 1 });
  window.dispatchEvent(new CustomEvent("cookie-consent-updated"));
}

function visit(path: string) {
  vi.stubGlobal("location", new URL(path, "https://timetrack.dk"));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  act(() => {
    root.render(<AttributionCapture />);
  });
  act(() => root.unmount());
  return JSON.parse(
    decodeURIComponent(
      document.cookie
        .split("; ")
        .find((c) => c.startsWith("tt_attr="))
        ?.slice(8) ?? "null",
    ),
  );
}
it("keeps a source-only UTM when the app adds an internal ref", () => {
  visit("/lp/klippekort?utm_source=newsletter");
  expect(visit("/register?ref=lp-klippekort")).toMatchObject({
    source: "newsletter",
    landingPage: "/lp/klippekort",
  });
});
it("keeps the original landing on forwarded clicks and replaces it on a new click", () => {
  const first = visit("/lp/tidsregistrering?gclid=abc&utm_campaign=timer");
  expect(visit("/pricing?gclid=abc&utm_campaign=timer")).toEqual(first);
  expect(
    visit("/register?ref=lp-tidsregistrering&gclid=abc&utm_campaign=timer"),
  ).toEqual(first);
  expect(visit("/register?gclid=def")).toMatchObject({
    gclid: "def",
    landingPage: "/register",
  });
});
it("keeps a paid touch when an internal ref link follows without click id", () => {
  visit("/lp/tidsregistrering?gclid=abc");
  expect(visit("/register?ref=lp-tidsregistrering")).toMatchObject({
    gclid: "abc",
    source: "google",
    medium: "cpc",
    landingPage: "/lp/tidsregistrering",
  });
});
it("lets the latest comparison ref win but keeps the first landing page", () => {
  expect(visit("/register?ref=clockify-alternativ")).toMatchObject({
    source: "comparison",
    campaign: "clockify-alternativ",
    landingPage: "/register",
  });
  expect(visit("/pricing?ref=toggl-alternativ")).toMatchObject({
    source: "comparison",
    campaign: "toggl-alternativ",
    landingPage: "/register",
  });
});

describe("without marketing consent", () => {
  beforeEach(() => {
    // biome-ignore lint/suspicious/noDocumentCookie: no choice made yet
    document.cookie = "tt_consent=; path=/; max-age=0";
    localStorage.clear();
  });

  /** Renders the page and keeps it open, as while the banner is shown. */
  function open(path: string) {
    vi.stubGlobal("location", new URL(path, "https://timetrack.dk"));
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const root = createRoot(document.createElement("div"));
    act(() => root.render(<AttributionCapture />));
    return () => act(() => root.unmount());
  }

  it("stores nothing before a choice or after a refusal", () => {
    const close = open("/?gclid=test");
    expect(document.cookie).not.toContain("tt_attr");
    consent(false);
    expect(document.cookie).not.toContain("tt_attr");
    close();
    expect(visit("/pricing?gclid=test")).toBeNull();
  });

  it("stores the visit's source once consent is given, and removes it on withdrawal", () => {
    const close = open("/lp/klippekort?gclid=another");
    consent(true);
    expect(document.cookie).toContain("tt_attr");
    expect(document.cookie).toContain("klippekort");
    // biome-ignore lint/suspicious/noDocumentCookie: as Google's tag sets it
    document.cookie = "_gcl_au=1; path=/";
    consent(false);
    expect(document.cookie).not.toMatch(/tt_attr|_gcl_au/);
    close();
  });

  it("removes a cookie stored earlier without consent", () => {
    // biome-ignore lint/suspicious/noDocumentCookie: from an older version
    document.cookie = "tt_attr=%7B%22source%22%3A%22google%22%7D; path=/";
    expect(visit("/")).toBeNull();
  });
});
