// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { SocialAuthButtons } from "./SocialAuthButtons";

const { social, verify, trackSignup, conversion } = vi.hoisted(() => ({
  social: vi.fn(),
  verify: vi.fn(),
  trackSignup: vi.fn(),
  conversion: vi.fn(),
}));
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("@/components/GoogleAds", () => ({
  trackGoogleConversion: conversion,
}));
vi.mock("@/lib/umami-events", () => ({ trackSignup }));
vi.mock("@/lib/auth-client", () => ({
  authClient: {
    signIn: { social },
    phoneNumber: { sendOtp: async () => ({}), verify },
  },
}));
const container = document.createElement("div");
const root = createRoot(container);
afterEach(async () => {
  await act(async () => root.render(null));
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
async function render(mode: "register" | "login") {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", async () =>
    Response.json({ microsoft: true, phone: true }),
  );
  await act(async () =>
    root.render(
      <SocialAuthButtons mode={mode} planTier="team" onSuccess={vi.fn()} />,
    ),
  );
}
it("keeps the plan and marks only new Microsoft accounts", async () => {
  await render("register");
  await act(async () => container.querySelector("button")?.click());
  expect(social).toHaveBeenCalledWith({
    provider: "microsoft-entra-id",
    callbackURL: "/dashboard?plan=team",
    newUserCallbackURL: "/dashboard?signup=oauth&plan=team",
  });
  expect(trackSignup).toHaveBeenCalledWith("signup_started", "oauth");
});
it.each([
  ["register", true, 2],
  ["register", false, 1],
  ["login", false, 0],
] as const)(
  "counts SMS %s with new account %s",
  async (mode, created, count) => {
    await render(mode);
    verify.mockImplementation(async (_body, options) => {
      options?.onSuccess({
        response: new Response(null, {
          headers: created ? { "x-signup-created": "1" } : {},
        }),
      });
      return {};
    });
    await act(async () =>
      Array.from(container.querySelectorAll("button"))
        .find((b) => b.textContent === "sms")
        ?.click(),
    );
    const submit = () =>
      act(async () => {
        container
          .querySelector("form")
          ?.dispatchEvent(
            new Event("submit", { bubbles: true, cancelable: true }),
          );
      });
    await submit();
    expect(container.querySelector("#otp")).toBeTruthy();
    await submit();
    expect(verify).toHaveBeenCalledOnce();
    expect(conversion.mock.calls).toEqual(count === 2 ? [["signup"]] : []);
    expect(trackSignup.mock.calls).toEqual(
      [
        ["signup_started", "sms"],
        ["signup_completed", "sms"],
      ].slice(0, count),
    );
  },
);

it("passes the calculator only to the new account callback", async () => {
  vi.stubGlobal(
    "location",
    new URL(
      "https://app.timetrack.dk/register?kilde=timeloen-beregner&private=secret",
    ),
  );
  await render("register");
  await act(async () => container.querySelector("button")?.click());
  expect(social).toHaveBeenCalledWith(
    expect.objectContaining({
      callbackURL: "/dashboard?plan=team",
      newUserCallbackURL:
        "/dashboard?signup=oauth&plan=team&kilde=timeloen-beregner",
    }),
  );
});

it.each([
  ["timewren.com", "alternatives-hubstaff", "&kilde=alternatives-hubstaff"],
  ["timewren.com", "alternatives-unknown", ""],
  ["app.timetrack.dk", "alternatives-hubstaff", ""],
])(
  "filters landing sources for OAuth on %s (%s)",
  async (host, source, suffix) => {
    vi.stubGlobal(
      "location",
      new URL(`https://${host}/register?kilde=${source}&private=secret`),
    );
    await render("register");
    await act(async () => container.querySelector("button")?.click());
    expect(social).toHaveBeenCalledWith(
      expect.objectContaining({
        callbackURL: "/dashboard?plan=team",
        newUserCallbackURL: `/dashboard?signup=oauth&plan=team${suffix}`,
      }),
    );
  },
);

it.each([
  ["ref=clockify-alt&statistik=1", "&ref=clockify-alt&statistik=1"],
  ["ref=fri-tekst&statistik=ja", ""],
])(
  "carries only known statistics values through OAuth (%s)",
  async (query, suffix) => {
    vi.stubGlobal(
      "location",
      new URL(`https://app.timetrack.dk/register?${query}`),
    );
    await render("register");
    await act(async () => container.querySelector("button")?.click());
    expect(social).toHaveBeenCalledWith(
      expect.objectContaining({
        callbackURL: "/dashboard?plan=team",
        newUserCallbackURL: `/dashboard?signup=oauth&plan=team${suffix}`,
      }),
    );
  },
);
