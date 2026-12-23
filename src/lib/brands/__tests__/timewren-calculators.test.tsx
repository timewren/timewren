import { Window } from "happy-dom";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import Page, {
  generateMetadata,
  generateStaticParams,
} from "@/app/(timewren)/timewren-site/[locale]/calculators/[[...slug]]/page";
import { calculatorSource } from "@/lib/marketing/calculator-source";
import { getBrandConfigsSafe } from "../registry";
import { routeSite } from "../timewren-site";
import { siteSitemapXml } from "../timewren-site-meta";

vi.mock(
  "@/app/(timewren)/timewren-site/[locale]/calculators/calculators.css",
  () => ({}),
);
it("publishes 7 complete pages per language with working Cloud attribution", async () => {
  const sitemap = siteSitemapXml();
  const entries = generateStaticParams();
  expect(entries).toHaveLength(21);
  const { document } = new Window();
  const urls = new Set();
  for (const entry of entries) {
    const { locale, slug } = entry;
    const props = { params: Promise.resolve(entry) };
    const path = ["", "calculators", ...slug].join("/");
    const prefix = locale === "en" ? "" : "/" + locale;
    const url = "https://timewren.com" + prefix + path;
    urls.add(url);
    expect(
      routeSite(getBrandConfigsSafe().timewren, "timewren.com", prefix + path),
    ).toMatchObject({ action: "page", locale, page: path });
    const meta = await generateMetadata(props);
    expect(meta.title).toBeTruthy();
    expect(String(meta.title).length).toBeLessThan(60);
    expect(meta.description).toBeTruthy();
    expect(meta.description?.length).toBeLessThan(155);
    expect(meta.alternates).toMatchObject({
      canonical: url,
      languages: Object.fromEntries(
        ["en", "de", "es", "x-default"].map((l) => [
          l,
          "https://timewren.com" +
            (["en", "x-default"].includes(l) ? "" : "/" + l) +
            path,
        ]),
      ),
    });
    expect(sitemap).toContain("<loc>" + url + "</loc>");
    const el = document.createElement("article");
    el.innerHTML = renderToStaticMarkup(await Page(props));
    expect(el.querySelector("h1")?.textContent).toBe(meta.title);
    const schemas = Array.from(
      el.querySelectorAll('script[type="application/ld+json"]'),
      (s) => JSON.parse(s.textContent),
    );
    const questions = schemas.find((s) => s["@type"] === "FAQPage").mainEntity;
    expect(questions.length).toBeGreaterThanOrEqual(3);
    expect(questions.length).toBeLessThanOrEqual(5);
    expect(questions.map((q: { name: string }) => q.name)).toEqual(
      Array.from(el.querySelectorAll(".faq summary"), (s) => s.textContent),
    );
    if (slug.length) {
      expect(el.querySelectorAll("main dt")).toHaveLength(
        ["work-hours", "timesheet-template"].includes(slug[0]) ? 2 : 3,
      );
      expect(schemas).toContainEqual(
        expect.objectContaining({ "@type": "WebApplication", url }),
      );
      const link = el
        .querySelector("a[data-calculator-result]")
        ?.getAttribute("href");
      expect(link).toBe("https://timewren.com/register?kilde=" + slug[0]);
      expect(calculatorSource(new URL(String(link)).search)).toBe(slug[0]);
      expect(el.querySelector('[aria-live="polite"]')).toBeTruthy();
    } else
      expect(el.querySelectorAll("main a[href*='/calculators/']")).toHaveLength(
        6,
      );
  }
  expect(urls.size).toBe(21);
});
