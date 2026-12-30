/**
 * Tekster til TimeWrens marketingsite (src/i18n/timewren-site/*.json).
 *
 * Bruger next-intl's createTranslator direkte i stedet for getRequestConfig:
 * request-konfigurationen læser headers, cookies og DB, hvilket ville gøre
 * siderne dynamiske. Her er sproget givet af URL'en, så siderne kan bygges
 * statisk pr. sprog. Teksterne holdes uden for appens messages/*.json, så de
 * ikke sendes med til klienten i appen.
 *
 * Engelsk er kilden. da/de/es falder tilbage til engelsk for nøgler, de ikke
 * har. Sprogtestene kræver samme nøgler i alle fire kataloger.
 */

import { createTranslator } from "next-intl";
import calcDe from "@/i18n/timewren-site/calculators/de.json";
import calcEn from "@/i18n/timewren-site/calculators/en.json";
import calcEs from "@/i18n/timewren-site/calculators/es.json";
import da from "@/i18n/timewren-site/da.json";
import de from "@/i18n/timewren-site/de.json";
import en from "@/i18n/timewren-site/en.json";
import es from "@/i18n/timewren-site/es.json";
import deMeta from "@/i18n/timewren-site/pages/de-meta.json";
import enMeta from "@/i18n/timewren-site/pages/en-meta.json";
import esMeta from "@/i18n/timewren-site/pages/es-meta.json";
import type { Locale } from "./registry";
import type { OgKey } from "./timewren-site";

export type SiteMessages = typeof en;

type Obj = Record<string, unknown>;

function merge(base: Obj, over: Obj): Obj {
  const out: Obj = { ...base };
  for (const [k, v] of Object.entries(over)) {
    const b = out[k];
    out[k] =
      v &&
      typeof v === "object" &&
      !Array.isArray(v) &&
      b &&
      typeof b === "object" &&
      !Array.isArray(b)
        ? merge(b as Obj, v as Obj)
        : v;
  }
  return out;
}

export const RAW_SITE_MESSAGES: Record<Locale, Obj> = { en, da, de, es };

const cache = new Map<Locale, SiteMessages>();

export function getSiteMessages(locale: Locale): SiteMessages {
  let m = cache.get(locale);
  if (!m) {
    m =
      locale === "en"
        ? en
        : (merge(en, RAW_SITE_MESSAGES[locale]) as SiteMessages);
    cache.set(locale, m);
  }
  return m;
}

export function siteTranslator(locale: Locale) {
  return createTranslator({ locale, messages: getSiteMessages(locale) });
}

/** BCP 47-tag til Intl og <html lang>. */
export const LOCALE_TAGS: Record<Locale, string> = {
  en: "en",
  da: "da-DK",
  de: "de-DE",
  es: "es-ES",
};

/** Repoet og docs. Offentlige adresser fra README, ikke hemmeligheder. */
export const REPO_URL = "https://github.com/timewren/timewren";
export const TRADEMARK_URL = `${REPO_URL}/blob/main/TRADEMARK.md`;
export const LICENSE_URL = `${REPO_URL}/blob/main/LICENSE`;
/** Listen over udgående forbindelser (ingen docs-slug i kontrakten endnu). */
export const TELEMETRY_DOCS_URL = `${REPO_URL}/blob/main/docs/telemetry.md`;

/**
 * Dagen, rettelsen om, hvor mails bliver gemt, blev udgivet (ÅÅÅÅ-MM-DD).
 * `null`, til den er udgivet; så vises noten på privatlivssiden ikke. Udfyld den
 * i udgivelsens egen ændring: email-storage.test.ts er rød, når linjen om Resend
 * i CHANGELOG.md står under en version, og datoen ikke er den samme.
 * TimeTracks sider viser den også (components/marketing/CorrectionNote).
 */
export const MAIL_CORRECTED_ON: string | null = null;

/**
 * Dato pr. juridisk tekst (privacy, terms, cookies), vist som "Last updated".
 * Ret den, når teksterne i legal.* ændres.
 */
export const LEGAL_LAST_UPDATED: Record<
  "privacy" | "terms" | "cookies",
  string
> = {
  privacy: MAIL_CORRECTED_ON ?? "2026-12-30", // Hvor mails bliver gemt
  terms: "2026-12-22",
  cookies: "2026-12-25",
};

export function landingMeta(locale: Locale) {
  if (locale === "de") return deMeta;
  if (locale === "es") return { ...enMeta, ...esMeta };
  return enMeta;
}

export const calculatorCopy = { en: calcEn, de: calcDe, es: calcEs };

export function siteMetaCopy(locale: Locale, key: Exclude<OgKey, "docs">) {
  const pages = calculatorCopy[locale === "da" ? "en" : locale].pages;
  if (Object.hasOwn(pages, key)) return pages[key as keyof typeof pages];
  const meta = getSiteMessages(locale).meta;
  return Object.hasOwn(meta, key)
    ? meta[key as keyof typeof meta]
    : landingMeta(locale)[key as keyof typeof enMeta];
}
