import { cloneElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ locale: "da", toastError: vi.fn() }));
// Som i browserens bundt: kun de tekster, layoutet har sendt.
vi.mock("#i18n/text-catalogs", () => import("@/i18n/text-catalogs/browser"));
vi.mock("next-intl/server", () => ({ getLocale: async () => h.locale }));
vi.mock("@/lib/auth-client", () => ({
  signOut: async () => ({ data: null, error: { status: 503 } }),
}));
vi.mock("sonner", () => ({ toast: { error: h.toastError } }));

import { signOutOrTell } from "@/lib/user-actions";
import AuthLayout from "./layout";

afterEach(() => {
  vi.unstubAllGlobals();
});

it.each([
  [
    "da",
    "Du er stadig logget ind. Log ud virkede ikke. Tjek din forbindelse, og prøv igen, før du går fra computeren.",
  ],
  [
    "en",
    "You are still signed in. Signing out did not work. Check your connection and try again before you leave the computer.",
  ],
])(
  "log ud fejlede: beskeden er teksten på sidens sprog (%s)",
  async (locale, text) => {
    h.locale = locale;
    h.toastError.mockReset();
    vi.stubGlobal("document", { documentElement: { lang: locale } });
    const layout = await AuthLayout({ children: "side" });
    // I appen får provideren selv sproget fra serveren.
    renderToStaticMarkup(cloneElement(layout, { locale }));

    expect(await signOutOrTell()).toBe(false);
    expect(h.toastError).toHaveBeenCalledWith(text);
  },
);
