// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

vi.mock("@/app/globals.css", () => ({}));
const script = vi.hoisted(() => vi.fn());
vi.mock("next/script", () => ({
  default: (props: object) => {
    script(props);
    return null;
  },
}));
vi.mock("next/font/google", () => ({
  Schibsted_Grotesk: () => ({ variable: "f1", className: "f1" }),
  Geist_Mono: () => ({ variable: "f2", className: "f2" }),
}));
vi.mock("next-intl/server", () => ({ getLocale: async () => "en" }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ host: "timewren.com" }),
}));
vi.mock("next/navigation", () => ({ usePathname: () => "/dashboard" }));
vi.mock("@/lib/demo/request-currency", () => ({
  getRequestDemoCurrency: async () => "EUR",
}));
vi.mock("@/components/CookieConsent", () => ({ CookieConsent: () => null }));
vi.mock("@/components/AttributionCapture", () => ({
  AttributionCapture: () => null,
}));
vi.mock("@/components/GoogleAds", () => ({ GoogleAds: () => null }));
vi.mock("sonner", () => ({ Toaster: () => null }));

it("keeps the tracker out of the dashboard on the primary TimeWren domain", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("location", new URL("https://timewren.com/dashboard"));
  vi.stubEnv("MULTIBRAND_ENABLED", "1");
  vi.stubEnv("NEXT_PUBLIC_UMAMI_SCRIPT_URL", "https://stats.example/script.js");
  vi.stubEnv("NEXT_PUBLIC_UMAMI_WEBSITE_ID_TIMEWREN", "tw");
  vi.stubEnv("NEXT_PUBLIC_UMAMI_WEBSITE_ID", "tt");
  const root = createRoot(document);
  try {
    const { default: AppLayout } = await import("./layout");
    const layout = await AppLayout({ children: <main>Dashboard</main> });
    expect(layout.props.brand.id).toBe("timewren");
    await act(async () => root.render(layout));
    expect(document.body.textContent).toContain("Dashboard");
    expect(
      document.querySelector(
        'script[src="https://stats.example/script.js"],[data-website-id]',
      ),
    ).toBeNull();
    expect(script).not.toHaveBeenCalledWith(
      expect.objectContaining({ src: "https://stats.example/script.js" }),
    );
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});
