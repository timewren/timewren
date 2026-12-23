import type { Event, EventHint } from "@sentry/nextjs";
import { getBrandId, getHostBrandId } from "@/lib/brand-id";
import { getBrandConfigsSafe, normalizeHost } from "@/lib/brands/registry";
import { isNetworkError } from "@/lib/offline/queue";
import { redactText } from "./redact-error";

const MALFORMED_ROUTER_STATE_MESSAGE =
  "The router state header was sent but could not be parsed.";

type HeaderBag =
  | Headers
  | Record<string, unknown>
  | Array<[string, unknown]>
  | undefined;

function headerValue(headers: HeaderBag, name: string): string | undefined {
  if (!headers) {
    return undefined;
  }

  if (typeof Headers !== "undefined" && headers instanceof Headers) {
    return headers.get(name) ?? undefined;
  }

  const lowerName = name.toLowerCase();

  if (Array.isArray(headers)) {
    const match = headers.find(([key]) => key.toLowerCase() === lowerName);
    return match ? String(match[1]) : undefined;
  }

  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lowerName) {
      return value == null ? undefined : String(value);
    }
  }

  return undefined;
}

function normalizeHostname(value: string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }

  const trimmed = value.trim().toLowerCase();

  if (trimmed.startsWith("[")) {
    const bracketEnd = trimmed.indexOf("]");
    return bracketEnd === -1 ? trimmed : trimmed.slice(1, bracketEnd);
  }

  return trimmed;
}

function hostnameFromUrl(value: string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }

  try {
    return normalizeHostname(new URL(value).hostname);
  } catch {
    return undefined;
  }
}

function hostnameFromHostHeader(value: string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }

  const trimmed = value.trim().toLowerCase();

  if (trimmed.startsWith("[")) {
    const bracketEnd = trimmed.indexOf("]");
    return bracketEnd === -1 ? trimmed : trimmed.slice(1, bracketEnd);
  }

  return trimmed.split(":")[0];
}

function decodeHeader(value: string | undefined): string | undefined {
  if (!value) {
    return value;
  }

  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function hasMalformedRouterStateError(event: Event): boolean {
  return (event.exception?.values ?? []).some((exception) =>
    String(exception.value ?? "").includes(MALFORMED_ROUTER_STATE_MESSAGE),
  );
}

function isLoopbackIpv4(hostname: string): boolean {
  const octets = hostname.split(".");

  return (
    octets.length === 4 &&
    octets.every((octet) => /^\d{1,3}$/.test(octet) && Number(octet) <= 255) &&
    Number(octets[0]) === 127
  );
}

function isLoopbackHost(hostname: string | undefined): boolean {
  if (!hostname) {
    return false;
  }

  const normalized = hostname.toLowerCase();

  return (
    normalized === "localhost" ||
    normalized === "::1" ||
    normalized === "0.0.0.0" ||
    isLoopbackIpv4(normalized)
  );
}

/** Resolve per event: both cloud brands share a process and a DSN. */
export function sentryBrand(event: Event, browserHost?: string) {
  const override = browserHost && getHostBrandId();
  if (override) return override;
  const host = normalizeHost(
    browserHost ??
      headerValue(event.request?.headers, "host") ??
      hostnameFromUrl(event.request?.url),
  );
  for (const brand of Object.values(getBrandConfigsSafe())) {
    if (brand.hosts.includes(host)) return brand.key;
  }
  return getBrandId();
}

export function shouldDropLocalhostEvent(event: Event): boolean {
  const headers = event.request?.headers as HeaderBag;
  const requestHost = hostnameFromUrl(event.request?.url);
  const headerHost = hostnameFromHostHeader(headerValue(headers, "host"));

  return isLoopbackHost(requestHost) || isLoopbackHost(headerHost);
}

export function shouldDropMalformedRouterStateEvent(event: Event): boolean {
  const headers = event.request?.headers as HeaderBag;
  const routerStateTree = decodeHeader(
    headerValue(headers, "next-router-state-tree"),
  );

  // Navigation/prefetch med et træ fra en ældre build (TIMETRACK-1S): Next
  // svarer 500, og klienten laver selv en fuld sideindlæsning af den nye
  // build. Fanen har intet at rette, og fanerne undgår det nu selv, når de
  // ved, at de er forældede (lib/pwa/stale-build.ts).
  if (
    event.request?.method === "GET" &&
    hasMalformedRouterStateError(event) &&
    headerValue(headers, "rsc") === "1"
  ) {
    return true;
  }

  return (
    event.request?.method === "POST" &&
    hasMalformedRouterStateError(event) &&
    headerValue(headers, "rsc") === "1" &&
    headerValue(headers, "next-action") === "x" &&
    routerStateTree === '[""]'
  );
}

// dataCollection.httpBodies styrer kun, om SDK'et selv læser bodies. En body,
// der allerede ligger på scopet (fx fra Pages-routerens request), sendes
// stadig, så serveren fjerner den her. Request-bodies kan rumme persondata.
export function withoutRequestBody<T extends Event>(event: T): T {
  if (event.request?.data === undefined) {
    return event;
  }

  const { data: _data, ...request } = event.request;
  return { ...event, request };
}

const REDACTED = "[redacted]";

/**
 * URL'er, hvor ældre klienter sender extension-tokenet i query-strengen:
 * `?input=` på tRPC-GET'er til `extension.*` og `?token=` på udvidelsens
 * shape-proxy. Parameteren erstattes, resten af URL'en bevares (#1303).
 */
export function redactExtensionTokenUrl(url: string): string {
  const query = url.indexOf("?");
  if (query === -1) return url;
  const path = url.slice(0, query);
  const param = /\/api\/trpc\/[^?]*\bextension\./.test(path)
    ? "input"
    : /\/api\/shapes\/ext\//.test(path)
      ? "token"
      : null;
  if (!param) return url;
  const hashAt = url.indexOf("#", query);
  const search = url.slice(query + 1, hashAt === -1 ? undefined : hashAt);
  const hash = hashAt === -1 ? "" : url.slice(hashAt);
  const params = new URLSearchParams(search);
  if (!params.has(param)) return url;
  params.set(param, REDACTED);
  return `${path}?${params.toString()}${hash}`;
}

type QueryString = NonNullable<Event["request"]>["query_string"];

/**
 * Sentrys `query_string` kan være en streng, et objekt eller en liste af
 * par. Alle tre former renses efter samme regel som URL'en (stien afgør
 * hvilken parameter). Uændret input gives tilbage som samme værdi.
 */
function redactQueryString(path: string, qs: QueryString): QueryString {
  if (!qs) return qs;
  if (typeof qs === "string") {
    return redactExtensionTokenUrl(`${path}?${qs}`).slice(path.length + 1);
  }
  const pairs: [string, string][] = Array.isArray(qs)
    ? qs.map(([k, v]) => [k, v])
    : Object.entries(qs);
  const search = new URLSearchParams(pairs).toString();
  const redacted = redactExtensionTokenUrl(`${path}?${search}`);
  if (redacted === `${path}?${search}`) return qs;
  const cleaned = new URLSearchParams(redacted.slice(path.length + 1));
  if (Array.isArray(qs)) return [...cleaned.entries()];
  return Object.fromEntries(cleaned.entries());
}

/**
 * Fjern extension-tokens fra eventets request-URL, query-streng og
 * breadcrumbs, også hvis `urlQueryParams: false` ikke når dem alle.
 */
export function withoutExtensionTokens<T extends Event>(event: T): T {
  let changed = false;
  let request = event.request;
  if (request?.url) {
    const url = redactExtensionTokenUrl(request.url);
    const queryString = redactQueryString(
      request.url.split("?")[0],
      request.query_string,
    );
    if (url !== request.url || queryString !== request.query_string) {
      request = { ...request, url, query_string: queryString };
      changed = true;
    }
  }
  const breadcrumbs = event.breadcrumbs?.map((crumb) => {
    const url = crumb.data?.url;
    if (typeof url !== "string") return crumb;
    const redacted = redactExtensionTokenUrl(url);
    if (redacted === url) return crumb;
    changed = true;
    return { ...crumb, data: { ...crumb.data, url: redacted } };
  });
  if (!changed) return event;
  return { ...event, request, breadcrumbs };
}

/** Removes query values and e-mail addresses from the text of an event. */
export function withRedactedText<T extends Event>(event: T): T {
  const clean = { ...event };
  if (event.message) clean.message = redactText(event.message);
  if (event.exception?.values) {
    clean.exception = {
      ...event.exception,
      values: event.exception.values.map((e) =>
        e.value ? { ...e, value: redactText(e.value) } : e,
      ),
    };
  }
  if (event.breadcrumbs) {
    clean.breadcrumbs = event.breadcrumbs.map((b) =>
      b.message ? { ...b, message: redactText(b.message) } : b,
    );
  }
  return clean;
}

// Scripts, TimeTrack ikke selv indlæser, men som browserudvidelser og
// oversættelsesværktøjer sprøjter ind (Sentry TIMETRACK-1V: Googles
// apis.google.com/js/client.js blokeret af CSP eller adblock). Begynder
// appen selv at bruge et af dem, skal det fjernes herfra.
const FOREIGN_SCRIPT_PATTERN = /https?:\/\/apis\.google\.com\/js\//;
const EXTENSION_SCHEME =
  /^(chrome|moz|safari|safari-web|ms-browser)-extension:/;
// Browserens maskering af en fejl i et script fra en anden origin uden CORS:
// ingen besked og ingen stack, kun sidens egen URL som ramme. Egne scripts
// maskeres aldrig, så der er intet at rette (Sentry TIMETRACK-24).
const OPAQUE_SCRIPT_ERROR = /^Script error\.?$/;
// Fejl fra browserudvidelsers runtime-API. TimeTracks side kalder aldrig
// selv runtime-API'et (Sentry TIMETRACK-25).
const EXTENSION_API_MESSAGE =
  /\bruntime\.(sendMessage|connect)\(|Extension context invalidated/;

function frameSource(
  filename: string | undefined,
  origin: string,
): "own" | "foreign" | "unknown" {
  if (!filename) return "unknown";
  if (EXTENSION_SCHEME.test(filename)) return "foreign";
  if (filename.startsWith("/") || filename.startsWith("app://")) return "own";
  try {
    return new URL(filename).origin === origin ? "own" : "foreign";
  } catch {
    // "<anonymous>", "[native code]" og lignende siger intet om kilden.
    return "unknown";
  }
}

/**
 * Fejl, som ikke kommer fra TimeTracks egen kode: enten et fremmed script,
 * der ikke kunne indlæses, eller en stack der kun ligger i
 * browserudvidelser og fremmede scripts. De kan ikke rettes her, så de
 * sendes ikke til Sentry.
 */
export function shouldDropThirdPartyScriptEvent(
  event: Event,
  origin: string,
): boolean {
  const exceptions = event.exception?.values ?? [];
  const texts = [event.message, ...exceptions.map((e) => e.value)];
  if (
    texts.some(
      (text) =>
        text &&
        (FOREIGN_SCRIPT_PATTERN.test(text) ||
          OPAQUE_SCRIPT_ERROR.test(text.trim())),
    )
  ) {
    return true;
  }

  const sources = exceptions.flatMap((e) =>
    (e.stacktrace?.frames ?? []).map((f) => frameSource(f.filename, origin)),
  );
  if (sources.includes("own")) return false;
  return (
    sources.includes("foreign") ||
    texts.some((text) => text && EXTENSION_API_MESSAGE.test(text))
  );
}

const UNHANDLED_REJECTION = "auto.browser.global_handlers.onunhandledrejection";

/**
 * Ufanget afvisning af et tRPC-kald (typisk `await x.mutateAsync()` uden
 * catch, hvor mutationens onError allerede viser fejlen for brugeren).
 * Har serveren svaret, er en 5xx allerede sendt til Sentry fra serveren med
 * fuld kontekst, og en 4xx er en forventet afvisning; en netværksfejl er
 * brugerens forbindelse (Sentry TIMETRACK-1T). tRPC-fejl uden svar fra
 * serveren (fx et svar der ikke kunne læses) sendes stadig.
 */
export function shouldDropUnhandledTrpcRejection(
  event: Event,
  hint: EventHint | undefined,
): boolean {
  const unhandled = (event.exception?.values ?? []).some(
    (e) => e.mechanism?.type === UNHANDLED_REJECTION,
  );
  const error = hint?.originalException;
  if (!unhandled || !(error instanceof Error)) return false;
  if (error.name !== "TRPCClientError") return false;
  const data = (error as { data?: { httpStatus?: number } | null }).data;
  return typeof data?.httpStatus === "number" || isNetworkError(error);
}

// Chrome afbryder en view transition, når fanen skjules midt i den
// (TIMETRACK-2E). React opdaterer DOM'en uden animation, så der er intet
// tabt; lib/view-transition-guard.ts fanger afvisningen, og filteret her er
// nettet for andre veje derud. Kun InvalidStateError med præcis disse
// tekster (de samme, som React selv ignorerer), ikke andre InvalidStateErrors.
const VIEW_TRANSITION_ABORT =
  /^(Transition was aborted because of invalid state(\. (Document hidden|Viewport size changed))?\.?|Skipped ViewTransition due to document being hidden|Skipped view transition due to viewport resize|View transition was skipped because document visibility state is hidden\.|Skipping view transition because (document visibility state has become hidden|viewport size changed)\.)$/;

export function shouldDropViewTransitionAbort(event: Event): boolean {
  return (event.exception?.values ?? []).some(
    (e) =>
      e.type === "InvalidStateError" &&
      VIEW_TRANSITION_ABORT.test(String(e.value ?? "").trim()),
  );
}

// Microsoft Outlooks link-scanner (Safe Links) åbner links fra mails i en
// headless browser og afviser et promise med denne streng fra sin egen
// automatisering. Den kommer aldrig fra en rigtig bruger (TIMETRACK-21).
const SAFE_LINKS_SCANNER =
  /Object Not Found Matching Id:\d+, MethodName:\w+, ParamCount:\d+/;

export function shouldDropLinkScannerEvent(event: Event): boolean {
  const exceptions = event.exception?.values ?? [];
  return [event.message, ...exceptions.map((e) => e.value)].some(
    (text) => !!text && SAFE_LINKS_SCANNER.test(text),
  );
}
