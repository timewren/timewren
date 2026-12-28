/** App pages with a conversion to measure. Every other app page stays without the ad tag. */
const APP_PAGES = [
  "/register",
  "/login",
  "/dashboard",
  // Where signup links from the prepaid pages land (KlippekortNextStep).
  "/dashboard/klippekort/new",
  "/dashboard/settings/subscription",
];

/** Query parameters a measured page may have. An unknown one keeps the tag out. */
const KNOWN_PARAMS =
  /^(?:utm_(?:source|medium|campaign|content|term|id)|gclid|gclsrc|gbraid|wbraid|gad_source|gad_campaignid|fbclid|msclkid|plan|interval|ref|kilde|kode|branche|landing|redirect|score|statistik|signup|success|canceled|seats_success|reseats)$/;
/** Set by ad networks or by us in campaign links, in any format. */
const CAMPAIGN_PARAM =
  /^(?:utm_[a-z]+|gclid|gclsrc|gbraid|wbraid|fbclid|msclkid)$/;

/**
 * A path written for people: `/blog/freelancer-timepris-2026`. Each part
 * between hyphens is letters only or very short, which codes, ids and mail
 * addresses are not.
 */
const PART = "(?:[a-z]+|[a-z0-9]{1,4})";
export const READABLE_PATH = new RegExp(`^(?:/${PART}(?:-${PART})*)*/?$`);

/** Long and random, like the codes in our links: letters and digits mixed. */
function looksLikeCode(value: string): boolean {
  return (value.match(/[a-z0-9_-]{20,}/gi) ?? []).some(
    (run) =>
      /[a-z]/i.test(run) &&
      /\d/.test(run) &&
      !READABLE_PATH.test(`/${run.toLowerCase().replaceAll("_", "-")}`),
  );
}

/**
 * Whether Google's ad tag may run on this address. A list of what is allowed,
 * so a new page or parameter is left out until someone adds it here. The tag
 * reads location and document.referrer by itself, so it must never be on a
 * page whose address is private.
 */
export function isAdsPage(
  url: Pick<URL, "pathname" | "search" | "hash">,
  marketing = false,
): boolean {
  const path = url.pathname.replace(/(.)\/+$/, "$1");
  const params = new URLSearchParams(url.search);
  if (!READABLE_PATH.test(path)) return false;
  if (!marketing && !APP_PAGES.includes(path)) return false;
  if (url.hash && !/^#[a-z0-9_-]{0,40}$/.test(url.hash)) return false;
  for (const [key, value] of params) {
    if (!KNOWN_PARAMS.test(key)) return false;
    if (CAMPAIGN_PARAM.test(key)) continue;
    if (value.includes("/")) {
      if (!READABLE_PATH.test(`/${value.replace(/^\//, "")}`)) return false;
    } else if (looksLikeCode(value)) {
      return false;
    }
    if (key === "redirect" && !/^\/dashboard(?:\/|$)/.test(value)) return false;
  }
  return true;
}
