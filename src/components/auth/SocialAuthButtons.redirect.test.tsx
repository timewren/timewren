// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import LoginPage from "@/app/(app)/login/page";
import RegisterPage from "@/app/(app)/register/page";

// Desktop-appen åbner /login?redirect=/auth/device?… i sit login-vindue.
// Testes gennem siderne, så valideringen af ?redirect= er med.

const { social, magicLink, passkey, verify, conversion } = vi.hoisted(() => ({
  social: vi.fn(),
  magicLink: vi.fn(async () => ({})),
  passkey: vi.fn(async () => ({})),
  verify: vi.fn(async (_body?: unknown, _options?: unknown) => ({})),
  conversion: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/",
}));
vi.mock("next-intl", () => ({
  useLocale: () => "da",
  useTranslations: () =>
    Object.assign((key: string) => key, { rich: (key: string) => key }),
}));
vi.mock("@/components/auth/DashboardBackdrop", () => ({
  DashboardBackdrop: () => null,
}));
vi.mock("@/components/auth/LocaleSwitcher", () => ({
  LocaleSwitcher: () => null,
}));
vi.mock("@/components/GoogleAds", () => ({
  trackGoogleConversion: conversion,
}));
vi.mock("@/lib/umami-events", () => ({ trackSignup: vi.fn() }));
vi.mock("@/lib/auth-client", () => ({
  signIn: {},
  signUp: {},
  authClient: {
    signIn: { social, magicLink, passkey },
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

const device =
  "/auth/device?state=abc&challenge=def&device_id=ghi&redirect_uri=timewren%3A%2F%2Fauth";
const visits = [
  ["login", device, device],
  ["register", device, device],
  ["login", "", null],
  ["register", "", null],
  ["login", "https://evil.example", null],
  ["register", "https://evil.example", null],
  ["login", "//evil.example", null],
  ["register", "//evil.example", null],
  ["login", "javascript:alert(1)", null],
  ["register", "javascript:alert(1)", null],
] as const;

async function visit(mode: "register" | "login", redirect: string) {
  const url = new URL(`https://app.timetrack.dk/${mode}`);
  if (redirect) url.searchParams.set("redirect", redirect);
  else if (mode === "register") url.searchParams.set("plan", "team");
  const location = {
    href: url.href,
    host: url.host,
    hostname: url.hostname,
    pathname: url.pathname,
    search: url.search,
  };
  await act(async () => root.render(null));
  vi.stubGlobal("location", location);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", async () =>
    Response.json({
      google: true,
      microsoft: true,
      github: true,
      discord: true,
      magicLink: true,
      phone: true,
      passkey: true,
    }),
  );
  await act(async () =>
    root.render(mode === "login" ? <LoginPage /> : <RegisterPage />),
  );
  return location;
}

const buttons = (label: string) =>
  Array.from(container.querySelectorAll("button")).filter(
    (b) => (b.getAttribute("aria-label") ?? b.textContent) === label,
  );
const click = (label: string) => act(async () => buttons(label)[0].click());
const submit = () =>
  act(async () => {
    container
      .querySelector("#phone, #otp, #magic-email")
      ?.closest("form")
      ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
// Uden redirect gælder ?plan=; et afvist redirect på /register har ingen plan.
const plan = (mode: string, redirect: string) =>
  mode === "register" && !redirect ? "plan=team" : "";
const dashboard = (mode: string, redirect: string) =>
  mode === "login"
    ? "/dashboard/start"
    : ["/dashboard", plan(mode, redirect)].filter(Boolean).join("?");

it.each(visits)(
  "sends every OAuth provider on %s with redirect '%s' to the right place",
  async (mode, redirect, target) => {
    for (let i = 0; i < 4; i++) {
      await visit(mode, redirect);
      social.mockClear();
      await act(async () => buttons("continueWith")[i].click());
      expect(social).toHaveBeenCalledWith(
        expect.objectContaining({
          callbackURL: target ?? dashboard(mode, redirect),
          // Signup-markøren følger med, så nye konti stadig tælles.
          newUserCallbackURL:
            (target && `${target}&signup=oauth`) ??
            ["/dashboard?signup=oauth", plan(mode, redirect)]
              .filter(Boolean)
              .join("&"),
        }),
      );
    }
  },
);

it.each([
  ["/auth/accept-invitation?token=abc", "&"],
  ["/dashboard/projects", "?"],
])(
  "marks a new OAuth account and keeps its source on the way to %s",
  async (target, separator) => {
    const location = await visit("register", target);
    location.search += "&kilde=timeloen-beregner";
    await act(async () => buttons("continueWith")[0].click());
    expect(social).toHaveBeenCalledWith(
      expect.objectContaining({
        callbackURL: target,
        newUserCallbackURL: `${target}${separator}signup=oauth&kilde=timeloen-beregner`,
      }),
    );
  },
);

// Signaturen dækker hele forespørgslen (verifyOAuthQueryParams), så et ekstra
// parameter ville få AI-appens login og samtykke til at melde "udløbet".
it.each(
  (["login", "register"] as const).flatMap((mode) =>
    [
      "/auth/oauth/login?client_id=app&scope=time%3Aread&exp=1&sig=a%2Bb%3D",
      "/auth/oauth/consent?client_id=app&scope=time%3Aread&exp=1&sig=a%2Bb%3D",
      "/api/integrations/economic/start",
    ].map((target) => [mode, target] as const),
  ),
)(
  "leaves the target unchanged for new accounts on %s to %s",
  async (mode, target) => {
    const location = await visit(mode, target);
    location.search += "&kilde=timeloen-beregner&ref=clockify-alt&statistik=1";
    await act(async () => buttons("continueWith")[0].click());
    expect(social).toHaveBeenCalledWith(
      expect.objectContaining({
        callbackURL: target,
        newUserCallbackURL: target,
      }),
    );
  },
);

it.each(visits)(
  "continues SMS on %s with redirect '%s' to the right place",
  async (mode, redirect, target) => {
    const location = await visit(mode, redirect);
    await click("sms");
    await submit();
    await submit();
    expect(location.href).toBe(target ?? dashboard(mode, redirect));
  },
);

// Siden forlades med det samme, så Google Ads-konverteringen fyres på den
// næste side (OAuthSignupTracker). Et signeret mål beholder sin adresse uændret.
it.each([
  ["", "/dashboard?signup=sms&plan=team", 0],
  [
    "/auth/accept-invitation?token=abc",
    "/auth/accept-invitation?token=abc&signup=sms",
    0,
  ],
  [
    "/auth/oauth/consent?client_id=app&exp=1&sig=a",
    "/auth/oauth/consent?client_id=app&exp=1&sig=a",
    1,
  ],
])(
  "hands the conversion for a new SMS account on to '%s'",
  async (redirect, target, conversions) => {
    verify.mockImplementationOnce(async (_body, options) => {
      (options as { onSuccess(context: object): void }).onSuccess({
        response: new Response(null, { headers: { "x-signup-created": "1" } }),
      });
      return {};
    });
    const location = await visit("register", redirect);
    await click("sms");
    await submit();
    await submit();
    expect(location.href).toBe(target);
    expect(conversion).toHaveBeenCalledTimes(conversions);
  },
);

// Magic link og passkey findes kun på login.
it.each(visits.filter(([mode]) => mode === "login"))(
  "continues magic link and passkey on %s with redirect '%s' to the right place",
  async (mode, redirect, target) => {
    const location = await visit(mode, redirect);
    await click("Passkey");
    expect(location.href).toBe(target ?? dashboard(mode, redirect));
    await visit(mode, redirect);
    await click("emailLink");
    await submit();
    expect(magicLink).toHaveBeenCalledWith(
      expect.objectContaining({
        callbackURL: target ?? dashboard(mode, redirect),
      }),
      undefined,
    );
  },
);
