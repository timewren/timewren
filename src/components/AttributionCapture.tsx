"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";
import {
  CAMPAIGN_CODE_COOKIE,
  CAMPAIGN_CODE_PARAM,
  normalizeCampaignCode,
} from "@/lib/billing/campaign-codes";
import {
  ATTRIBUTION_COOKIE as COOKIE_NAME,
  clearMarketingCookies,
  hasMarketingConsent,
  sharedCookieDomain,
} from "@/lib/consent";
import {
  INDUSTRY_COOKIE,
  INDUSTRY_PARAM,
  industryCookieValue,
  normalizeIndustry,
} from "@/lib/org/industry";
import { scrubUrl } from "@/lib/sentry/scrub-urls";

const COOKIE_DAYS = 30;

interface Attribution {
  source?: string;
  medium?: string;
  campaign?: string;
  referrer?: string;
  landingPage?: string;
  /** Google Ads klik-id (gclid/gbraid/wbraid) — bruges til offline
   *  konverterings-upload via Ads API'et. */
  gclid?: string;
  capturedAt: string;
}

function readCookie(): Attribution | null {
  if (typeof document === "undefined") return null;
  const match = document.cookie
    .split("; ")
    .find((c) => c.startsWith(`${COOKIE_NAME}=`));
  if (!match) return null;
  try {
    return JSON.parse(decodeURIComponent(match.split("=")[1]));
  } catch {
    return null;
  }
}

/**
 * Kilden til det aktuelle besøg, mens den besøgende ikke har taget stilling.
 * Kun i hukommelsen: intet gemmes på enheden før marketingsamtykke, og den
 * forsvinder ved genindlæsning.
 */
let pending: Attribution | null = null;

/** Gemmer den ventende kilde efter samtykke; rydder cookien uden. */
function applyConsent() {
  if (!hasMarketingConsent()) {
    clearMarketingCookies();
  } else if (pending) {
    writeCookie(pending);
    pending = null;
  }
}

function writeCookie(attr: Attribution) {
  if (typeof document === "undefined") return;
  const value = encodeURIComponent(JSON.stringify(attr));
  const maxAge = COOKIE_DAYS * 86400;
  // domain=.timetrack.dk så attributionen overlever hoppet fra
  // marketing-hosten til app-hosten hvor signuppet sker — uden den blev
  // en betalt Google-touch overskrevet af CTA'ens interne ?ref=.
  const domain = sharedCookieDomain();
  // biome-ignore lint/suspicious/noDocumentCookie: Cookie Store API mangler i Safari/Firefox, og cookien skal sættes synkront før navigation
  document.cookie = `${COOKIE_NAME}=${value}; path=/; max-age=${maxAge}; SameSite=Lax${
    domain ? `; domain=${domain}` : ""
  }`;
}

/**
 * `?kode=<kampagnekode>` gemmes i sin egen cookie, så onboardingen kan
 * forudfylde koden efter signup på app-hosten. Den seneste kode vinder.
 */
function captureCampaignCode(url: URL) {
  const code = normalizeCampaignCode(url.searchParams.get(CAMPAIGN_CODE_PARAM));
  if (!code) return;
  const domain = sharedCookieDomain();
  // biome-ignore lint/suspicious/noDocumentCookie: Cookie Store API mangler i Safari/Firefox, og cookien skal sættes synkront før navigation
  document.cookie = `${CAMPAIGN_CODE_COOKIE}=${code}; path=/; max-age=${
    COOKIE_DAYS * 86400
  }; SameSite=Lax${domain ? `; domain=${domain}` : ""}`;
}

/**
 * `?branche=<branche>` (fx fra /haandvaerker) gemmes i sin egen cookie, så
 * appen kan sætte organisationens branche efter signup (IndustryFromSignup).
 * Kun kendte værdier gemmes, med tidspunktet for klikket (se
 * industryCookieValue); den seneste vinder.
 */
function captureIndustry(url: URL) {
  const industry = normalizeIndustry(url.searchParams.get(INDUSTRY_PARAM));
  if (!industry) return;
  const domain = sharedCookieDomain();
  // biome-ignore lint/suspicious/noDocumentCookie: Cookie Store API mangler i Safari/Firefox, og cookien skal sættes synkront før navigation
  document.cookie = `${INDUSTRY_COOKIE}=${industryCookieValue(industry)}; path=/; max-age=${
    COOKIE_DAYS * 86400
  }; SameSite=Lax${domain ? `; domain=${domain}` : ""}`;
}

/**
 * Første-touch-kilder der ikke kommer fra UTM/klik-id. Kun en attribution
 * uden betalt ophav må beriges af et internt `?ref=`-link: et ref må aldrig
 * overskrive en betalt Google-touch eller en newsletter-utm. "comparison"
 * er med, så det seneste sammenlignings-ref vinder over et tidligere
 * (latest-touch for organisk, samme regel som for utm); den oprindelige
 * landingsside bevares.
 */
const ORGANIC_SOURCES = ["direct", "referral", "comparison"];

/**
 * Trafikkilden fra den gemte attribution-cookie, til måling (fx Umami) på
 * sider der ikke længere bærer URL-parametrene. Kun kilde-navnet ("google",
 * "newsletter", …) — aldrig klik-id.
 */
export function readAttributionSource(): string | undefined {
  return (readCookie() ?? pending)?.source;
}

/**
 * Sand når URL'ens parametre er den samme touch, cookien allerede gemmer:
 * klik-id'er og UTM'er som CampaignLink har ført videre fra landingssiden,
 * ikke et nyt klik. Cookien bevarer da sin oprindelige landingsside og
 * tidsstempel, så "landing" i rapporterne bliver den side, annoncen ramte.
 */
function sameTouch(
  existing: Attribution,
  next: { gclid?: string; source?: string; medium?: string; campaign?: string },
): boolean {
  if (next.gclid) return existing.gclid === next.gclid;
  if (!next.source && !next.medium && !next.campaign) return false;
  return (
    !existing.gclid &&
    existing.source === next.source &&
    existing.medium === next.medium &&
    existing.campaign === next.campaign
  );
}

/**
 * Captures UTM parameters and referrer on the first visit (or when UTM
 * params are present — they take precedence). With marketing consent it is
 * stored in a 30-day cookie, so we still have the attribution when the user
 * signs up later. Without it, nothing is stored on the device.
 *
 * The server-side signup hook (src/lib/auth.ts) reads this cookie and
 * persists it on the user row.
 */
export function AttributionCapture() {
  // Re-kør capture ved client-side navigation (next/link) — ellers fanges
  // query-params kun ved hard page load, og fx `?ref=` på interne CTA-links
  // ville blive tabt. usePathname kræver (modsat useSearchParams) ingen
  // Suspense-boundary, så statiske sider påvirkes ikke.
  const pathname = usePathname();

  useEffect(() => {
    window.addEventListener("cookie-consent-updated", applyConsent);
    return () =>
      window.removeEventListener("cookie-consent-updated", applyConsent);
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: pathname er bevidst med som re-run-trigger ved client-side navigation — effekten læser window.location direkte.
  useEffect(() => {
    if (typeof window === "undefined") return;

    const url = new URL(window.location.href);
    captureCampaignCode(url);
    captureIndustry(url);
    applyConsent();
    const utmSource = url.searchParams.get("utm_source");
    const utmMedium = url.searchParams.get("utm_medium");
    const utmCampaign = url.searchParams.get("utm_campaign");
    // Google Ads klik-id'er. gclid følger med i URL'en (også via Consent
    // Modes url_passthrough), gbraid/wbraid er iOS-varianterne.
    const gclid =
      url.searchParams.get("gclid") ??
      url.searchParams.get("gbraid") ??
      url.searchParams.get("wbraid");
    // `?ref=<kilde>` på interne CTA-links (fx alternativ-siderne) behandles
    // som en sammenlignings-kampagne, så signups derfra kan attribueres.
    const ref = url.searchParams.get("ref");

    const existing = readCookie() ?? pending;

    // Videreførte parametre fra CampaignLink er den touch, cookien allerede
    // gemmer: bevar den oprindelige landingsside og tidsstempel.
    if (
      existing &&
      sameTouch(existing, {
        gclid: gclid ?? undefined,
        source: utmSource ?? undefined,
        medium: utmMedium ?? undefined,
        campaign: utmCampaign ?? undefined,
      })
    )
      return;

    // Regler:
    // - UTM-params eller et klik-id i URL'en → fuld latest-touch-overskrivning
    //   (et klik-id uden utm er stadig en betalt Google-touch).
    // - `ref` må kun berige en attribution UDEN utm-ophav (organisk/direkte).
    //   En eksisterende utm-baseret touch (fx betalt cpc fra Google Ads) må
    //   aldrig overskrives af et internt ref-link.
    // - Ellers: skriv kun cookie hvis ingen findes (first touch).
    const hasNewUtm = Boolean(utmSource || utmMedium || utmCampaign || gclid);
    const refCanApply =
      Boolean(ref) &&
      !hasNewUtm &&
      !(existing && !ORGANIC_SOURCES.includes(existing.source ?? "direct"));
    if (!hasNewUtm && !refCanApply && existing) return;

    const referrer =
      document.referrer && !document.referrer.includes(window.location.hostname)
        ? document.referrer
        : null;

    let attr: Attribution;
    if (hasNewUtm) {
      // Fuld latest-touch-overskrivning: ingen nedarvning fra forrige touch.
      // Ellers parres fx et nyt gclid (Google auto-tagging sender KUN gclid)
      // med en gammel kampagnes navn fra en tidligere, urelateret touch.
      attr = {
        source:
          utmSource ?? (gclid ? "google" : referrer ? "referral" : "direct"),
        medium: utmMedium ?? (gclid ? "cpc" : undefined),
        campaign: utmCampaign ?? undefined,
        referrer: referrer ?? undefined,
        landingPage: scrubUrl(window.location.pathname),
        gclid: gclid ?? undefined,
        capturedAt: new Date().toISOString(),
      };
    } else if (refCanApply) {
      // Intern ?ref= beriger en utm-løs attribution.
      attr = {
        source: "comparison",
        medium: "comparison",
        campaign: ref ?? undefined,
        referrer: referrer ?? existing?.referrer,
        landingPage:
          existing?.landingPage ?? scrubUrl(window.location.pathname),
        gclid: existing?.gclid,
        capturedAt: new Date().toISOString(),
      };
    } else {
      // First touch — ingen eksisterende cookie.
      attr = {
        source: referrer ? "referral" : "direct",
        referrer: referrer ?? undefined,
        landingPage: scrubUrl(window.location.pathname),
        capturedAt: new Date().toISOString(),
      };
    }

    pending = attr;
    applyConsent();
  }, [pathname]);

  return null;
}
