"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";
import { hasMarketingConsent } from "@/lib/consent";
import { getGoogleAdsId } from "@/lib/google-ads";
import { isAdsPage } from "@/lib/google-ads-page";

const GA_ID = getGoogleAdsId();

/**
 * The tag for this document. gtag.js runs whatever is queued the moment it has
 * loaded, whether or not consent still stands, and Google's `ga-disable` switch
 * does not work for Ads. So nothing that can send is queued before the script
 * is ready and start() has checked consent and the address again.
 */
let script: "none" | "loading" | "ready" = "none";
let configured = false;
let conversions: Record<string, unknown>[] = [];
let publicLayout = false;
let cancelWait = () => {};

function mayRun(): boolean {
  return (
    !!GA_ID &&
    typeof window !== "undefined" &&
    hasMarketingConsent() &&
    isAdsPage(window.location, publicLayout)
  );
}

function setAdConsent(command: "default" | "update", granted: boolean) {
  const value = granted ? "granted" : "denied";
  window.gtag?.("consent", command, {
    ad_storage: value,
    ad_user_data: value,
    ad_personalization: value,
  });
}

function start() {
  if (script !== "ready" || !GA_ID || !mayRun()) return;
  setAdConsent("update", true);
  if (!configured) {
    configured = true;
    window.gtag?.("js", new Date());
    // Google still reads the path itself for some calls, so isAdsPage decides.
    const origin = `${window.location.origin}/`;
    window.gtag?.("config", GA_ID, {
      page_location: origin,
      page_referrer: origin,
    });
  }
  for (const event of conversions.splice(0)) {
    window.gtag?.("event", "conversion", event);
  }
}

function loadScript() {
  if (script !== "none" || !mayRun()) return;
  script = "loading";
  window.dataLayer = window.dataLayer || [];
  // gtag.js only reads real `arguments` objects, not arrays.
  window.gtag = function gtag() {
    // biome-ignore lint/complexity/noArguments: see above
    window.dataLayer.push(arguments);
  };
  setAdConsent("default", false);
  const element = document.createElement("script");
  element.src = `https://www.googletagmanager.com/gtag/js?id=${GA_ID}`;
  element.async = true;
  element.onload = () => {
    script = "ready";
    start();
  };
  element.onerror = () => {
    script = "none";
    element.remove();
  };
  document.head.append(element);
}

/** Runs `run` when the page has loaded and is idle. Returns a cancel function. */
function whenIdle(run: () => void): () => void {
  let cancelIdle = () => {};
  const wait = () => {
    if (typeof window.requestIdleCallback === "function") {
      const id = window.requestIdleCallback(run);
      cancelIdle = () => window.cancelIdleCallback(id);
    } else {
      const id = window.setTimeout(run, 1);
      cancelIdle = () => window.clearTimeout(id);
    }
  };
  if (document.readyState === "complete") wait();
  else window.addEventListener("load", wait, { once: true });
  return () => {
    window.removeEventListener("load", wait);
    cancelIdle();
  };
}

/** Brings the tag in line with the visitor's choice and the current address. */
function syncGoogleAds() {
  cancelWait();
  cancelWait = () => {};
  if (mayRun()) {
    if (script === "none") cancelWait = whenIdle(loadScript);
    else start();
    return;
  }
  if (!hasMarketingConsent()) {
    conversions = [];
    if (configured) setAdConsent("update", false);
  }
}

/** `marketing`: the layout only holds public pages, so all of them count. */
export function GoogleAds({ marketing = false }: { marketing?: boolean }) {
  const pathname = usePathname();

  // biome-ignore lint/correctness/useExhaustiveDependencies: pathname re-runs the check on client-side navigation; mayRun reads window.location.
  useEffect(() => {
    // Ingen konto sat (selvhost): intet script, ingen kald til Google (#1024).
    if (!GA_ID) return;
    publicLayout = marketing;
    syncGoogleAds();
    window.addEventListener("cookie-consent-updated", syncGoogleAds);
    window.addEventListener("storage", syncGoogleAds);
    return () => {
      cancelWait();
      window.removeEventListener("cookie-consent-updated", syncGoogleAds);
      window.removeEventListener("storage", syncGoogleAds);
    };
  }, [marketing, pathname]);

  return null;
}

/**
 * Known conversion labels — konto AW-18183663242 ("Mahoje - Kampagner").
 * Oprettet 3/6-2026 via Google Ads API.
 */
const CONVERSIONS = {
  subscribe: "lTubCJS_r7gcEIrd0t5D",
  signup: "6_jICPC_rrgcEIrd0t5D",
} as const;

type ConversionType = keyof typeof CONVERSIONS;

/**
 * Fire a Google Ads conversion event.
 * Usage: trackGoogleConversion("subscribe")
 */
export function trackGoogleConversion(
  type: ConversionType,
  value = 1.0,
  currency = "DKK",
) {
  const label = CONVERSIONS[type];
  // Skip hvis konverteringen endnu ikke har fået sit rigtige label tildelt.
  if (!GA_ID || label.startsWith("PLACEHOLDER")) return;
  if (typeof window === "undefined" || !hasMarketingConsent()) return;
  // Waits for the script, and for the next measured page if this one is not.
  conversions.push({ send_to: `${GA_ID}/${label}`, value, currency });
  // Not on idle: the page often moves on right after a conversion.
  if (script === "none") loadScript();
  else start();
}
