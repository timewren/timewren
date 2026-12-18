// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { TeamPrisBeregner } from "./TeamPrisBeregner";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

/**
 * Beregneren står midt på /lp/medarbejdere: dens signup-CTA'er skal føre
 * klik-id og UTM'er videre til app-hosten, ellers kan en betalt signup via
 * beregneren ikke tilskrives kampagnen i Google Ads.
 */
it("forwards gclid and UTM into every signup CTA", () => {
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.timetrack.dk");
  vi.stubEnv("NEXT_PUBLIC_MARKETING_URL", "https://timetrack.dk");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "location",
    new URL(
      "https://timetrack.dk/lp/medarbejdere?gclid=abc&utm_source=google&utm_medium=cpc",
    ),
  );
  const el = document.createElement("div");
  const root = createRoot(el);
  act(() => {
    root.render(<TeamPrisBeregner signupRef="lp-medarbejdere" />);
  });

  const ctas = el.querySelectorAll<HTMLAnchorElement>("a[data-cta]");
  expect(ctas.length).toBeGreaterThan(0);
  for (const cta of ctas) {
    const url = new URL(cta.getAttribute("href") ?? "");
    expect(url.origin).toBe("https://app.timetrack.dk");
    expect(url.pathname).toBe("/register");
    expect(url.searchParams.get("gclid")).toBe("abc");
    expect(url.searchParams.get("utm_source")).toBe("google");
    expect(url.searchParams.get("utm_medium")).toBe("cpc");
    expect(url.searchParams.get("ref")).toBe("lp-medarbejdere");
  }
  act(() => root.unmount());
});
