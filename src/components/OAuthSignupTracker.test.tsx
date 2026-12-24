// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OAuthSignupTracker } from "./OAuthSignupTracker";

const { replace, trackSignup, conversion, url } = vi.hoisted(() => ({
  replace: vi.fn(),
  trackSignup: vi.fn(),
  conversion: vi.fn(),
  url: { signup: "oauth" },
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard",
  useRouter: () => ({ replace }),
  useSearchParams: () =>
    new URLSearchParams(
      `signup=${url.signup}&plan=team&ref=clockify-alt&statistik=1&landing=%2Fminutter-til-timer&kilde=x`,
    ),
}));
vi.mock("@/lib/umami-events", () => ({ trackSignup }));
vi.mock("@/components/GoogleAds", () => ({
  trackGoogleConversion: conversion,
}));
beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllGlobals());

// SMS er allerede talt i Umami på /register; her mangler kun Google Ads.
it.each([
  ["oauth", [["signup_completed", "oauth"]], [["signup"]]],
  ["sms", [], [["signup"]]],
])(
  "tæller %s én gang og fjerner målingens parametre, men beholder planen",
  async (method, signups, conversions) => {
    url.signup = method;
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const root = createRoot(document.createElement("div"));
    await act(async () => root.render(<OAuthSignupTracker />));
    expect(trackSignup.mock.calls).toEqual(signups);
    await vi.waitFor(() => expect(conversion.mock.calls).toEqual(conversions));
    expect(replace).toHaveBeenCalledWith("/dashboard?plan=team", {
      scroll: false,
    });
    await act(async () => root.unmount());
  },
);
