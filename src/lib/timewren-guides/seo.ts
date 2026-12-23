import type { Metadata } from "next";
import type { Locale } from "@/lib/brands/registry";
import {
  GUIDES_DEFAULT_LOCALE,
  GUIDES_NAV_LOCALES,
  guidesFeedPath,
  guidesPath,
  localizedGuideSlug,
} from "@/lib/brands/timewren-guides";
import { LOCALE_TAGS } from "@/lib/brands/timewren-site-copy";
import { siteBaseUrl } from "@/lib/brands/timewren-site-meta";
import type { Guide } from "./content";
import { GUIDES_UI } from "./ui";

export { jsonLdString } from "@/lib/brands/timewren-jsonld";

/*
 * Alt SEO for guides, som rene funktioner: metadata, JSON-LD, RSS og
 * sitemap-linjer. Ingen fs, så de kan testes direkte.
 */

export const GUIDE_AUTHOR = {
  name: "Mads Holst Jensen",
  organization: "Mahope",
  url: "https://mahoje.dk",
} as const;

const OG_IMAGE = "/brand/timewren/og-image.png";

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Sprogene, en artikel findes på, som {sprog: URL} (til hreflang). */
function languageUrls(
  base: string,
  slug: string,
  locales: readonly Locale[],
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const l of locales)
    out[l] = `${base}${guidesPath(l, localizedGuideSlug(l, slug))}`;
  const xDefault = locales.includes(GUIDES_DEFAULT_LOCALE)
    ? GUIDES_DEFAULT_LOCALE
    : locales[0];
  if (xDefault) out["x-default"] = out[xDefault];
  return out;
}

export function guideMetadata(
  guide: Guide,
  translations: readonly Locale[],
): Metadata {
  const base = siteBaseUrl();
  const url = `${base}${guidesPath(guide.locale, guide.slug)}`;
  const ui = GUIDES_UI[guide.locale];
  return {
    metadataBase: new URL(base),
    title: guide.title,
    description: guide.description,
    applicationName: "TimeWren",
    authors: [{ name: GUIDE_AUTHOR.name, url: GUIDE_AUTHOR.url }],
    alternates: {
      canonical: url,
      languages: languageUrls(base, guide.slug, translations),
      types: {
        "application/rss+xml": `${base}${guidesFeedPath(guide.locale)}`,
      },
    },
    robots: { index: true, follow: true },
    openGraph: {
      type: "article",
      siteName: "TimeWren",
      title: guide.title,
      description: guide.description,
      url,
      locale:
        guide.locale === "en"
          ? "en_US"
          : LOCALE_TAGS[guide.locale].replace("-", "_"),
      publishedTime: guide.date,
      modifiedTime: guide.updated,
      authors: [GUIDE_AUTHOR.name],
      images: [{ url: OG_IMAGE, width: 1200, height: 630, alt: ui.siteName }],
    },
    twitter: {
      card: "summary_large_image",
      title: guide.title,
      description: guide.description,
      images: [OG_IMAGE],
    },
    icons: {
      icon: [
        { url: "/brand/timewren/favicon.svg", type: "image/svg+xml" },
        { url: "/brand/timewren/favicon-32.png", sizes: "32x32" },
      ],
      apple: "/brand/timewren/apple-touch-icon.png",
    },
  };
}

export function guidesIndexMetadata(locale: Locale): Metadata {
  const base = siteBaseUrl();
  const ui = GUIDES_UI[locale];
  const url = `${base}${guidesPath(locale)}`;
  return {
    metadataBase: new URL(base),
    title: ui.indexTitle,
    description: ui.indexDescription,
    applicationName: "TimeWren",
    alternates: {
      canonical: url,
      languages: languageUrls(base, "", GUIDES_NAV_LOCALES),
      types: { "application/rss+xml": `${base}${guidesFeedPath(locale)}` },
    },
    robots: { index: true, follow: true },
    openGraph: {
      type: "website",
      siteName: "TimeWren",
      title: ui.indexTitle,
      description: ui.indexDescription,
      url,
      locale: locale === "en" ? "en_US" : LOCALE_TAGS[locale].replace("-", "_"),
      images: [{ url: OG_IMAGE, width: 1200, height: 630, alt: "TimeWren" }],
    },
    icons: {
      icon: [
        { url: "/brand/timewren/favicon.svg", type: "image/svg+xml" },
        { url: "/brand/timewren/favicon-32.png", sizes: "32x32" },
      ],
      apple: "/brand/timewren/apple-touch-icon.png",
    },
  };
}

type Json = Record<string, unknown>;

export function articleJsonLd(guide: Guide, base: string): Json {
  const url = `${base}${guidesPath(guide.locale, guide.slug)}`;
  return {
    "@context": "https://schema.org",
    "@type": "Article",
    headline: guide.title,
    description: guide.description,
    inLanguage: LOCALE_TAGS[guide.locale],
    datePublished: guide.date,
    dateModified: guide.updated,
    mainEntityOfPage: { "@type": "WebPage", "@id": url },
    url,
    image: `${base}${OG_IMAGE}`,
    author: {
      "@type": "Person",
      name: GUIDE_AUTHOR.name,
      url: GUIDE_AUTHOR.url,
      worksFor: { "@type": "Organization", name: GUIDE_AUTHOR.organization },
    },
    publisher: {
      "@type": "Organization",
      name: "TimeWren",
      url: base,
      logo: { "@type": "ImageObject", url: `${base}/brand/timewren/mark.svg` },
    },
  };
}

export function breadcrumbJsonLd(guide: Guide, base: string): Json {
  const ui = GUIDES_UI[guide.locale];
  const home =
    guide.locale === GUIDES_DEFAULT_LOCALE ? "/" : `/${guide.locale}`;
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      {
        "@type": "ListItem",
        position: 1,
        name: "TimeWren",
        item: `${base}${home}`,
      },
      {
        "@type": "ListItem",
        position: 2,
        name: ui.guides,
        item: `${base}${guidesPath(guide.locale)}`,
      },
      {
        "@type": "ListItem",
        position: 3,
        name: guide.title,
        item: `${base}${guidesPath(guide.locale, guide.slug)}`,
      },
    ],
  };
}

/** Oversigten som samling (CollectionPage + ItemList) og dens brødkrummer. */
export function guidesIndexJsonLd(
  locale: Locale,
  guides: readonly Guide[],
  base: string,
): Json[] {
  const ui = GUIDES_UI[locale];
  const url = `${base}${guidesPath(locale)}`;
  const home = locale === GUIDES_DEFAULT_LOCALE ? "/" : `/${locale}`;
  return [
    {
      "@context": "https://schema.org",
      "@type": "CollectionPage",
      name: ui.indexTitle,
      description: ui.indexDescription,
      inLanguage: LOCALE_TAGS[locale],
      url,
      mainEntity: {
        "@type": "ItemList",
        itemListElement: guides.map((g, i) => ({
          "@type": "ListItem",
          position: i + 1,
          name: g.title,
          url: `${base}${guidesPath(locale, g.slug)}`,
        })),
      },
    },
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        {
          "@type": "ListItem",
          position: 1,
          name: "TimeWren",
          item: `${base}${home}`,
        },
        { "@type": "ListItem", position: 2, name: ui.guides, item: url },
      ],
    },
  ];
}

/** FAQPage, eller null når artiklen ikke har et FAQ-afsnit. */
export function faqJsonLd(guide: Guide): Json | null {
  if (!guide.faq.length) return null;
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: guide.faq.map((f) => ({
      "@type": "Question",
      name: f.question,
      acceptedAnswer: { "@type": "Answer", text: f.answer },
    })),
  };
}

function rfc822(date: string): string {
  return new Date(`${date}T08:00:00Z`).toUTCString();
}

/** RSS 2.0 for et sprogs guides. */
export function guidesFeedXml(
  locale: Locale,
  guides: readonly Guide[],
  base: string = siteBaseUrl(),
): string {
  const ui = GUIDES_UI[locale];
  const self = `${base}${guidesFeedPath(locale)}`;
  const latest = guides.reduce((m, g) => (g.updated > m ? g.updated : m), "");
  const items = guides
    .map((g) => {
      const url = `${base}${guidesPath(locale, g.slug)}`;
      return `    <item>
      <title>${esc(g.title)}</title>
      <link>${url}</link>
      <guid isPermaLink="true">${url}</guid>
      <pubDate>${rfc822(g.date)}</pubDate>
      <dc:creator>${esc(GUIDE_AUTHOR.name)}</dc:creator>
      <description>${esc(g.description)}</description>
    </item>`;
    })
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <channel>
    <title>${esc(ui.feedTitle)}</title>
    <link>${base}${guidesPath(locale)}</link>
    <description>${esc(ui.indexDescription)}</description>
    <language>${LOCALE_TAGS[locale]}</language>
${latest ? `    <lastBuildDate>${rfc822(latest)}</lastBuildDate>\n` : ""}    <atom:link href="${self}" rel="self" type="application/rss+xml"/>
${items}
  </channel>
</rss>
`;
}

/** Til sitemap'en: en artikel eller oversigten, med de sprog den findes på. */
export interface GuideSitemapEntry {
  slug: string | null;
  /** Sprog → sidst ændret (ÅÅÅÅ-MM-DD). */
  lastmod: Partial<Record<Locale, string>>;
}

/** <url>-blokke med lastmod og hreflang, til siteSitemapXml. */
export function guideSitemapUrls(
  base: string,
  entries: readonly GuideSitemapEntry[],
): string[] {
  const urls: string[] = [];
  for (const { slug, lastmod } of entries) {
    const locales = Object.keys(lastmod) as Locale[];
    if (!locales.length) continue;
    // Oversigten har ingen slug (tom streng giver /guides).
    const alts = Object.entries(languageUrls(base, slug ?? "", locales))
      .map(
        ([hreflang, href]) =>
          `    <xhtml:link rel="alternate" hreflang="${hreflang}" href="${href}"/>`,
      )
      .join("\n");
    for (const l of locales) {
      urls.push(
        `  <url>\n    <loc>${base}${guidesPath(l, localizedGuideSlug(l, slug ?? ""))}</loc>\n    <lastmod>${lastmod[l]}</lastmod>\n${alts}\n  </url>`,
      );
    }
  }
  return urls;
}
