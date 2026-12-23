import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HelligdageTable } from "@/components/marketing/HelligdageTable";
import { yearPath } from "@/lib/marketing/arbejdsdage-seo";
import { officialHolidays } from "@/lib/marketing/workdays";
import { metadata as h2027 } from "./(marketing)/helligdage-2027/page";
import { metadata as h2028 } from "./(marketing)/helligdage-2028/page";
import sitemap from "./sitemap";

const pages = [
  [2027, h2027],
  [2028, h2028],
] as const;

describe("helligdagssiderne", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.timetrack.dk");
    vi.stubEnv("NEXT_PUBLIC_MARKETING_URL", "https://timetrack.dk");
  });
  afterEach(() => vi.unstubAllEnvs());

  it.each(pages)(
    "tabellen for %i viser præcis de officielle datoer",
    (year) => {
      const html = renderToStaticMarkup(
        createElement(HelligdageTable, { year }),
      );
      const dates = [...html.matchAll(/dateTime="([\d-]+)"/gi)].map(
        (m) => m[1],
      );
      expect(dates).toEqual(officialHolidays(year).map((h) => h.date));
    },
  );

  it.each(pages)(
    "%i har kort titel, canonical og delingsbillede",
    (year, m) => {
      const title = (m.title as { absolute: string }).absolute;
      expect(title).toContain(`Helligdage ${year}`);
      expect(title.length).toBeLessThanOrEqual(60);
      expect(m.description?.length).toBeLessThanOrEqual(155);
      expect(m.alternates?.canonical).toBe(`/helligdage-${year}`);
      expect(m.openGraph?.images).toEqual(["/opengraph-image"]);
    },
  );

  it("har unikke titler og beskrivelser og står i sitemappet", () => {
    expect(
      new Set(pages.map(([, m]) => (m.title as { absolute: string }).absolute))
        .size,
    ).toBe(2);
    expect(new Set(pages.map(([, m]) => m.description)).size).toBe(2);
    const urls = sitemap().map((e) => e.url);
    for (const [year] of pages) {
      expect(urls).toContain(`https://timetrack.dk/helligdage-${year}`);
      expect(urls).toContain(`https://timetrack.dk${yearPath(year)}`);
    }
  });
});
