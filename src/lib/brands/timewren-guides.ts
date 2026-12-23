/**
 * TimeWrens guides (timewren.com/guides) i multibrand-appen. Ren og uden
 * afhængigheder, så middleware (edge), sider og tests deler samme regler.
 *
 * Offentlige stier (kun på marketinghosten, se routeSite):
 *   /guides, /guides/<slug>, /guides/feed.xml     engelsk (uden præfiks)
 *   /de/guides, /de/guides/<slug>, …              øvrige sprog
 *
 * Internt ligger de under /timewren-site/guides|guides-feed, som kun nås via
 * middleware-rewrite. Hvilke sprog og artikler der findes, afgør indholdet
 * (content/guides/<sprog>/<slug>.mdx); sider uden artikel giver 404.
 */

import type { Locale } from "./registry";

export const GUIDES_DEFAULT_LOCALE: Locale = "en";
export const GUIDES_LOCALES: readonly Locale[] = ["en", "da", "de", "es"];

/**
 * Sprog med artikler (content/guides/<sprog>); en test sammenholder listen
 * med mapperne. Bruges af navigationen, som ikke må læse filer.
 */
export const GUIDES_NAV_LOCALES: readonly Locale[] = ["en", "de"];

/** Sproget, et navigationslink til guides peger på (eget, ellers engelsk). */
export function guidesNavLocale(locale: Locale): Locale {
  return GUIDES_NAV_LOCALES.includes(locale) ? locale : GUIDES_DEFAULT_LOCALE;
}

/** Interne præfikser (under SITE_PREFIX, så de ikke kan nås direkte). */
export const GUIDES_INTERNAL = "/timewren-site/guides";
export const GUIDES_FEED_INTERNAL = "/timewren-site/guides-feed";

/** Slug: små bogstaver, tal og bindestreg (som filnavnene). */
const SLUG = /^[a-z0-9][a-z0-9-]*$/;
export function isGuideSlug(s: string): boolean {
  return SLUG.test(s) && s !== "feed";
}

function isGuidesLocale(l: string): l is Locale {
  return (GUIDES_LOCALES as readonly string[]).includes(l);
}

function prefix(locale: Locale): string {
  return locale === GUIDES_DEFAULT_LOCALE ? "" : `/${locale}`;
}

const translatedSlugs: Partial<Record<Locale, string>>[] = [
  { en: "how-to-invoice-as-a-freelancer", de: "rechnung-schreiben-freelancer" },
  { en: "selling-prepaid-hours", de: "stundenkontingent-anbieten" },
  { en: "gdpr-time-tracking", de: "zeiterfassung-dsgvo" },
  { en: "track-retainer-hours", de: "stundenkontingent-verwalten" },
  { en: "self-hosted-time-tracking", de: "zeiterfassung-open-source" },
];

export function localizedGuideSlug(locale: Locale, slug: string): string {
  const pair = translatedSlugs.find((entry) =>
    Object.values(entry).includes(slug),
  );
  return pair?.[locale] ?? slug;
}

/** ("de") → "/de/guides"; ("en", "retainer") → "/guides/retainer". */
export function guidesPath(locale: Locale, slug?: string): string {
  return `${prefix(locale)}/guides${slug ? `/${slug}` : ""}`;
}

export function guidesFeedPath(locale: Locale): string {
  return `${prefix(locale)}/guides/feed.xml`;
}

export type GuidesRoute =
  /** Oversigten (intern sti under GUIDES_INTERNAL). */
  | { action: "guides"; to: string; locale: Locale }
  /** En artikel. */
  | { action: "guide"; to: string; locale: Locale; slug: string }
  /** RSS-feedet. */
  | { action: "guides-feed"; to: string; locale: Locale }
  /** Kanonisk form (fx /en/guides → /guides, /guides/ → /guides). */
  | { action: "redirect"; to: string };

/** Hvad sker der med en sti på TimeWrens marketinghost? null = ikke en guides-sti. */
export function routeGuides(pathname: string): GuidesRoute | null {
  const m = pathname.match(/^(?:\/([a-z]{2}))?\/guides(\/.*)?$/);
  if (!m) return null;
  // Et to-bogstavs præfiks, der ikke er et sprog, er ikke vores sti.
  if (m[1] && !isGuidesLocale(m[1])) return null;
  const locale: Locale = m[1] ? (m[1] as Locale) : GUIDES_DEFAULT_LOCALE;
  const rest = (m[2] ?? "").replace(/\/+$/, "");
  const parts = rest.split("/").filter(Boolean);
  if (parts.length > 1) return null;

  if (parts[0] === "feed.xml") {
    const canonical = guidesFeedPath(locale);
    if (canonical !== pathname) return { action: "redirect", to: canonical };
    return {
      action: "guides-feed",
      to: `${GUIDES_FEED_INTERNAL}/${locale}`,
      locale,
    };
  }
  if (parts.length === 1 && !isGuideSlug(parts[0])) return null;

  const slug = parts[0];
  const canonical = guidesPath(locale, slug);
  if (canonical !== pathname) return { action: "redirect", to: canonical };
  return slug
    ? {
        action: "guide",
        to: `${GUIDES_INTERNAL}/${locale}/${slug}`,
        locale,
        slug,
      }
    : { action: "guides", to: `${GUIDES_INTERNAL}/${locale}`, locale };
}

/**
 * Guides-stier med filendelse, som middleware-matcheren tager med ekstra
 * (feed.xml). På alle andre hosts end TimeWrens skal de svare præcis som
 * før, altså som om middleware ikke kørte.
 */
export function isGuidesFilePath(pathname: string): boolean {
  return /^(?:\/[a-z]{2})?\/guides\/feed\.xml$/.test(pathname);
}
