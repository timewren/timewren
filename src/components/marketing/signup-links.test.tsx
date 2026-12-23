// @vitest-environment happy-dom
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CTASection } from "./CTASection";
import { HiddenCostCalculator } from "./HiddenCostCalculator";
import { HeroCta } from "./home/HeroCta";
import { SEOPageLayout } from "./SEOPageLayout";

// Signup ligger på app-hosten. Et relativt /register-link på marketing-siden
// forudhentes og omdirigeres, og kampagneværdierne fra URL'en går tabt.

vi.mock("@/components/Navigation", () => ({ Navigation: () => null }));
vi.mock("@/components/Footer", () => ({ Footer: () => null }));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.timetrack.dk");
  vi.stubEnv("NEXT_PUBLIC_MARKETING_URL", "https://timetrack.dk");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function signupHrefs(ui: React.ReactNode, from: string) {
  vi.stubGlobal("location", new URL(from));
  const el = document.createElement("div");
  const root = createRoot(el);
  act(() => root.render(ui));
  const hrefs = [...el.querySelectorAll("a")]
    .map((a) => a.getAttribute("href") ?? "")
    .filter((h) => h.includes("/register"));
  act(() => root.unmount());
  return hrefs;
}

describe("signup-links på marketing-siderne", () => {
  it.each([
    ["CTASection", <CTASection key="1" />, ""],
    [
      "CTASection med ref",
      <CTASection key="2" primaryHref="/register?ref=x-alt" />,
      "x-alt",
    ],
    [
      "HiddenCostCalculator",
      <HiddenCostCalculator key="3" />,
      "hidden-cost-calc",
    ],
    ["HeroCta", <HeroCta key="4" />, ""],
    [
      "SEOPageLayout",
      <SEOPageLayout key="5" title="T" subtitle="S">
        {null}
      </SEOPageLayout>,
      "",
    ],
  ])("%s peger på app-hosten og beholder kampagneværdierne", (_n, ui, ref) => {
    const clean = signupHrefs(ui, "https://timetrack.dk/pricing");
    expect(clean.length).toBeGreaterThan(0);
    for (const href of clean)
      expect(href).toBe(
        `https://app.timetrack.dk/register${ref ? `?ref=${ref}` : ""}`,
      );
    for (const href of signupHrefs(
      ui,
      "https://timetrack.dk/pricing?gclid=x&utm_source=google",
    )) {
      const url = new URL(href);
      expect(url.origin).toBe("https://app.timetrack.dk");
      expect(url.searchParams.get("gclid")).toBe("x");
      expect(url.searchParams.get("utm_source")).toBe("google");
      expect(url.searchParams.get("ref") ?? "").toBe(ref);
    }
  });

  it("ingen marketing-side har et relativt signup-link eller et uden kampagneværdier", () => {
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) return files(path);
        return /\.tsx$/.test(name) && !/\.test\./.test(name) ? [path] : [];
      });
    const wrong = [
      ...files("src/app/(marketing)"),
      ...files("src/components/marketing"),
      "src/components/forms/QuickSignupForm.tsx",
      "src/components/NavigationClient.tsx",
    ].filter((path) => {
      const source = readFileSync(path, "utf8");
      return (
        /href="\/register/.test(source.replace(/primaryHref="[^"]*"/g, "")) ||
        /<(?:Link|a)\s[^>]*href=\{appLinkHref\([^)]*\/register/.test(source)
      );
    });
    expect(wrong).toEqual([]);
  });

  it("alle signup-links på marketing-siderne har en navngiven placering", () => {
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) return files(path);
        return /\.tsx$/.test(name) && !/\.test\./.test(name) ? [path] : [];
      });
    const tags = [
      ...files("src/app/(marketing)"),
      ...files("src/components/marketing"),
    ].flatMap((path) =>
      readFileSync(path, "utf8")
        .split("<CampaignLink")
        .slice(1)
        .map((rest) => ({ path, tag: rest.split("</CampaignLink>")[0] })),
    );
    const signup = tags.filter(({ tag }) => /\/register|ctaHref/.test(tag));
    expect(signup.length).toBeGreaterThan(25);
    expect(
      signup
        .filter(({ tag }) => !tag.includes("data-signup-location="))
        .map(({ path }) => path),
    ).toEqual([]);
  });
});
