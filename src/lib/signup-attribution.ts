import { ATTRIBUTION_COOKIE } from "./consent";
import { scrubUrl } from "./sentry/scrub-urls";

type AttributionCookie = {
  source?: string;
  medium?: string;
  campaign?: string;
  referrer?: string;
  landingPage?: string;
  gclid?: string;
};

/** The user columns filled from the attribution cookie, or null without one. */
export function signupAttribution(cookieHeader: string | null | undefined) {
  const value = cookieHeader?.match(
    new RegExp(`${ATTRIBUTION_COOKIE}=([^;]+)`),
  )?.[1];
  if (!value) return null;
  const attr = JSON.parse(decodeURIComponent(value)) as AttributionCookie;
  return {
    attrSource: attr.source ?? null,
    attrMedium: attr.medium ?? null,
    attrCampaign: attr.campaign ?? null,
    attrReferrer: attr.referrer ?? null,
    attrLandingPage: attr.landingPage
      ? scrubUrl(String(attr.landingPage))
      : null,
    attrGclid: attr.gclid ?? null,
  };
}
