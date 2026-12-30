import type { Breadcrumb, Event, getClient, StackFrame } from "@sentry/nextjs";

// URL'er i fejlrapporter uden query-strenge og hemmelige stier.
//
// Fejlspor renser IP'er, cookies, auth-headere, mails, kortnumre og CPR, men
// fri tekst i `?q=`, `request.url` og `Referer` overlever, og det samme gør
// tokens i stien (portal- og delingslinks). dataCollection.urlQueryParams=false
// dækker heller ikke breadcrumbs og Referer. Derfor klipper appen selv, før
// noget sendes: query og fragment fjernes, og token-segmenter erstattes.

const FILTERED = "[Filtered]";

// Stier, hvor segmentet efter præfikset er en hemmelighed (adgangslink) eller
// noget, brugeren har skrevet (opslag i CVR-tjenesten, integrations/cvr.ts).
const TOKEN_PATH_PREFIXES = [
  "/portal/t/",
  "/portal/timeseddel/",
  "/r/",
  "/api/alunta/klippekort/",
  "/api/data-export/",
  "/api/auth/reset-password/",
  "/api/files/public/",
  "/v1/telefon/",
  "/v1/virksomhed/",
];

// Segmentet efter hvert præfiks, uanset hvor i stien det står: to links kan
// være sat sammen til ét.
const TOKEN_SEGMENT = new RegExp(
  `(${TOKEN_PATH_PREFIXES.join("|")})[^/]+`,
  "gi",
);

// Et segment, der ligner en nøgle: langt og tilfældigt (bogstaver og tal
// blandet). UUID'er er id'er, ikke hemmeligheder, og beholdes, så stien
// stadig kan genkendes.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Offentlige sider med årstal: ord med bindestreg og til sidst 20xx.
const SLUG_WITH_YEAR = /^(?:[a-z]+-)+20\d{2}$/;
function looksLikeSecret(segment: string): boolean {
  // Også når nøglen står midt i segmentet: efter "%2F" eller før et tegn, der
  // er kommet med ved kopiering.
  return (decoded(segment).match(/[A-Za-z0-9_.~-]{24,}/g) ?? []).some(
    (run) =>
      !UUID.test(run) &&
      !SLUG_WITH_YEAR.test(run) &&
      /[A-Za-z]/.test(run) &&
      (/[0-9]/.test(run) || run.split(".").some(isRandomLetters)),
  );
}

// En nøgle kan mangle tal. Så kendes den på store bogstaver uden et lille
// efter sig; det har camelCase-navne og titler ikke.
function isRandomLetters(text: string): boolean {
  return text.length >= 24 && /[a-z]/.test(text) && /[A-Z](?![a-z])/.test(text);
}

/** Segmentet uden procentkodning, også når det er kodet flere gange. */
function decoded(segment: string): string {
  let text = segment;
  for (let i = 0; i < 3 && text.includes("%"); i++) {
    text = text.replace(/%([0-7][0-9a-f])/gi, (_match, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    );
  }
  return text;
}

function scrubPath(path: string): string {
  return path
    .replace(TOKEN_SEGMENT, `$1${FILTERED}`)
    .split("/")
    .map((segment) => (looksLikeSecret(segment) ? FILTERED : segment))
    .join("/");
}

/**
 * En URL (absolut eller relativ) uden query, fragment og token-segmenter.
 * Anden tekst renses for URL'er inde i teksten (scrubUrlsInText).
 */
export function scrubUrl(value: string): string {
  const cut = value.search(/[?#]/);
  const base = cut === -1 ? value : value.slice(0, cut);
  const suffix = cut === -1 ? "" : `?${FILTERED}`;
  // Absolut ("https://vært") eller protokol-relativ ("//vært").
  const scheme = base.match(/^(?:[a-z][a-z0-9+.-]*:)?\/\/[^/]*/i);
  if (scheme) {
    return `${scheme[0]}${scrubPath(base.slice(scheme[0].length))}${suffix}`;
  }
  // Rod-relativ ("/sti") eller med punktsegmenter ("./sti", "../sti").
  if (/^\.{0,2}\//.test(base)) return `${scrubPath(base)}${suffix}`;
  // Transaktionsnavne som "GET /portal/t/abc?x=1".
  const method = base.match(/^[A-Z]+ (?=\.{0,2}\/)/);
  if (method) {
    return `${method[0]}${scrubPath(base.slice(method[0].length))}${suffix}`;
  }
  // Ikke en URL i sig selv, men der kan stå en inde i teksten.
  return scrubUrlsInText(value);
}

// Absolutte, protokol-relative og relative URL'er i fri tekst ("GET
// /portal/t/abc?q=x", "[/r/abc]", "//vært/sti", "./sti", "../sti"). En sti
// skal stå først eller efter et tegn, der ikke kan indgå i et ord eller en
// sti, så "a/b" og "1/2" ikke rammes. En IPv6-vært i klammer hører med til
// URL'en ("https://[::1]:8443/sti"). Selve stien stopper ved mellemrum,
// citationstegn og slutparentes eller -klamme; en query eller et fragment
// løber til næste mellemrum eller dobbelte citationstegn, så parenteser og
// apostroffer i søgeteksten ikke slipper noget igennem.
// En sti, der allerede er renset, tages med hel, så den kan renses igen.
// Ingen lookbehind: ældre Safari kan ikke parse det, og filen kører i browseren.
const URL_IN_TEXT =
  /(^|[^\w/.~-])((?:(?:[a-z][a-z0-9+.-]*:)?\/\/(?:\[[^\s\]/]*\])?|\.{0,2}\/)(?:\[Filtered\]|[^\s"'<>?#)\]])*(?:[?#][^\s"<>]*)?)/gi;

/** Alle URL'er og stier i en fri tekst (fx en fejlbesked med en URL i). */
export function scrubUrlsInText(text: string): string {
  return text.replace(
    URL_IN_TEXT,
    (_match, lead: string, url: string) => `${lead}${scrubUrl(url)}`,
  );
}

// Next-Router-State-Tree bærer de dynamiske segmentværdier fra den side,
// klienten navigerer fra (fx portal-tokenet i /portal/t/[token]). Headeren
// er kun med i dataCollection, så sentry-filter.ts kan droppe ødelagte
// RSC-kald; den fjernes her, efter filteret, så den aldrig sendes.
const DROPPED_HEADERS = new Set(["next-router-state-tree"]);

function scrubHeaders(headers: Record<string, string> | undefined) {
  if (!headers) return headers;
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (DROPPED_HEADERS.has(key.toLowerCase())) continue;
    out[key] =
      key.toLowerCase() === "referer" && typeof value === "string"
        ? scrubUrl(value)
        : value;
  }
  return out;
}

const URL_DATA_KEYS = ["url", "from", "to"] as const;

/** beforeBreadcrumb: navigation-, fetch- og xhr-URL'er klippes. */
export function scrubBreadcrumb(breadcrumb: Breadcrumb): Breadcrumb {
  const data = breadcrumb.data ? { ...breadcrumb.data } : undefined;
  if (data) {
    for (const key of URL_DATA_KEYS) {
      if (typeof data[key] === "string") data[key] = scrubUrl(data[key]);
    }
  }
  return {
    ...breadcrumb,
    ...(data ? { data } : {}),
    ...(typeof breadcrumb.message === "string"
      ? { message: scrubUrlsInText(breadcrumb.message) }
      : {}),
  };
}

// Appens egne filer. Navnet er en lang hash, som kildekortet slås op med.
const OWN_CODE_FILE = /\/[._]next\/(?:static|server)\/[^?#]*\.[cm]?js$/;

/** En fejl uden stak får sidens egen adresse som ramme. */
function scrubFrame(frame: StackFrame): StackFrame {
  const next = { ...frame };
  for (const key of ["filename", "abs_path"] as const) {
    const file = next[key];
    if (file && !OWN_CODE_FILE.test(file)) next[key] = scrubUrl(file);
  }
  return next;
}

/** Alle tekster i et felt, også inde i objekter og lister. */
function scrubStrings<T>(value: T): T {
  if (typeof value === "string") return scrubUrl(value) as T;
  if (Array.isArray(value)) return value.map(scrubStrings) as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, scrubStrings(item)]),
    ) as T;
  }
  return value;
}

/**
 * beforeSend: request-URL, query, Referer, transaction, breadcrumbs, stak og
 * de felter, SDK'et selv lægger på (fx contexts.nextjs.request_path).
 */
export function scrubEventUrls<T extends Event>(event: T): T {
  const next: T = { ...event };
  if (event.request) {
    const { query_string: _query, ...request } = event.request;
    next.request = {
      ...request,
      ...(typeof request.url === "string"
        ? { url: scrubUrl(request.url) }
        : {}),
      ...(request.headers ? { headers: scrubHeaders(request.headers) } : {}),
    };
  }
  if (typeof event.transaction === "string") {
    next.transaction = scrubUrl(event.transaction);
  }
  if (event.breadcrumbs) {
    next.breadcrumbs = event.breadcrumbs.map(scrubBreadcrumb);
  }
  if (typeof event.message === "string") {
    next.message = scrubUrlsInText(event.message);
  }
  if (event.exception?.values) {
    next.exception = {
      ...event.exception,
      values: event.exception.values.map((value) => ({
        ...value,
        ...(typeof value.value === "string"
          ? { value: scrubUrlsInText(value.value) }
          : {}),
        ...(value.stacktrace?.frames
          ? {
              stacktrace: {
                ...value.stacktrace,
                frames: value.stacktrace.frames.map(scrubFrame),
              },
            }
          : {}),
      })),
    };
  }
  if (event.contexts) next.contexts = scrubStrings(event.contexts);
  if (event.extra) next.extra = scrubStrings(event.extra);
  if (event.tags) next.tags = scrubStrings(event.tags);
  return next;
}

/**
 * Sidste led før afsendelse, for alle typer hændelser, også dem der ikke går
 * gennem `beforeSend`.
 */
export function scrubBeforeSending(client: ReturnType<typeof getClient>): void {
  client?.on("beforeSendEvent", (event) => {
    Object.assign(event, scrubEventUrls(event));
  });
}
