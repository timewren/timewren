import { existsSync } from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  GUIDES_NAV_LOCALES,
  guidesFeedPath,
  guidesNavLocale,
  guidesPath,
  isGuidesFilePath,
  routeGuides,
} from "@/lib/brands/timewren-guides";
import { pageLocales, SITE_PAGES, sitePath } from "@/lib/brands/timewren-site";
import { siteSitemapXml } from "@/lib/brands/timewren-site-meta";
import { middleware } from "@/middleware";
import {
  extractFaq,
  GUIDES_CONTENT_DIR,
  getGuide,
  guideLocales,
  guidesSitemapEntries,
  guideTranslations,
  listGuides,
  plainText,
  relatedGuides,
  wordCount,
} from "../content";
import {
  articleJsonLd,
  breadcrumbJsonLd,
  faqJsonLd,
  guideMetadata,
  guideSitemapUrls,
  guidesFeedXml,
  guidesIndexMetadata,
  jsonLdString,
} from "../seo";

const BASE = "https://timewren.com";

function req(url: string, headers: Record<string, string> = {}) {
  return new NextRequest(url, {
    headers: { host: new URL(url).host, ...headers },
  });
}

beforeEach(() => {
  vi.stubEnv("MULTIBRAND_ENABLED", "1");
  vi.stubEnv("NEXT_PUBLIC_BRAND", "timetrack");
  vi.stubEnv("BRANDS_CONFIG", "");
  vi.stubEnv("TIMEWREN_APP_ENABLED", "1");
});
afterEach(() => vi.unstubAllEnvs());

describe("routeGuides", () => {
  it.each([
    ["/guides", "guides", "/timewren-site/guides/en"],
    ["/de/guides", "guides", "/timewren-site/guides/de"],
    [
      "/guides/track-retainer-hours",
      "guide",
      "/timewren-site/guides/en/track-retainer-hours",
    ],
    [
      "/de/guides/stundenkontingent-verwalten",
      "guide",
      "/timewren-site/guides/de/stundenkontingent-verwalten",
    ],
    ["/guides/feed.xml", "guides-feed", "/timewren-site/guides-feed/en"],
    ["/de/guides/feed.xml", "guides-feed", "/timewren-site/guides-feed/de"],
  ])("%s", (pathname, action, to) => {
    expect(routeGuides(pathname)).toMatchObject({ action, to });
  });

  it.each([
    ["/en/guides", "/guides"],
    ["/guides/", "/guides"],
    ["/en/guides/x", "/guides/x"],
    ["/de/guides/", "/de/guides"],
    ["/guides/feed.xml/", "/guides/feed.xml"],
  ])("%s omdirigeres til %s", (pathname, to) => {
    expect(routeGuides(pathname)).toEqual({ action: "redirect", to });
  });

  it.each([
    "/guidesx",
    "/xx/guides",
    "/guides/a/b",
    "/guides/Upper",
    "/pricing",
    "/docs/guides",
  ])("%s er ikke en guides-sti", (pathname) => {
    expect(routeGuides(pathname)).toBeNull();
  });

  it("bygger stier og genkender feed-stien", () => {
    expect(guidesPath("en")).toBe("/guides");
    expect(guidesPath("de", "a")).toBe("/de/guides/a");
    expect(guidesFeedPath("en")).toBe("/guides/feed.xml");
    expect(isGuidesFilePath("/de/guides/feed.xml")).toBe(true);
    expect(isGuidesFilePath("/guides")).toBe(false);
  });

  it("navigationen peger på engelsk for sprog uden artikler", () => {
    expect(guidesNavLocale("de")).toBe("de");
    expect(guidesNavLocale("da")).toBe("en");
  });
});

describe("middleware på timewren.com", () => {
  const snap = (r: Response) => ({
    status: r.status,
    location: r.headers.get("location"),
    robots: r.headers.get("x-robots-tag"),
    rewrite: r.headers.get("x-middleware-rewrite"),
    locale: r.headers.get("x-middleware-request-x-brand-locale"),
  });

  it("omskriver oversigt og artikel og lader dem indeksere", () => {
    const a = snap(middleware(req("https://timewren.com/guides")));
    expect(a.rewrite).toBe("https://timewren.com/timewren-site/guides/en");
    expect(a.robots).toBeNull();
    const b = snap(middleware(req("https://timewren.com/de/guides/x")));
    expect(b.rewrite).toBe("https://timewren.com/timewren-site/guides/de/x");
    expect(b.locale).toBe("de");
    expect(b.robots).toBeNull();
  });

  it("omskriver feedet og holder det ude af indekset", () => {
    const r = snap(middleware(req("https://timewren.com/guides/feed.xml")));
    expect(r.rewrite).toBe("https://timewren.com/timewren-site/guides-feed/en");
    expect(r.robots).toBe("noindex, nofollow");
  });

  it("omdirigerer til den kanoniske form", () => {
    const r = snap(middleware(req("https://timewren.com/en/guides")));
    expect(r.status).toBe(308);
    expect(r.location).toBe("https://timewren.com/guides");
  });

  it("rører ikke app.-hosten", () => {
    const r = snap(middleware(req("https://app.timewren.com/guides")));
    expect(r.rewrite ?? "").not.toContain("/timewren-site/guides");
  });

  it("rører ikke andre brands' /guides/feed.xml", () => {
    const r = snap(middleware(req("https://app.timetrack.dk/guides/feed.xml")));
    expect(r.rewrite ?? "").not.toContain("/timewren-site/guides-feed");
  });
});

describe("indholdet", () => {
  const all = guideLocales().flatMap((l) => listGuides(l));

  it("navigationens sprog svarer til mapperne", () => {
    expect([...guideLocales()].sort()).toEqual([...GUIDES_NAV_LOCALES].sort());
  });

  it("har de aftalte engelske og tyske artikler", () => {
    expect(
      listGuides("en")
        .map((g) => g.slug)
        .sort(),
    ).toEqual([
      "billable-hours-tracker",
      "gdpr-time-tracking",
      "how-to-invoice-as-a-freelancer",
      "how-to-track-billable-hours",
      "migrate-toggl-clockify-harvest",
      "prepaid-hours-vs-monthly-retainer",
      "retainer-agreement-for-freelancers",
      "self-hosted-time-tracking",
      "self-hosted-vs-cloud-time-tracking",
      "selling-prepaid-hours",
      "time-tracking-for-law-firms",
      "track-retainer-hours",
      "track-time-with-ai-agents",
    ]);
    expect(
      listGuides("de")
        .map((g) => g.slug)
        .sort(),
    ).toEqual([
      "rechnung-schreiben-freelancer",
      "stundenkontingent-anbieten",
      "stundenkontingent-verwalten",
      "zeiterfassung-dsgvo",
      "zeiterfassung-open-source",
    ]);
  });

  const sitemap = guideSitemapUrls(BASE, guidesSitemapEntries());
  describe.each(all.map((g) => [`${g.locale}/${g.slug}`, g] as const))(
    "%s",
    (_name, g) => {
      it("titel under 60 tegn og beskrivelse på 120-154", () => {
        expect(g.title.length).toBeLessThan(60);
        expect(g.description.length).toBeGreaterThanOrEqual(120);
        expect(g.description.length).toBeLessThan(155);
      });

      it("1.200-2.000 ord, FAQ med mindst tre spørgsmål", () => {
        const words = wordCount(g.body);
        expect(words).toBeGreaterThanOrEqual(1200);
        expect(words).toBeLessThanOrEqual(2000);
        expect(g.faq.length).toBeGreaterThanOrEqual(3);
      });

      it("samler canonical, Article og sitemap på samme adresse", () => {
        const url = BASE + guidesPath(g.locale, g.slug);
        const meta = guideMetadata(g, guideTranslations(g.slug));
        expect(meta.alternates?.canonical).toBe(url);
        expect(meta.alternates?.languages?.[g.locale]).toBe(url);
        expect(articleJsonLd(g, BASE)).toMatchObject({
          "@type": "Article",
          url,
          headline: g.title,
          datePublished: g.date,
          dateModified: g.updated,
          author: { name: "Mads Holst Jensen", worksFor: { name: "Mahope" } },
        });
        const entries = sitemap.filter((entry) =>
          entry.includes(`<loc>${url}</loc>`),
        );
        expect(entries).toHaveLength(1);
        expect(entries[0]).toContain(`<lastmod>${g.updated}</lastmod>`);
        expect(entries[0]).toContain(`hreflang="${g.locale}" href="${url}"`);
      });

      it("har gyldige datoer", () => {
        expect(g.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(g.updated >= g.date).toBe(true);
      });

      it("følger BRAND.md: ingen tankestreger, udråbstegn eller midterpunkt", () => {
        const text = g.body.replace(/```[\s\S]*?```/g, "");
        expect(text).not.toMatch(/[—–]/);
        expect(text).not.toContain("!");
        expect(text).not.toContain("·");
      });

      it("har præcis ét kontekstuelt produktlink", () => {
        expect(g.body.match(/<ProductLink /g)?.length).toBe(1);
      });

      it("linker kun til docs, guides og sider, der findes", () => {
        const links = [...g.body.matchAll(/\]\((\/[^)#\s]*)/g)].map(
          (m) => m[1],
        );
        for (const href of links) {
          const m = href.match(/^(?:\/([a-z]{2}))?\/docs\/(.+)$/);
          if (m) {
            const file = path.join(
              process.cwd(),
              "content",
              "docs",
              m[1] ?? "en",
              `${m[2]}.mdx`,
            );
            expect(existsSync(file), href).toBe(true);
            continue;
          }
          const gm = href.match(/^(?:\/([a-z]{2}))?\/guides\/(.+)$/);
          if (gm) {
            expect(
              getGuide((gm[1] ?? "en") as "en", gm[2]),
              href,
            ).not.toBeNull();
            continue;
          }
          expect(
            SITE_PAGES.some((page) =>
              pageLocales(page).some(
                (locale) => sitePath(page, locale) === href,
              ),
            ),
            href,
          ).toBe(true);
        }
      });

      it("relaterede artikler findes på samme sprog", () => {
        for (const slug of g.related) {
          expect(getGuide(g.locale, slug), slug).not.toBeNull();
        }
        const rel = relatedGuides(g);
        expect(rel.every((r) => r.slug !== g.slug)).toBe(true);
      });
    },
  );

  it("mappen findes", () => {
    expect(existsSync(GUIDES_CONTENT_DIR)).toBe(true);
  });
});

describe("FAQ-udtræk og ren tekst", () => {
  it("læser spørgsmål og svar under den afsluttende FAQ", () => {
    const body = `Intro\n\n## Noget\n\ntekst\n\n## FAQ\n\n### Hvad er **x**?\n\nSvar med [link](/a) og \`kode\`.\n\n### Q2?\n\nA2\n\nmere`;
    expect(extractFaq(body)).toEqual([
      { question: "Hvad er x?", answer: "Svar med link og kode." },
      { question: "Q2?", answer: "A2 mere" },
    ]);
  });

  it("giver ingen FAQ uden overskrift", () => {
    expect(extractFaq("## Andet\n\n### Spørgsmål\n\nSvar")).toEqual([]);
  });

  it("fjerner kode og markup", () => {
    expect(plainText("```\ncode\n```\n**fed** [a](/b)")).toBe("fed a");
  });
});

describe("JSON-LD", () => {
  const g = getGuide("en", "track-retainer-hours");
  if (!g) throw new Error("mangler artikel");

  it("Article har overskrift, datoer og forfatter", () => {
    const a = articleJsonLd(g, BASE) as Record<string, unknown>;
    expect(a["@type"]).toBe("Article");
    expect(a.headline).toBe(g.title);
    expect(a.datePublished).toBe(g.date);
    expect(a.dateModified).toBe(g.updated);
    expect(a.inLanguage).toBe("en");
    expect(a.url).toBe(`${BASE}/guides/track-retainer-hours`);
    expect(a.author).toMatchObject({
      "@type": "Person",
      name: "Mads Holst Jensen",
      worksFor: { name: "Mahope" },
    });
  });

  it("BreadcrumbList har tre trin med absolutte URL'er", () => {
    const b = breadcrumbJsonLd(g, BASE) as {
      itemListElement: { position: number; item: string }[];
    };
    expect(b.itemListElement.map((i) => i.item)).toEqual([
      `${BASE}/`,
      `${BASE}/guides`,
      `${BASE}/guides/track-retainer-hours`,
    ]);
  });

  it("FAQPage spejler artiklens FAQ, og mangler uden FAQ", () => {
    const f = faqJsonLd(g) as { mainEntity: { name: string }[] };
    expect(f.mainEntity.map((q) => q.name)).toEqual(
      g.faq.map((q) => q.question),
    );
    expect(faqJsonLd({ ...g, faq: [] })).toBeNull();
  });

  it("escaper < så en tekst ikke kan lukke scriptet", () => {
    expect(jsonLdString({ a: "</script><b>" })).not.toContain("<");
    expect(JSON.parse(jsonLdString({ a: "</script>" })).a).toBe("</script>");
  });

  it("metadata har canonical, hreflang, RSS og artikel-datoer", () => {
    vi.stubEnv("BRANDS_CONFIG", "");
    const m = guideMetadata(g, ["en"]);
    expect(m.alternates?.canonical).toBe(`${BASE}/guides/track-retainer-hours`);
    expect(m.alternates?.languages).toEqual({
      en: `${BASE}/guides/track-retainer-hours`,
      "x-default": `${BASE}/guides/track-retainer-hours`,
    });
    expect(m.alternates?.types).toEqual({
      "application/rss+xml": `${BASE}/guides/feed.xml`,
    });
    expect(m.openGraph).toMatchObject({
      type: "article",
      publishedTime: g.date,
      modifiedTime: g.updated,
    });
  });
});

describe("RSS-feed", () => {
  it("indeholder en item pr. artikel med absolutte links og RFC 822-datoer", () => {
    const guides = listGuides("en");
    const xml = guidesFeedXml("en", guides, BASE);
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(xml).toContain(
      `<atom:link href="${BASE}/guides/feed.xml" rel="self"`,
    );
    expect(xml.match(/<item>/g)?.length).toBe(guides.length);
    for (const g of guides) {
      expect(xml).toContain(`<link>${BASE}/guides/${g.slug}</link>`);
    }
    expect(xml).toMatch(/<pubDate>[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} /);
  });

  it("escaper specialtegn i titler", () => {
    const g = getGuide("en", "track-retainer-hours");
    if (!g) throw new Error("mangler artikel");
    const xml = guidesFeedXml("en", [{ ...g, title: "A & B <c>" }], BASE);
    expect(xml).toContain("<title>A &amp; B &lt;c&gt;</title>");
  });

  it("de-feedet bruger de-sprog og stier", () => {
    const xml = guidesFeedXml("de", listGuides("de"), BASE);
    expect(xml).toContain("<language>de-DE</language>");
    expect(xml).toContain(`${BASE}/de/guides/stundenkontingent-verwalten`);
  });
});

describe("localized guide URLs", () => {
  it.each(GUIDES_NAV_LOCALES)("links both indexes from %s", (locale) => {
    const meta = guidesIndexMetadata(locale);
    expect(String(meta.title).length).toBeLessThan(60);
    expect(meta.description?.length).toBeLessThan(155);
    expect(meta.alternates?.languages).toEqual({
      en: `${BASE}/guides`,
      de: `${BASE}/de/guides`,
      "x-default": `${BASE}/guides`,
    });
  });
  it.each([
    ["how-to-invoice-as-a-freelancer", "rechnung-schreiben-freelancer"],
    ["selling-prepaid-hours", "stundenkontingent-anbieten"],
    ["gdpr-time-tracking", "zeiterfassung-dsgvo"],
    ["track-retainer-hours", "stundenkontingent-verwalten"],
    ["self-hosted-time-tracking", "zeiterfassung-open-source"],
  ])("links both versions of %s in metadata and sitemap", (en, de) => {
    const urls = guideSitemapUrls(BASE, guidesSitemapEntries());
    const languages = {
      en: BASE + guidesPath("en", en),
      de: BASE + guidesPath("de", de),
      "x-default": BASE + guidesPath("en", en),
    };
    for (const locale of ["en", "de"] as const) {
      const guide = getGuide(locale, locale === "en" ? en : de);
      if (!guide) throw Error("missing guide");
      const meta = guideMetadata(guide, guideTranslations(guide.slug));
      expect(meta.alternates?.canonical).toBe(languages[locale]);
      expect(meta.alternates?.languages).toEqual(languages);
      const entry = urls.find((u) =>
        u.includes(`<loc>${languages[locale]}</loc>`),
      );
      for (const [lang, url] of Object.entries(languages)) {
        expect(entry).toContain(`hreflang="${lang}" href="${url}"`);
      }
    }
  });
});

describe("sitemap", () => {
  it("har lastmod og hreflang for oversigt og artikler", () => {
    const urls = guideSitemapUrls(BASE, guidesSitemapEntries());
    const xml = urls.join("\n");
    expect(xml).toContain(`<loc>${BASE}/guides</loc>`);
    expect(xml).toContain(`<loc>${BASE}/de/guides</loc>`);
    expect(xml).toContain(`<loc>${BASE}/guides/track-retainer-hours</loc>`);
    expect(xml).toContain(
      `<loc>${BASE}/de/guides/zeiterfassung-open-source</loc>`,
    );
    expect(
      urls.every((u) => /<lastmod>\d{4}-\d{2}-\d{2}<\/lastmod>/.test(u)),
    ).toBe(true);
    expect(xml).toContain(
      `<xhtml:link rel="alternate" hreflang="x-default" href="${BASE}/guides/track-retainer-hours"/>`,
    );
  });

  it("hreflang følger de sprog, en artikel findes på", () => {
    const urls = guideSitemapUrls(BASE, [
      { slug: "x", lastmod: { en: "2026-12-01", de: "2026-12-05" } },
    ]);
    expect(urls).toHaveLength(2);
    expect(urls[1]).toContain("<lastmod>2026-12-05</lastmod>");
    expect(urls[1]).toContain(`hreflang="de" href="${BASE}/de/guides/x"`);
    expect(urls[1]).toContain(`hreflang="x-default" href="${BASE}/guides/x"`);
  });

  it("uden engelsk er x-default den første udgave", () => {
    const [u] = guideSitemapUrls(BASE, [
      { slug: "y", lastmod: { de: "2026-12-05" } },
    ]);
    expect(u).toContain(`hreflang="x-default" href="${BASE}/de/guides/y"`);
  });

  it("siteSitemapXml tager guides med og er stadig gyldig XML-skal", () => {
    const xml = siteSitemapXml(
      BASE,
      [],
      guideSitemapUrls(BASE, guidesSitemapEntries()),
    );
    expect(xml).toContain(`<loc>${BASE}/pricing</loc>`);
    expect(xml).toContain(`<loc>${BASE}/guides/billable-hours-tracker</loc>`);
    expect(xml.trimEnd().endsWith("</urlset>")).toBe(true);
  });
});
