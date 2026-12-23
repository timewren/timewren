// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GoogleAds } from "./GoogleAds";

vi.mock("@/lib/google-ads", () => ({ getGoogleAdsId: () => "AW-123456789" }));
const consent = vi.hoisted(() => vi.fn());
vi.mock("@/lib/consent", () => ({ readConsent: consent }));
vi.mock("next/script", () => ({
  default: (props: { id?: string; children?: string }) => (
    <script data-id={props.id}>{props.children}</script>
  ),
}));

const host = document.createElement("div");
const root = createRoot(host);
const gtag = vi.fn();

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("gtag", gtag);
});
afterEach(async () => {
  await act(async () => root.render(null));
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const granted = () =>
  gtag.mock.calls.filter(
    ([command, type]) => command === "consent" && type === "update",
  );

it.each([
  ["no choice yet", null],
  ["only necessary cookies", { analytics: false, marketing: false }],
  ["a legacy statistics-only choice", { analytics: true, marketing: false }],
])("grants no ad storage with %s", async (_name, choice) => {
  consent.mockReturnValue(choice);
  await act(async () => root.render(<GoogleAds />));
  expect(granted()).toEqual([]);
});

it("defaults every Google consent signal to denied before any choice", async () => {
  consent.mockReturnValue(null);
  await act(async () => root.render(<GoogleAds />));
  const script = host.querySelector('[data-id="google-consent-mode"]');
  expect(script).not.toBeNull();
  expect(script?.textContent).toContain("gtag('consent', 'default'");
  for (const k of [
    "ad_storage",
    "ad_user_data",
    "ad_personalization",
    "analytics_storage",
  ]) {
    expect(script?.textContent).toContain(`'${k}': 'denied'`);
  }
});

it("loads no scripts when self-hosted without an account", async () => {
  vi.resetModules();
  vi.doMock("@/lib/google-ads", () => ({ getGoogleAdsId: () => undefined }));
  try {
    const { GoogleAds: SelfHostedAds } = await import("./GoogleAds");
    consent.mockReturnValue(null);
    await act(async () => root.render(<SelfHostedAds />));
    expect(host.querySelector("script")).toBeNull();
    expect(gtag).not.toHaveBeenCalled();
  } finally {
    vi.doUnmock("@/lib/google-ads");
  }
});

it("grants ad storage only after marketing consent", async () => {
  consent.mockReturnValue({ analytics: false, marketing: true });
  await act(async () => root.render(<GoogleAds />));
  expect(granted()).toEqual([
    [
      "consent",
      "update",
      {
        ad_storage: "granted",
        ad_user_data: "granted",
        ad_personalization: "granted",
      },
    ],
  ]);
});
