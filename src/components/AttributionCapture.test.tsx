// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { AttributionCapture } from "./AttributionCapture";

vi.mock("next/navigation", () => ({ usePathname: () => location.pathname }));
afterEach(() => {
  vi.unstubAllGlobals();
  // biome-ignore lint/suspicious/noDocumentCookie: reset the test cookie
  document.cookie = "tt_attr=; path=/; max-age=0";
});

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
