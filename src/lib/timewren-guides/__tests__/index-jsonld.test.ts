import { describe, expect, it } from "vitest";
import { GUIDES_NAV_LOCALES, guidesPath } from "@/lib/brands/timewren-guides";
import { listGuides } from "../content";
import { guidesIndexJsonLd, jsonLdString } from "../seo";

const BASE = "https://timewren.com";

describe("oversigtens strukturerede data", () => {
  it.each(GUIDES_NAV_LOCALES)("%s lister hver guide én gang", (locale) => {
    const [page, crumbs] = guidesIndexJsonLd(
      locale,
      listGuides(locale),
      BASE,
    ).map((data) => JSON.parse(jsonLdString(data)));
    const url = `${BASE}${guidesPath(locale)}`;
    const expected = listGuides(locale).map(
      (g) => `${BASE}${guidesPath(locale, g.slug)}`,
    );

    expect(page["@type"]).toBe("CollectionPage");
    expect(page.url).toBe(url);
    expect(
      page.mainEntity.itemListElement.map((i: { url: string }) => i.url),
    ).toEqual(expected);
    expect(new Set(expected).size).toBe(expected.length);
    expect(crumbs["@type"]).toBe("BreadcrumbList");
    expect(crumbs.itemListElement.at(-1).item).toBe(url);
  });
});
