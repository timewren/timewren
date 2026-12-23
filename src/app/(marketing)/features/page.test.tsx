import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import FeaturesPage from "./page";

vi.mock("@/components/Navigation", () => ({ Navigation: () => null }));
vi.mock("@/components/Footer", () => ({ Footer: () => null }));
vi.mock("next-intl", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next-intl")>()),
  useTranslations: () => (key: string) => key,
}));

const html = renderToStaticMarkup(<FeaturesPage />);

it("har signup i heroen med pris og igen efter klippekort og fakturering", () => {
  const hero = html.indexOf('data-signup-location="hero"');
  const middle = html.indexOf('data-signup-location="features_middle"');
  const invoicing = html.indexOf("Klippekort &amp; fakturering</h2>");
  const secondary = html.indexOf("<details");
  expect(hero).toBeGreaterThan(0);
  expect(hero).toBeLessThan(html.indexOf("<h2"));
  expect(html.slice(hero, html.indexOf("<h2"))).toMatch(/kr\.\/md\./);
  expect(middle).toBeGreaterThan(invoicing);
  expect(middle).toBeLessThan(secondary);
});

it("folder de sekundære funktioner sammen og beholder overskrifter og tekst", () => {
  for (const heading of [
    "AI &amp; automatisering",
    "Dashboard med 14 widgets",
    "Opgavestyring",
    "Kundestyring &amp; kundeportal",
    "Team &amp; enterprise",
    "Integrationer",
    "Platform &amp; udvikler",
    "Migrering fra konkurrenter",
    "Sikkerhed &amp; privatliv",
  ])
    expect(html).toMatch(
      new RegExp(`<summary[^>]*>(?:(?!</summary>).)*${heading}</h2>`),
    );
  expect(html).toContain("White-label kundeportal");
  expect(html).toContain("Todoist");
});
