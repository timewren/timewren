// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { loadMessages } from "@/i18n/messages/load";

const auth = vi.hoisted(() => ({
  sendVerificationEmail: vi.fn(async () => ({ error: null })),
  magicLink: vi.fn(async () => ({ error: null })),
}));
vi.mock("@/lib/auth-client", () => ({
  authClient: {
    sendVerificationEmail: auth.sendVerificationEmail,
    signIn: { magicLink: auth.magicLink },
  },
}));

// next/script indlæser ikke noget i happy-dom: meld scriptet klar med det samme
vi.mock("next/script", async () => {
  const { useEffect } = await import("react");
  return {
    default: ({ onReady }: { onReady?: () => void }) => {
      useEffect(() => onReady?.(), [onReady]);
      return null;
    },
  };
});

const { UnverifiedLoginHelp } = await import("./UnverifiedLoginHelp");
const { TurnstileSiteKey } = await import("./SignupChallenge");
const messages = await loadMessages("da");

it("sender et nyt bekræftelseslink eller et login-link til samme adresse og mål", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <NextIntlClientProvider locale="da" messages={messages}>
          <UnverifiedLoginHelp
            email="ny@example.invalid"
            callbackURL="/dashboard"
          />
        </NextIntlClientProvider>,
      ),
    );
    const button = (label: string) =>
      [...host.querySelectorAll("button")].find((b) =>
        b.textContent?.includes(label),
      );
    await act(async () => button("Send bekræftelsesmailen igen")?.click());
    expect(auth.sendVerificationEmail).toHaveBeenCalledWith({
      email: "ny@example.invalid",
      callbackURL: "/dashboard",
    });
    expect(host.textContent).toContain("Sendt. Tjek din indbakke");
    // Adgangskoden fjernes ved login-link: det skal stå, før man vælger det
    expect(host.textContent).toContain("adgangskoden");
    await act(async () => button("Send et login-link i stedet")?.click());
    expect(auth.magicLink).toHaveBeenCalledWith(
      { email: "ny@example.invalid", callbackURL: "/dashboard" },
      undefined,
    );
    expect(host.textContent).toContain("virker i 15 minutter");
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("sender Turnstile-tokenet med login-linket, når botværnet er slået til", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  auth.magicLink.mockClear();
  let solve: (token: string) => void = () => {};
  vi.stubGlobal("turnstile", {
    render(_element: HTMLElement, options: { callback(token: string): void }) {
      solve = options.callback;
      return "widget";
    },
    remove() {},
  });
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <NextIntlClientProvider locale="da" messages={messages}>
          <TurnstileSiteKey value="site-key">
            <UnverifiedLoginHelp
              email="ny@example.invalid"
              callbackURL="/dashboard"
            />
          </TurnstileSiteKey>
        </NextIntlClientProvider>,
      ),
    );
    const button = () =>
      [...host.querySelectorAll("button")].find((b) =>
        b.textContent?.includes("Send et login-link i stedet"),
      );
    // Uden løst udfordring kan linket ikke sendes (signup-guard ville afvise)
    expect(button()?.disabled).toBe(true);
    await act(async () => solve("token-123"));
    expect(button()?.disabled).toBe(false);
    await act(async () => button()?.click());
    expect(auth.magicLink).toHaveBeenCalledWith(
      { email: "ny@example.invalid", callbackURL: "/dashboard" },
      { headers: { "x-captcha-response": "token-123" } },
    );
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
