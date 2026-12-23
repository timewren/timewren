import type { Metadata, Viewport } from "next";
import { smartAppBanner } from "@/lib/app-stores";
import { getBrandConfigsSafe, type Locale } from "./registry";
import {
  DOCS_DEFAULT_LOCALE,
  type DocsLocale,
  docsPath,
} from "./timewren-docs";
import {
  CALCULATOR_KEYS,
  CALCULATOR_PAGES,
  LANDING_KEYS,
  LANDING_PAGES,
  type OgKey,
  ogImagePath,
  pageLocales,
  SITE_DEFAULT_LOCALE,
  type SitePage,
  sitePath,
} from "./timewren-site";
import {
  LEGAL_LAST_UPDATED,
  LOCALE_TAGS,
  siteMetaCopy,
} from "./timewren-site-copy";

/** https://<primær TimeWren-host> (fra BRANDS_CONFIG, ellers pladsholderen). */
export function siteBaseUrl(): string {
  return `https://${getBrandConfigsSafe().timewren.hosts[0]}`;
}

/**
 * Opret-konto-knappen på prissiden: /register på den primære host, hvor appen
 * kører sammen med marketing (ingen app.-host). Betaling sker som i dag i
 * appen; der findes endnu ingen EUR/USD-fakturering.
 */
export function cloudSignupUrl(): string {
  return `${siteBaseUrl()}/register`;
}

const META_KEY: Record<SitePage, Exclude<OgKey, "docs">> = {
  ...CALCULATOR_KEYS,
  ...LANDING_KEYS,
  "/": "home",
  "/pricing": "pricing",
  "/desktop": "desktop",
  "/download": "download",
  "/self-hosting": "selfHosting",
  "/privacy": "privacy",
  "/terms": "terms",
  "/cookies": "cookies",
  "/delete-account": "deleteAccount",
};

/** og:locale vil have sprog_OMRÅDE; engelsk har intet område i LOCALE_TAGS. */
export function ogLocale(locale: Locale): string {
  return locale === "en" ? "en_US" : LOCALE_TAGS[locale].replace("-", "_");
}

/**
 * Metadata pr. side og sprog: canonical, hreflang (+ x-default = en),
 * OG-billede fra brandkittet og permanent index/follow.
 */
export function siteMetadata(page: SitePage, locale: Locale): Metadata {
  const base = siteBaseUrl();
  const m = siteMetaCopy(locale, META_KEY[page]);
  const languages: Record<string, string> = {};
  for (const l of pageLocales(page)) {
    languages[l] = `${base}${sitePath(page, l)}`;
  }
  languages["x-default"] = `${base}${sitePath(page, SITE_DEFAULT_LOCALE)}`;
  const url = `${base}${sitePath(page, locale)}`;
  const image = ogImagePath(META_KEY[page], locale);
  return {
    metadataBase: new URL(base),
    title: m.title,
    description: m.description,
    applicationName: "TimeWren",
    // Safari on iPhone/iPad offers the TimeWren app at the top of every page.
    itunes: smartAppBanner("timewren"),
    alternates: { canonical: url, languages },
    robots: { index: true, follow: true },
    openGraph: {
      type: "website",
      siteName: "TimeWren",
      title: m.title,
      description: m.description,
      url,
      locale: ogLocale(locale),
      alternateLocale: pageLocales(page)
        .filter((l) => l !== locale)
        .map(ogLocale),
      images: [{ url: image, width: 1200, height: 630, alt: m.title }],
    },
    twitter: {
      card: "summary_large_image",
      title: m.title,
      description: m.description,
      images: [image],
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

export const siteViewport: Viewport = {
  colorScheme: "light dark",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#FFFFFF" },
    { media: "(prefers-color-scheme: dark)", color: "#1C2119" },
  ],
};

/** En docs-side i sitemap'en og de sprog, den findes oversat på. */
export interface SitemapDocsEntry {
  slugs: string[];
  locales: readonly DocsLocale[];
  /** Sprog → sidst ændret (ÅÅÅÅ-MM-DD), kun hvor datoen kendes. */
  lastmod?: Partial<Record<DocsLocale, string>>;
}

/** <lastmod>-linjen, eller ingenting når datoen ikke kendes. */
function lastmodLine(date: string | undefined): string {
  return date ? `\n    <lastmod>${date}</lastmod>` : "";
}

/**
 * sitemap.xml for marketinghosten, med hreflang-alternativer pr. side.
 * `docs` er docs-siderne (src/lib/timewren-docs/content.ts læser dem fra
 * disk; dette modul holdes fri af fs).
 */
export function siteSitemapXml(
  base: string = siteBaseUrl(),
  docs: readonly SitemapDocsEntry[] = [],
  /** Færdige <url>-blokke, fx guides (src/lib/timewren-guides/seo.ts). */
  extraUrls: readonly string[] = [],
): string {
  const pages: SitePage[] = [
    ...CALCULATOR_PAGES,
    ...LANDING_PAGES,
    "/",
    "/pricing",
    "/desktop",
    "/download",
    "/self-hosting",
    "/privacy",
    "/terms",
    "/cookies",
  ];
  const urls: string[] = [];
  for (const page of pages) {
    const locales = pageLocales(page);
    const legal =
      page === "/privacy" || page === "/terms" || page === "/cookies"
        ? LEGAL_LAST_UPDATED[page.slice(1) as keyof typeof LEGAL_LAST_UPDATED]
        : undefined;
    const alts = locales
      .map(
        (l) =>
          `    <xhtml:link rel="alternate" hreflang="${l}" href="${base}${sitePath(page, l)}"/>`,
      )
      .concat(
        `    <xhtml:link rel="alternate" hreflang="x-default" href="${base}${sitePath(page, SITE_DEFAULT_LOCALE)}"/>`,
      )
      .join("\n");
    for (const l of locales) {
      urls.push(
        `  <url>\n    <loc>${base}${sitePath(page, l)}</loc>${lastmodLine(legal)}\n${alts}\n  </url>`,
      );
    }
  }
  for (const { slugs, locales, lastmod } of docs) {
    if (!locales.length) continue;
    const alts = locales
      .map(
        (l) =>
          `    <xhtml:link rel="alternate" hreflang="${l}" href="${base}${docsPath(slugs, l)}"/>`,
      )
      .concat(
        `    <xhtml:link rel="alternate" hreflang="x-default" href="${base}${docsPath(slugs, DOCS_DEFAULT_LOCALE)}"/>`,
      )
      .join("\n");
    for (const l of locales) {
      urls.push(
        `  <url>\n    <loc>${base}${docsPath(slugs, l)}</loc>${lastmodLine(lastmod?.[l])}\n${alts}\n  </url>`,
      );
    }
  }
  urls.push(...extraUrls);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${urls.join("\n")}\n</urlset>\n`;
}

/**
 * robots.txt pr. TimeWren-host. Crawling er altid tilladt; kun
 * marketinghosten peger på et sitemap.
 */
export function siteRobotsTxt(isMarketing: boolean): string {
  const lines = ["User-agent: *", "Allow: /"];
  if (isMarketing) {
    lines.push("", `Sitemap: ${siteBaseUrl()}/sitemap.xml`);
  }
  return `${lines.join("\n")}\n`;
}
