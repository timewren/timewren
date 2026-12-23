import { Window } from "happy-dom";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { getDocPages } from "@/lib/timewren-docs/content";
import { docsPageMetadata } from "@/lib/timewren-docs/meta";
import { DOCS_LOCALES } from "../timewren-docs";
import {
  docsArticleJsonLd,
  docsBreadcrumbJsonLd,
  organizationJsonLd,
} from "../timewren-jsonld";
import { pageLocales, SITE_LOCALES, SITE_PAGES } from "../timewren-site";
import { getSiteMessages } from "../timewren-site-copy";
import { siteMetadata } from "../timewren-site-meta";

vi.mock("@/components/marketing/PlanComparison.css", () => ({}));
vi.mock("@/app/(timewren)/timewren-site/[locale]/site.css", () => ({}));
vi.mock(
  "@/app/(timewren)/timewren-site/[locale]/[...path]/landing.css",
  () => ({}),
);
vi.mock("next/font/local", () => ({
  default: () => ({ variable: "display" }),
}));
vi.mock("next/font/google", () => ({
  Bricolage_Grotesque: () => ({ variable: "display" }),
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("notFound");
  },
  usePathname: () => "/",
}));

type Json = Record<string, unknown>;

/** Alle <script type="application/ld+json"> i en HTML-streng, parset. */
function parseJsonLd(html: string): Json[] {
  return [
    ...html.matchAll(/<script type="application\/ld\+json">([^<]*)<\/script>/g),
  ].map((m) => JSON.parse(m[1]) as Json);
}

async function renderPage(path: "" | "pricing/", locale: string) {
  const layout = await import("@/app/(timewren)/timewren-site/[locale]/layout");
  const mod =
    path === "pricing/"
      ? await import("@/app/(timewren)/timewren-site/[locale]/pricing/page")
      : await import("@/app/(timewren)/timewren-site/[locale]/page");
  const params = Promise.resolve({ locale });
  return renderToStaticMarkup(
    await layout.default({ params, children: await mod.default({ params }) }),
  );
}

describe("JSON-LD på marketingsiderne", () => {
  it.each(SITE_LOCALES)("forsiden (%s): ét fælles WebSite", async (locale) => {
    const data = parseJsonLd(await renderPage("", locale));
    const org = organizationJsonLd();
    expect(data.filter((item) => item["@type"] === "Organization")).toEqual([
      org,
    ]);
    const sites = data.filter((data) => data["@type"] === "WebSite");
    expect(sites).toMatchObject([
      {
        "@context": "https://schema.org",
        "@id": `${org.url}/#website`,
        name: "TimeWren",
        url: `${org.url}/`,
        inLanguage: ["en", "da-DK", "de-DE", "es-ES"],
        publisher: { "@id": org["@id"] },
      },
    ]);
  });

  it.each(SITE_LOCALES)("forsiden (%s): SoftwareApplication", async (l) => {
    const sw = parseJsonLd(await renderPage("", l)).find(
      (d) => d["@type"] === "SoftwareApplication",
    );
    expect(sw).toBeDefined();
    expect(sw?.applicationCategory).toBe("BusinessApplication");
    expect(sw?.operatingSystem).toContain("Web");
    expect(sw?.license).toBe("https://www.gnu.org/licenses/agpl-3.0.html");
    expect(sw?.areaServed).toMatchObject({ name: "European Union" });
    const offers = sw?.offers as Json[];
    // Gratis selvhosting er altid første tilbud.
    expect(offers[0]).toMatchObject({ price: "0", priceCurrency: "EUR" });
    expect(offers.length).toBeGreaterThan(2);
    expect(sw?.isBasedOn).toMatchObject({
      "@type": "SoftwareSourceCode",
      codeRepository: "https://github.com/timewren/timewren",
    });
  });

  it("prissiden: SoftwareApplication med priser fra timewren-pricing og FAQPage", async () => {
    const docs = parseJsonLd(await renderPage("pricing/", "en"));
    const types = docs.map((d) => d["@type"]);
    expect(types).toContain("FAQPage");
    const sw = docs.find((d) => d["@type"] === "SoftwareApplication");
    const offers = (sw?.offers ?? []) as Json[];
    const names = offers.map((o) => o.name);
    expect(names).toContain("Self-hosted (AGPL-3.0)");
    expect(names).toContain("TimeWren Cloud Solo");
    const solo = offers.find((o) => o.name === "TimeWren Cloud Solo");
    expect(solo?.price).toBe("11");
    expect(solo?.priceCurrency).toBe("EUR");
  });

  it("layoutet: Organization (Mahope, logo, GitHub, adresse-land DK, EU)", () => {
    const org = organizationJsonLd();
    expect(org["@type"]).toBe("Organization");
    expect(org.name).toBe("Mahope");
    expect(org.address).toMatchObject({ addressCountry: "DK" });
    expect(org.areaServed).toMatchObject({ name: "European Union" });
    expect(org.sameAs).toContain("https://github.com/timewren/timewren");
    expect(String(org.logo)).toMatch(
      /^https:\/\/.+\/brand\/timewren\/.+\.png$/,
    );
  });

  it("layoutet sender Organization med som parsebar JSON-LD", async () => {
    const mod = await import("@/app/(timewren)/timewren-site/[locale]/layout");
    const el = await mod.default({
      children: null,
      params: Promise.resolve({ locale: "en" }),
    });
    const html = renderToStaticMarkup(el);
    expect(parseJsonLd(html).map((d) => d["@type"])).toContain("Organization");
  });

  it("escaper `<` i JSON-LD, så en tekst aldrig lukker tagget", async () => {
    const { jsonLdString } = await import("../timewren-jsonld");
    expect(jsonLdString({ a: "</script><b>" })).not.toContain("<");
  });
});

describe("JSON-LD på docs-sider", () => {
  it("BreadcrumbList: Home > Docs > side, med absolutte adresser", () => {
    const bc = docsBreadcrumbJsonLd({
      locale: "da",
      slugs: ["install", "quick"],
      title: "Hurtig installation",
      homeLabel: "Forside",
      docsLabel: "Docs",
    }) as Json;
    const items = bc.itemListElement as Json[];
    expect(items.map((i) => i.position)).toEqual([1, 2, 3]);
    expect(items[0].item).toMatch(/^https:\/\/[^/]+\/da$/);
    expect(items[2].item).toMatch(/\/da\/docs\/install\/quick$/);
  });

  it("TechArticle: overskrift, sprog og url", () => {
    const a = docsArticleJsonLd({
      locale: "de",
      slugs: ["install", "quick"],
      title: "Schnellstart",
      description: "Beschreibung",
    }) as Json;
    expect(a["@type"]).toBe("TechArticle");
    expect(a.headline).toBe("Schnellstart");
    expect(a.inLanguage).toBe("de-DE");
    expect(String(a.url)).toMatch(/\/de\/docs\/install\/quick$/);
  });
});

describe("meta-længder (SEO-audit 18/12-2026)", () => {
  it.each(SITE_LOCALES)(
    "marketingsider (%s): title ≤60, description <155",
    (l) => {
      for (const key of Object.keys(getSiteMessages(l).meta)) {
        const m = (getSiteMessages(l).meta as Record<string, Json>)[key] as {
          title: string;
          description: string;
        };
        expect(m.title.length, `${l} ${key} title`).toBeGreaterThan(
          key === "pricing" ? 25 : 19,
        );
        expect(m.description.trim(), `${l} ${key} description`).toBeTruthy();
        expect(m.title.length, `${l} ${key} title`).toBeLessThanOrEqual(60);
        expect(m.description.length, `${l} ${key} description`).toBeLessThan(
          155,
        );
      }
    },
  );

  it.each(SITE_LOCALES)(
    "forsiden (%s): description 140-154 og nævner EU",
    (l) => {
      const d = getSiteMessages(l).meta.home.description;
      expect(d.length).toBeGreaterThanOrEqual(140);
      expect(d.length).toBeLessThan(155);
      expect(d).toMatch(/Toggl/);
      expect(d).toMatch(/Clockify/);
      expect(d).toMatch(l === "es" ? /\bUE\b/ : /\bEU\b/);
    },
  );

  it.each(DOCS_LOCALES)(
    "docs (%s): description <155 og title 20-60",
    (locale) => {
      for (const page of getDocPages(locale)) {
        const meta = docsPageMetadata(page);
        const path = `${locale}/${page.slugs.join("/")}`;
        expect(meta.description?.trim(), path).toBeTruthy();
        expect(meta.description?.length, path).toBeLessThan(155);
        expect(String(meta.title).length, path).toBeGreaterThanOrEqual(20);
        expect(String(meta.title).length, path).toBeLessThanOrEqual(60);
      }
    },
  );

  it.each([
    ["integrations/dinero", /Dinero.*fakturaer.*kontakter/i],
    ["install/docker-compose", /Docker Compose.*PostgreSQL/],
    ["configuration/environment", /miljøvariabler.*\.env/i],
  ] as const)("dansk søgetitel for %s", (slug, phrase) => {
    const meta = docsPageMetadata({
      locale: "da",
      slugs: slug.split("/"),
      title: "Test",
    });
    expect(meta.title).toMatch(phrase);
  });

  it("siteMetadata dækker alle sider og peger på egen canonical", () => {
    for (const page of SITE_PAGES) {
      for (const locale of pageLocales(page)) {
        const path =
          locale === "en" ? page : `/${locale}${page === "/" ? "" : page}`;
        expect(siteMetadata(page, locale).alternates?.canonical).toBe(
          `https://timewren.com${path}`,
        );
      }
    }
  });
});

describe("privatlivspolitikken: fejlrapportering (18/12-2026)", () => {
  it.each(SITE_LOCALES)(
    "%s: fejlrapporter går til Mahopes eget Fejlspor, ikke til Sentry Inc.",
    (l) => {
      const text = JSON.stringify(getSiteMessages(l).legal.privacy);
      expect(text).toContain("fejlspor.mahoje.dk");
      expect(text).not.toContain("Functional Software");
    },
  );
});

describe("International landing pages", () => {
  it.each(["en", "de", "es"] as const)(
    "renders each published %s page",
    async (locale) => {
      const { default: Landing, generateStaticParams } = await import(
        "@/app/(timewren)/timewren-site/[locale]/[...path]/page"
      );
      const template = new Window().document.createElement("template");
      const all = generateStaticParams();
      expect(all).toHaveLength(73);
      const entries = all.filter((entry) => entry.locale === locale);
      expect(entries).toHaveLength(locale === "es" ? 13 : 30);
      const titles = new Set();
      const descriptions = new Set();
      for (const { path } of entries) {
        const html = renderToStaticMarkup(
          await Landing({ params: Promise.resolve({ locale, path }) }),
        );
        const page = SITE_PAGES.find((p) => p === `/${path.join("/")}`);
        if (!page) throw Error(path.join("/"));
        const md = siteMetadata(page, locale);
        titles.add(md.title);
        descriptions.add(md.description);
        template.innerHTML = html;
        const actions = template.content.querySelector(
          "article header .actions",
        );
        const prefix = locale === "en" ? "" : `/${locale}`;
        const primary = actions?.querySelector(
          'a[data-signup-location="hero"]',
        );
        const signup = new URL(primary?.getAttribute("href") ?? "");
        expect(signup.origin + signup.pathname).toBe(
          "https://timewren.com/register",
        );
        expect(signup.searchParams.get("kilde")).toBe(path.join("-"));
        if (locale !== "es") {
          expect(signup.searchParams.get("plan")).toBe("solo");
          for (const link of [
            "/pricing",
            locale === "de"
              ? "/guides/stundenkontingent-verwalten"
              : "/guides/track-retainer-hours",
            "/alternatives",
            "/european-alternative",
          ]) {
            if (link !== page)
              expect(
                template.content.querySelector(
                  `article aside a[href="${prefix}${link}"]`,
                ),
              ).not.toBeNull();
          }
        }
        expect(
          actions?.querySelector(`a[href="${prefix}/self-hosting"]`),
        ).toBeTruthy();
        expect(html.match(/<h1>/g)).toHaveLength(1);
        if (path[0] === "for") {
          const body = html
            .split("<article")[1]
            .split("</article>")[0]
            .replace(/<script[^<]*<\/script>/g, "")
            .replace(/<[^>]+>/g, " ");
          expect(body.trim().split(/\s+/).length).toBeGreaterThanOrEqual(700);
          expect(html).toContain("%2Fbrand%2Ftimewren%2Fscreens%2F");
          const faq = parseJsonLd(html).find((d) => d["@type"] === "FAQPage");
          expect(faq?.mainEntity).toHaveLength(3);
        }
        if (path[0] === "features")
          expect(html).toMatch(/href="[^"]*\/docs\/[^"]+">[^<]+<\/a>/);
        if (path[0] === "alternatives" && path[1]) {
          expect(html.match(/scope="row"/g)).toHaveLength(4);
          expect(html).toContain("2026");
        }
      }
      expect(titles.size).toBe(entries.length);
      expect(descriptions.size).toBe(entries.length);
    },
  );
});
