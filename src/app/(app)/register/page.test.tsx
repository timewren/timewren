// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrandProvider } from "@/components/BrandContext";
import { brandize } from "@/i18n/brandize";
import { loadMessages } from "@/i18n/messages/load";
import { getBrand } from "@/lib/brand";
import RegisterPage from "./page";

const nav = vi.hoisted(() => ({ search: "" }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/register",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(nav.search),
}));
const signUpEmail = vi.hoisted(() =>
  vi.fn(async () => ({ data: { token: null }, error: null })),
);
const social = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock("@/lib/auth-client", async (original) => ({
  ...(await original<typeof import("@/lib/auth-client")>()),
  signUp: { email: signUpEmail },
  authClient: { signIn: { social } },
}));
vi.mock("@/content/testimonials", async () => {
  const { FIXTURE_TESTIMONIALS } = await import(
    "@/content/testimonials.fixture"
  );
  return { TESTIMONIALS: FIXTURE_TESTIMONIALS };
});

let root: ReturnType<typeof createRoot> | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubEnv("NEXT_PUBLIC_BRAND", "timetrack");
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.timetrack.dk");
  vi.stubEnv("NEXT_PUBLIC_MARKETING_URL", "https://timetrack.dk");
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function render(
  brand: "timetrack" | "timewren",
  search = "",
  providers: Record<string, boolean> = { google: true },
) {
  nav.search = search;
  vi.stubGlobal("fetch", async () => Response.json(providers));
  const locale = brand === "timetrack" ? "da" : "en";
  const messages = brandize(await loadMessages(locale), brand) as never;
  const el = document.createElement("div");
  root = createRoot(el);
  await act(async () =>
    root?.render(
      <NextIntlClientProvider locale={locale} messages={messages}>
        <BrandProvider value={getBrand(brand)}>
          <RegisterPage />
        </BrandProvider>
      </NextIntlClientProvider>,
    ),
  );
  return {
    el,
    line: el.querySelector("h1")?.nextElementSibling?.textContent ?? "",
  };
}

describe("planen på tilmeldingssiden", () => {
  it.each([
    ["plan=team", "Team"],
    ["plan=business", "Virksomhed"],
    ["plan=privat", "Privat"],
    ["ref=segment-virksomheder", "Virksomhed"],
    ["", "Selvstændig"],
    ["plan=ukendt", "Selvstændig"],
  ])("TimeTrack med %j prøver %s i 30 dage", async (search, plan) => {
    const { line } = await render("timetrack", search);
    expect(line).toBe(
      `Du prøver ${plan} gratis i 30 dage. Intet betalingskort. Bagefter fortsætter kontoen på Gratis, hvis du ikke vælger en plan.`,
    );
  });

  it("TimeWren starter på Free og siger, at prøven kræver kort", async () => {
    const { line } = await render("timewren", "plan=team");
    expect(line).toBe(
      "You start on the Free plan, with no card. Start your 14-day Team trial inside the app; you add a card then.",
    );
  });

  it("TimeWren Personal lover ingen prøve", async () => {
    const { line } = await render("timewren", "plan=privat");
    expect(line).not.toMatch(/trial|14/);
    expect(line).toContain("Personal");
  });

  it("en invitation og en selvhostet instans får ingen planlinje", async () => {
    const invited = await render(
      "timetrack",
      `plan=team&redirect=${encodeURIComponent("/auth/accept-invitation?id=1")}`,
    );
    expect(invited.line).toBe("Intet betalingskort. Klar på et minut.");
    act(() => root?.unmount());
    vi.stubEnv("NEXT_PUBLIC_BRAND", "timewren");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://tid.example.com");
    vi.stubEnv("NEXT_PUBLIC_MARKETING_URL", "");
    const selfHosted = await render("timewren", "plan=team");
    expect(selfHosted.line).toBe("No credit card. Ready in a minute.");
  });
});

describe("adressen efter en tilmelding med e-mail", () => {
  it("fjerner statistik-markøren og beholder resten", async () => {
    const { el } = await render("timetrack", "plan=team&statistik=1");
    window.history.replaceState(null, "", "/register?plan=team&statistik=1");
    const setValue = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    const fill = (id: string, value: string) => {
      const input = el.querySelector(`#${id}`) as HTMLInputElement;
      setValue?.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    await act(async () => {
      fill("name", "Test");
      fill("email", "test@example.com");
      fill("password", "langt-kodeord-1");
    });
    await act(async () => {
      el.querySelector("form")?.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
    });
    expect(signUpEmail).toHaveBeenCalledOnce();
    expect(window.location.search).toBe("?plan=team");
  });
});

describe("siden efter en tilmelding med Google", () => {
  it.each([
    ["/dashboard/klippekort/new", "/dashboard/klippekort/new"],
    // Kun interne stier må følge med.
    ["https://evil.example", "/dashboard"],
    ["//evil.example", "/dashboard"],
  ])("redirect=%s ender på %s", async (redirect, landing) => {
    social.mockClear();
    const { el } = await render(
      "timetrack",
      `redirect=${encodeURIComponent(redirect)}`,
    );
    const google = [...el.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Google"),
    );
    await act(async () => google?.click());
    expect(social).toHaveBeenCalledExactlyOnceWith({
      provider: "google",
      callbackURL: landing,
      newUserCallbackURL: `${landing}?signup=oauth`,
    });
  });
});

describe("brandet på tilmeldingssiden", () => {
  it("viser det danske citat på TimeTrack, men ikke på TimeWren", async () => {
    const tt = await render("timetrack");
    expect(tt.el.textContent).toContain("Stor anbefaling herfra!");
    act(() => root?.unmount());
    const tw = await render("timewren");
    expect(tw.el.textContent).not.toContain("Stor anbefaling");
    expect(tw.el.querySelector("figure")).toBeNull();
    // Ingen faste grønne toner i panelet ved siden af brandets egen farve.
    expect(tw.el.innerHTML).not.toMatch(/text-brand-[12]00/);
  });

  it.each(["timetrack", "timewren"] as const)(
    "%s viser kun skillelinjen, når der er en anden loginmetode",
    async (brand) => {
      const text = brand === "timetrack" ? "eller med e-mail" : "or with email";
      const withMethod = await render(brand, "", { google: true });
      expect(withMethod.el.textContent).toContain(text);
      act(() => root?.unmount());
      // Magic link og passkey virker kun ved login.
      const without = await render(brand, "", {
        magicLink: true,
        passkey: true,
      });
      expect(without.el.textContent).not.toContain(text);
      expect(without.el.querySelector("#email")).not.toBeNull();
    },
  );
});
