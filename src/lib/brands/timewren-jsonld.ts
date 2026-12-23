import type { Locale } from "./registry";
import { type DocsLocale, docsPath } from "./timewren-docs";
import { type TimewrenPlan, timewrenPlans } from "./timewren-pricing";
import { SITE_LOCALES, sitePath } from "./timewren-site";
import {
  getSiteMessages,
  LICENSE_URL,
  LOCALE_TAGS,
  REPO_URL,
} from "./timewren-site-copy";
import { siteBaseUrl } from "./timewren-site-meta";

/*
 * Strukturerede data (schema.org JSON-LD) for timewren.com. Kun fakta, som
 * koden og privatlivspolitikken bekræfter: Mahope er et dansk firma, koden er
 * AGPL, og Cloud kører i EU (Hetzner, Tyskland og Finland). `areaServed: EU`
 * betyder, at tjenesten sælges til EU; det er ikke et løfte om, at hver
 * leverandør i kæden sidder i EU (se privatlivspolitikken).
 */

const AGPL_URL = "https://www.gnu.org/licenses/agpl-3.0.html";

/** JSON i et <script>: `<` escapes, så teksten aldrig kan lukke tagget. */
export function jsonLdString(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}

const EU_AREA = {
  "@type": "AdministrativeArea",
  name: "European Union",
} as const;

export function websiteJsonLd() {
  const base = siteBaseUrl();
  return {
    "@context": "https://schema.org",
    "@type": "WebSite",
    "@id": `${base}/#website`,
    name: "TimeWren",
    url: `${base}/`,
    inLanguage: SITE_LOCALES.map((locale) => LOCALE_TAGS[locale]),
    publisher: { "@id": `${base}/#organization` },
  };
}

/** Mahope bag TimeWren: logo, adresse-land og GitHub-repoet. */
export function organizationJsonLd() {
  const base = siteBaseUrl();
  return {
    "@context": "https://schema.org",
    "@type": "Organization",
    "@id": `${base}/#organization`,
    name: "Mahope",
    legalName: "Mahope",
    url: base,
    logo: `${base}/brand/timewren/icon-512.png`,
    brand: { "@type": "Brand", name: "TimeWren" },
    address: { "@type": "PostalAddress", addressCountry: "DK" },
    areaServed: EU_AREA,
    sameAs: [REPO_URL],
  };
}

/**
 * TimeWren som software: selvhosting gratis (AGPL) plus Cloud-planerne i EUR
 * fra src/lib/brands/timewren-pricing.ts.
 */
export function softwareApplicationJsonLd(locale: Locale) {
  const base = siteBaseUrl();
  const m = getSiteMessages(locale);
  const pricingUrl = `${base}${sitePath("/pricing", locale)}`;
  const offers = [
    {
      "@type": "Offer",
      name: "Self-hosted (AGPL-3.0)",
      price: "0",
      priceCurrency: "EUR",
      url: `${base}${sitePath("/self-hosting", locale)}`,
    },
    ...timewrenPlans().map((plan) => ({
      "@type": "Offer",
      name: `TimeWren Cloud ${m.pricing.plans[plan.tier]}`,
      // Planer pr. bruger: tilbuddets pris er det mindste køb. Prisen pr.
      // bruger står i priceSpecification sammen med det mindste antal.
      price: String(plan.monthly.EUR * plan.minUsers),
      priceCurrency: "EUR",
      url: pricingUrl,
      ...(plan.perUser ? { eligibleQuantity: userRange(plan) } : {}),
      priceSpecification: {
        "@type": "UnitPriceSpecification",
        price: String(plan.monthly.EUR),
        priceCurrency: "EUR",
        billingDuration: "P1M",
        ...(plan.perUser
          ? {
              referenceQuantity: userUnit(),
              eligibleQuantity: userRange(plan),
            }
          : {}),
      },
    })),
  ];
  return {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    "@id": `${base}/#software`,
    name: "TimeWren",
    url: `${base}${sitePath("/", locale)}`,
    description: m.meta.home.description,
    inLanguage: LOCALE_TAGS[locale],
    applicationCategory: "BusinessApplication",
    operatingSystem: "Web, iOS, macOS, Windows, Linux (self-hosted)",
    license: AGPL_URL,
    isAccessibleForFree: true,
    areaServed: EU_AREA,
    publisher: { "@id": `${base}/#organization` },
    offers,
    // codeRepository hører til SoftwareSourceCode, ikke SoftwareApplication.
    isBasedOn: {
      "@type": "SoftwareSourceCode",
      name: "TimeWren",
      codeRepository: REPO_URL,
      license: LICENSE_URL,
      programmingLanguage: "TypeScript",
    },
  };
}

function userUnit() {
  return { "@type": "QuantitativeValue", value: 1, unitText: "user" };
}

function userRange(plan: TimewrenPlan) {
  return {
    "@type": "QuantitativeValue",
    minValue: plan.minUsers,
    maxValue: plan.maxUsers,
    unitText: "user",
  };
}

/** Brødkrummer for en docs-side: Home > Docs > (side). */
export function docsBreadcrumbJsonLd({
  locale,
  slugs,
  title,
  homeLabel,
  docsLabel,
}: {
  locale: DocsLocale;
  slugs: string[];
  title: string;
  homeLabel: string;
  docsLabel: string;
}) {
  const base = siteBaseUrl();
  const items = [
    { name: homeLabel, url: `${base}${sitePath("/", locale)}` },
    { name: docsLabel, url: `${base}${docsPath([], locale)}` },
  ];
  if (slugs.length) {
    items.push({ name: title, url: `${base}${docsPath(slugs, locale)}` });
  }
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map((item, i) => ({
      "@type": "ListItem",
      position: i + 1,
      name: item.name,
      item: item.url,
    })),
  };
}

/** Selve docs-siden som teknisk artikel. */
export function docsArticleJsonLd({
  locale,
  slugs,
  title,
  description,
}: {
  locale: DocsLocale;
  slugs: string[];
  title: string;
  description?: string;
}) {
  const base = siteBaseUrl();
  const url = `${base}${docsPath(slugs, locale)}`;
  return {
    "@context": "https://schema.org",
    "@type": "TechArticle",
    headline: title,
    ...(description ? { description } : {}),
    inLanguage: LOCALE_TAGS[locale],
    url,
    mainEntityOfPage: url,
    about: { "@id": `${base}/#software` },
    author: { "@id": `${base}/#organization` },
    publisher: { "@id": `${base}/#organization` },
  };
}
