import { readAttributionSource } from "@/components/AttributionCapture";
import { timewrenLandingSource } from "@/lib/brands/timewren-landings";
import { calculatorSource } from "@/lib/marketing/calculator-source";
import { publicPath } from "@/lib/marketing/public-path";
import {
  LANDING_PARAM,
  landingPath,
  STATISTICS_PARAM,
  signupOrigin,
} from "@/lib/marketing/signup-refs";
import { statisticsEnabled } from "@/lib/statistics-preference";
import { marketingSite } from "@/lib/umami-site";

// Honor the site statistics choice independently of advertising preferences.
export function analyticsAllowed() {
  try {
    return (
      !["1", "yes"].includes(navigator.doNotTrack ?? "") &&
      (navigator as Navigator & { globalPrivacyControl?: boolean })
        .globalPrivacyControl !== true &&
      !localStorage.getItem("umami.disabled") &&
      statisticsEnabled()
    );
  } catch {
    return false;
  }
}

type Props = Record<string, string | number>;
type Tracker = {
  track: (update: (defaults: object) => object) => Promise<void> | void;
};

/**
 * TimeTrack: the first page of this visit, so signups can be read per landing
 * page (docs/telemetry.md). Kept in memory only: nothing is stored on the
 * device, and a reload starts over from the current page.
 */
let landing: string | undefined;

// Keep query strings, hashes and referring paths out of pageviews and events.
export function trackVisit(name?: string, data?: Props) {
  if (
    typeof window === "undefined" ||
    !marketingSite(location.hostname) ||
    !analyticsAllowed()
  )
    return;
  if (!name && !isTimewrenHost(location.hostname))
    landing ??= landingPath(publicPath());
  const tracker = (window as Window & { umami?: Tracker }).umami;
  try {
    const referrer = document.referrer ? new URL(document.referrer).origin : "";
    void Promise.resolve(
      tracker?.track((defaults) => ({
        ...defaults,
        url: publicPath(),
        referrer,
        name,
        data,
      })),
    ).catch(() => {});
  } catch {
    /* Analytics must never interrupt a form or navigation. */
  }
}

// TimeWren-sitet: fælles regler for de ekstra events (github_click,
// install_copy, docs_search) og kilde-attribution på signup_completed.
const TIMEWREN_REPO_HOST = "github.com";
const TIMEWREN_REPO_PATH = /^\/timewren(?:\/|$)/i;
const SOURCE_KEY = "timewren.signup-source";
// Query- og dataværdier er ikke betroede: kun korte, ufarlige tokens går videre.
const SAFE_VALUE = /^[a-z0-9][a-z0-9._-]{0,39}$/i;

function safeValue(value: string | null | undefined) {
  return typeof value === "string" && SAFE_VALUE.test(value)
    ? value
    : undefined;
}

type SignupSource = {
  kilde?: string;
  plan?: string;
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
};

function readSignupSource(): SignupSource {
  try {
    const raw = JSON.parse(sessionStorage.getItem(SOURCE_KEY) ?? "{}");
    const out: SignupSource = {};
    for (const key of [
      "kilde",
      "plan",
      "utm_source",
      "utm_medium",
      "utm_campaign",
    ] as const) {
      const value = safeValue(typeof raw[key] === "string" ? raw[key] : "");
      if (value) out[key] = value;
    }
    return out;
  } catch {
    return {};
  }
}

function isTimewrenHost(host: string) {
  return host === "timewren.com" || host === "www.timewren.com";
}

function rememberSignupSource(update: SignupSource) {
  // Explicit undefined clears a previous click field when JSON is written.
  try {
    sessionStorage.setItem(
      SOURCE_KEY,
      JSON.stringify({ ...readSignupSource(), ...update }),
    );
  } catch {
    /* Storage can be blocked; attribution is optional. */
  }
}

/** Remember utm_* from the landing URL for the signup that may follow. */
export function rememberCampaign(search = location.search) {
  const params = new URLSearchParams(search);
  const update: SignupSource = {};
  for (const key of ["utm_source", "utm_medium", "utm_campaign"] as const) {
    const value = safeValue(params.get(key));
    if (value) update[key] = value;
  }
  if (Object.keys(update).length && analyticsAllowed())
    rememberSignupSource(update);
}

const INSTALL_COMMAND =
  /install\.sh|docker\s+(?:compose|run|pull)|helm\s+(?:install|upgrade|repo)|kubectl\s|npm\s+(?:i|install)\b|pnpm\s+(?:i|add|install)\b/i;

/**
 * A click on a copy button next to an install command. Our own buttons carry
 * `data-install-copy`; the docs' code blocks are matched by their content.
 */
export function trackInstallCopy(event: MouseEvent) {
  const button =
    event.target instanceof Element ? event.target.closest("button") : null;
  if (!button) return;
  let method = button.getAttribute("data-install-copy");
  if (method === null) {
    const block = button.closest("figure, pre, .shiki");
    const text = block?.querySelector("pre, code")?.textContent ?? "";
    const label = `${button.getAttribute("aria-label") ?? ""} ${button.title}`;
    if (
      !block ||
      !/copy|kopi|copiar/i.test(label) ||
      !INSTALL_COMMAND.test(text)
    )
      return;
    method = "docs";
  }
  trackVisit("install_copy", {
    method: safeValue(method) ?? "unknown",
    location: publicPath(),
  });
}

/**
 * Count docs searches without the search text. The docs search is a GET to
 * `searchPath?query=…`; we only look at how many results came back, after the
 * visitor has stopped typing, and send that one number.
 */
export function trackDocsSearch(searchPath: string, wait = 1500) {
  const original = globalThis.fetch;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let results = 0;
  const wrapper: typeof fetch = async (input, init) => {
    const response = await original(input, init);
    try {
      const raw =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      const url = new URL(raw, location.href);
      if (url.pathname === searchPath && url.searchParams.get("query")) {
        void response
          .clone()
          .json()
          .then((body: unknown) => {
            results = Array.isArray(body) ? body.length : 0;
            clearTimeout(timer);
            timer = setTimeout(
              () => trackVisit("docs_search", { results }),
              wait,
            );
          })
          .catch(() => {});
      }
    } catch {
      /* Never break the search because of analytics. */
    }
    return response;
  };
  globalThis.fetch = wrapper;
  return () => {
    clearTimeout(timer);
    if (globalThis.fetch === wrapper) globalThis.fetch = original;
  };
}

/**
 * Trafikkilden for den aktuelle side: `utm_source`, ellers "google" når et
 * Google-klik-id er ført med (CampaignLink), ellers kilden fra den gemte
 * attribution (AttributionCapture), ellers "direct". Aldrig klik-id'et selv.
 */
function signupTrafficSource(): string {
  const params = new URLSearchParams(location.search);
  const utm = safeValue(params.get("utm_source"));
  if (utm) return utm;
  if (params.get("gclid") || params.get("gbraid") || params.get("wbraid"))
    return "google";
  return safeValue(readAttributionSource()) ?? "direct";
}

/** The app host that belongs to this marketing site (app.timetrack.dk). */
function isOwnAppHost(host: string) {
  return (
    Boolean(marketingSite(location.hostname)) &&
    host === `app.${location.hostname.replace(/^www\./, "")}`
  );
}

/**
 * A next step after a calculator that is not a signup link: a downloaded
 * timesheet or a second calculator. Fixed names only, never what was entered.
 */
export function trackCalculatorStep(tool: string, step: "timesheet" | "rate") {
  trackVisit("calculator_cta_click", { tool, step });
}

export function trackLink(event: MouseEvent) {
  const link =
    event.target instanceof Element ? event.target.closest("a") : null;
  if (!link?.href || !/^https?:$/.test(link.protocol)) return;
  const signup = link.pathname === "/register";
  const tool = signup ? calculatorSource(link.search) : undefined;
  if (tool && link.hasAttribute("data-calculator-result"))
    trackVisit("calculator_cta_click", {
      tool,
      ...(isTimewrenHost(location.hostname) ? {} : { step: "signup" }),
    });
  if (signup || link.hasAttribute("data-cta") || link.classList.contains("btn"))
    trackVisit("CTA Click");
  // Signup on the app host: carry over that statistics are allowed here.
  if (signup && isOwnAppHost(link.hostname) && analyticsAllowed()) {
    const target = new URL(link.href);
    target.searchParams.set(STATISTICS_PARAM, "1");
    if (landing) target.searchParams.set(LANDING_PARAM, landing);
    link.href = target.href;
  }
  if (signup) {
    const page = publicPath();
    // Kampagnemåling: hvilken landingsside (lp), hvilken CTA (location) og
    // hvilken trafikkilde (kilde) der blev klikket fra. Klik-id'er og
    // UTM-værdier bliver i URL'en og cookien, aldrig i eventet — kilde er
    // kun navnet på kilden.
    const lp = /^\/lp\/([^/?#]+)/.exec(page)?.[1] ?? page;
    trackVisit("cta_signup_click", {
      location: link.dataset.signupLocation ?? page,
      lp,
      kilde: signupTrafficSource(),
      ...(landing ? { landing } : {}),
      ...(link.dataset.signupPlan ? { plan: link.dataset.signupPlan } : {}),
    });
    if (marketingSite(location.hostname) && isTimewrenHost(location.hostname)) {
      rememberSignupSource({
        kilde: safeValue(link.dataset.signupLocation),
        plan: safeValue(link.dataset.signupPlan),
      });
    }
  }
  if (
    link.hostname === TIMEWREN_REPO_HOST &&
    TIMEWREN_REPO_PATH.test(link.pathname)
  )
    trackVisit("github_click", {
      location: link.dataset.githubLocation ?? publicPath(),
    });
  // TimeWren-guides: slug fra artiklen, placering fra linket (inline,
  // box-signup, box-selfhost). Se src/components/timewren-site/GuideParts.tsx.
  const guideSlug =
    link.closest<HTMLElement>("[data-guide-slug]")?.dataset.guideSlug;
  if (guideSlug && link.dataset.guideCta)
    trackVisit("guide_cta_click", {
      slug: guideSlug,
      placement: link.dataset.guideCta,
    });
  if (link.hostname === "apps.apple.com") trackVisit("app_store_click");
  if (link.hostname === "play.google.com") trackVisit("google_play_click");
  if (
    link.hasAttribute("download") ||
    /\/download\/?$|\.(apk|exe|msi|dmg|pkg|zip|pdf|deb|appimage|tar\.gz)$/i.test(
      link.pathname,
    )
  )
    trackVisit("download_click");
  if (link.origin !== location.origin && !isOwnAppHost(link.hostname))
    trackVisit("Outbound Link", { domain: link.hostname });
}

/**
 * Cloud-tragten efter signup (docs/telemetry.md, "Cloud-tragten"). Kun faste
 * tokens: plan, interval og antal dage, aldrig navne, mails, id'er eller
 * fritekst. Værdier uden for listerne droppes.
 */
export type CloudFunnelEvent =
  | "checkout_started"
  | "checkout_completed"
  | "trial_ending_seen"
  | "plan_changed"
  | "subscription_cancelled";

const FUNNEL_PLANS = new Set(["free", "privat", "solo", "team", "business"]);
const FUNNEL_INTERVALS = new Set(["month", "year"]);

export function funnelEventData(data: {
  plan?: string | null;
  interval?: string | null;
  days_left?: number | null;
}): Props {
  const out: Props = {};
  if (data.plan && FUNNEL_PLANS.has(data.plan)) out.plan = data.plan;
  if (data.interval && FUNNEL_INTERVALS.has(data.interval))
    out.interval = data.interval;
  if (
    typeof data.days_left === "number" &&
    Number.isInteger(data.days_left) &&
    data.days_left >= 0 &&
    data.days_left <= 366
  )
    out.days_left = data.days_left;
  return out;
}

/**
 * Et tragt-event fra appen (som trackSignup): fast sti, ingen tracker, intet
 * referrer og ingen cookies. Kun på brandets egen host (timewren.com), og
 * kun når statistik er tilladt.
 */
export function trackCloudFunnel(
  name: CloudFunnelEvent,
  data: Parameters<typeof funnelEventData>[0] = {},
) {
  if (typeof window === "undefined") return;
  const host = location.hostname.replace(/^app\./, "");
  const website = marketingSite(host);
  const script = process.env.NEXT_PUBLIC_UMAMI_SCRIPT_URL;
  if (!website || !script || !analyticsAllowed()) return;
  try {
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
          url: "/dashboard/settings/subscription",
          name,
          data: funnelEventData(data),
        },
      }),
    }).catch(() => {});
  } catch {
    /* Invalid optional collector. */
  }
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
  if (!website || !script || !analyticsAllowed()) return;
  try {
    const calculator =
      name === "signup_completed"
        ? calculatorSource(location.search)
        : undefined;
    // TimeWren: placement, plan and utm_* remembered from the marketing visit.
    const remembered =
      name === "signup_completed" && isTimewrenHost(host)
        ? readSignupSource()
        : {};
    const { kilde: placement, ...attribution } = remembered;
    // TimeTrack: the plan and the page's own ref from the signup link.
    const origin =
      name === "signup_completed" && !isTimewrenHost(host)
        ? signupOrigin(location.search)
        : {};
    const kilde = calculator ?? placement;
    const firstPage = isTimewrenHost(host)
      ? undefined
      : landingPath(new URLSearchParams(location.search).get(LANDING_PARAM));
    const page =
      name === "signup_completed" ? timewrenLandingSource(location) : undefined;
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
          data: {
            method,
            ...(kilde ? { kilde } : {}),
            ...(page ? { page } : {}),
            ...attribution,
            ...origin,
            ...(firstPage ? { landing: firstPage } : {}),
          },
        },
      }),
    }).catch(() => {});
  } catch {
    /* Invalid optional collector. */
  }
}
