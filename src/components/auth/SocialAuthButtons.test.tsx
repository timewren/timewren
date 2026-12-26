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
async function render(mode: "register" | "login", redirectTo?: string) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", async () =>
    Response.json({ microsoft: true, phone: true }),
  );
  await act(async () =>
    root.render(
      <SocialAuthButtons
        mode={mode}
        planTier={redirectTo ? undefined : "team"}
        redirectTo={redirectTo}
        onSuccess={redirectTo ? undefined : vi.fn()}
      />,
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
  [
    "/dashboard/klippekort/new",
    "/dashboard/klippekort/new?signup=oauth&ref=klippekort-skabelon&statistik=1&landing=%2Fblog%2Fklippekort-skabelon",
  ],
  [
    "/auth/accept-invitation?token=abc",
    "/auth/accept-invitation?token=abc&signup=oauth&ref=klippekort-skabelon&statistik=1&landing=%2Fblog%2Fklippekort-skabelon",
  ],
])(
  "sends OAuth accounts to the page they signed up for (%s)",
  async (to, url) => {
    vi.stubGlobal(
      "location",
      new URL(
        "https://app.timetrack.dk/register?ref=klippekort-skabelon&statistik=1&landing=%2Fblog%2Fklippekort-skabelon",
      ),
    );
    await render("register", to);
    await act(async () => container.querySelector("button")?.click());
    expect(social).toHaveBeenCalledWith({
      provider: "microsoft-entra-id",
      callbackURL: to,
      newUserCallbackURL: url,
    });
  },
);

it("sends SMS accounts to the page they signed up for", async () => {
  const location = { href: "https://app.timetrack.dk/register", search: "" };
  await render("register", "/dashboard/klippekort/new");
  vi.stubGlobal("location", location);
  verify.mockResolvedValue({});
  await act(async () =>
    Array.from(container.querySelectorAll("button"))
      .find((b) => b.textContent === "sms")
      ?.click(),
  );
  for (let step = 0; step < 2; step++)
    await act(async () => {
      container
        .querySelector("form")
        ?.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        );
    });
  expect(location.href).toBe("/dashboard/klippekort/new");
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

it("signs in with the instance's own OpenID Connect provider", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", async () =>
    Response.json({ oidc: true, oidcName: "Authelia" }),
  );
  const to = "/auth/oauth/login?client_id=c&sig=s";
  await act(async () =>
    root.render(<SocialAuthButtons mode="login" redirectTo={to} />),
  );
  const button = container.querySelector("button");
  social.mockResolvedValueOnce({ error: { code: "PROVIDER_NOT_FOUND" } });
  await act(async () => button?.click());
  expect(social).toHaveBeenCalledWith({
    provider: "oidc",
    callbackURL: to,
    newUserCallbackURL: to,
  });
  // The provider is down: the reason is shown and the button works again.
  expect(container.textContent).toContain("oauthFailed");
  expect(button?.disabled).toBe(false);
});
