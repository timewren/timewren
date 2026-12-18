import { readAttributionSource } from "@/components/AttributionCapture";
import { readConsent } from "@/lib/consent";
import { calculatorSource } from "@/lib/marketing/calculator-source";
import { marketingSite } from "@/lib/umami-site";

export function analyticsAllowed(host = "") {
  try {
    const timewren = host === "timewren.com" || host === "www.timewren.com";
    return (
      !["1", "yes"].includes(navigator.doNotTrack ?? "") &&
      !localStorage.getItem("umami.disabled") &&
      (readConsent()?.analytics ?? timewren)
    );
  } catch {
    return false;
  }
}

type Props = Record<string, string | number>;
type Tracker = {
  track: (update: (defaults: object) => object) => Promise<void> | void;
};

// Keep query strings, hashes and referring paths out of pageviews and events.
export function trackVisit(name?: string, data?: Props) {
  if (
    typeof window === "undefined" ||
    !marketingSite(location.hostname) ||
    !analyticsAllowed(location.hostname)
  )
    return;
  const tracker = (window as Window & { umami?: Tracker }).umami;
  try {
    const referrer = document.referrer ? new URL(document.referrer).origin : "";
    void Promise.resolve(
      tracker?.track((defaults) => ({
        ...defaults,
        url: location.pathname,
        referrer,
        name,
        data,
      })),
    ).catch(() => {});
  } catch {
    /* Analytics must never interrupt a form or navigation. */
  }
}

/**
 * Trafikkilden for den aktuelle side: `utm_source`, ellers "google" når et
 * Google-klik-id er ført med (CampaignLink), ellers kilden fra den gemte
 * attribution (AttributionCapture), ellers "direct". Aldrig klik-id'et selv.
 */
function signupTrafficSource(): string {
  const params = new URLSearchParams(location.search);
  const utm = params.get("utm_source");
  if (utm) return utm;
  if (params.get("gclid") || params.get("gbraid") || params.get("wbraid"))
    return "google";
  return readAttributionSource() ?? "direct";
}

export function trackLink(event: MouseEvent) {
  const link =
    event.target instanceof Element ? event.target.closest("a") : null;
  if (!link?.href || !/^https?:$/.test(link.protocol)) return;
  const signup = link.pathname === "/register";
  const tool = signup ? calculatorSource(link.search) : undefined;
  if (tool && link.hasAttribute("data-calculator-result"))
    trackVisit("calculator_cta_click", { tool });
  if (signup || link.hasAttribute("data-cta") || link.classList.contains("btn"))
    trackVisit("CTA Click");
  if (signup) {
    // Kampagnemåling: hvilken landingsside (lp), hvilken CTA (location) og
    // hvilken trafikkilde (kilde) der blev klikket fra. Klik-id'er og
    // UTM-værdier bliver i URL'en og cookien, aldrig i eventet — kilde er
    // kun navnet på kilden.
    const lp =
      /^\/lp\/([^/?#]+)/.exec(location.pathname)?.[1] ?? location.pathname;
    trackVisit("cta_signup_click", {
      location: link.dataset.signupLocation ?? location.pathname,
      lp,
      kilde: signupTrafficSource(),
      ...(link.dataset.signupPlan ? { plan: link.dataset.signupPlan } : {}),
    });
  }
  if (link.hostname === "apps.apple.com") trackVisit("app_store_click");
  if (link.hostname === "play.google.com") trackVisit("google_play_click");
  if (
    link.hasAttribute("download") ||
    /\/download\/?$|\.(apk|exe|msi|dmg|pkg|zip|pdf|deb|appimage|tar\.gz)$/i.test(
      link.pathname,
    )
  )
    trackVisit("download_click");
  if (link.origin !== location.origin)
    trackVisit("Outbound Link", { domain: link.hostname });
}

// Registration lives outside the marketing layouts. Send only the conversion
// with a fixed path, never load a tracker or forward the app URL/referrer.
export function trackSignup(
  name: "signup_started" | "signup_completed",
  method: "email" | "oauth" | "sms",
) {
  if (typeof window === "undefined") return;
  const host = location.hostname.replace(/^app\./, "");
  const website = marketingSite(host);
  const script = process.env.NEXT_PUBLIC_UMAMI_SCRIPT_URL;
  if (!website || !script || !analyticsAllowed(host)) return;
  try {
    const kilde =
      name === "signup_completed"
        ? calculatorSource(location.search)
        : undefined;
    const endpoint = new URL(
      process.env.NEXT_PUBLIC_UMAMI_COLLECT_URL ||
        new URL("api/send", new URL(script, location.origin)).href,
      location.origin,
    );
    void fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "omit",
      referrerPolicy: "no-referrer",
      keepalive: true,
      body: JSON.stringify({
        type: "event",
        payload: {
          website,
          hostname: host,
          url: "/register",
          name,
          data: kilde ? { method, kilde } : { method },
        },
      }),
    }).catch(() => {});
  } catch {
    /* Invalid optional collector. */
  }
}
