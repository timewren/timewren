// Requests Next.js would crash on, answered with 400 in the middleware before
// they reach the page renderer.
//
// TimeTrack has no server actions (no "use server" anywhere in src), so a POST
// to a page with a Next-Action header is always a bot or a tab from an old
// build. Next tries to run the unknown action and fails with "The router
// state header was sent but could not be parsed." (Sentry TIMETRACK-1S on
// POST /_not-found/page) or "Expected RSC response, got text/plain"
// (TIMETRACK-2H on the static TimeWren site). The same parse error comes from
// a broken Next-Router-State-Tree header on any request. Both are client
// errors, so they get a 400 and never reach error tracking.
//
// A URL-encoded form POST to a page is the same: Next takes it for a possible
// server action, and with "RSC: 1" it fails with "Expected RSC response, got
// text/html" (#1441). Next hides the RSC header from middleware, so the rule
// covers every such POST. Our own forms post to /api, where the middleware
// only runs for requests that also have an RSC header (see its matcher).
// Multipart is let through: the PWA share target posts it to a page.
//
// Starting to use server actions means removing the two POST rules.

const ROUTER_STATE_HEADER = "next-router-state-tree";
const ACTION_HEADER = "next-action";
const FORM_CONTENT_TYPE = "application/x-www-form-urlencoded";
// Next's own limit (parse-and-validate-flight-router-state.js).
const MAX_ROUTER_STATE_LENGTH = 20 * 2000;
const MAX_DEPTH = 64;

// A mirror of Next 16's flightRouterStateSchema (server/app-render/types.js,
// superstruct). Tuples are exact: missing optional slots are fine, extra
// slots are not. next-request-guard.test.ts checks this against Next's own
// parser, so a Next upgrade that changes the schema fails the test.
const DYNAMIC_PARAM_TYPES = new Set([
  "c",
  "ci(..)(..)",
  "ci(.)",
  "ci(..)",
  "ci(...)",
  "oc",
  "d",
  "di(..)(..)",
  "di(.)",
  "di(..)",
  "di(...)",
]);
const REFRESH_MARKERS = new Set([
  "refetch",
  "inside-shared-layout",
  "metadata-only",
]);

const isString = (value: unknown) => typeof value === "string";

function isStringArray(value: unknown): boolean {
  return Array.isArray(value) && value.every(isString);
}

// [paramName, cacheKey, type, staticSiblings | null]
function isSegment(value: unknown): boolean {
  if (typeof value === "string") return true;
  return (
    Array.isArray(value) &&
    value.length === 4 &&
    isString(value[0]) &&
    isString(value[1]) &&
    DYNAMIC_PARAM_TYPES.has(value[2]) &&
    (value[3] === null || isStringArray(value[3]))
  );
}

function isOptionalNullable(
  value: unknown,
  check: (value: unknown) => boolean,
): boolean {
  return value === undefined || value === null || check(value);
}

/** [segment, {children}, [url, refresh]?, marker?, number?, string?] */
function isRouterState(value: unknown, depth = 0): boolean {
  if (depth > MAX_DEPTH) return false;
  if (!Array.isArray(value) || value.length < 2 || value.length > 6) {
    return false;
  }
  const [segment, children, url, marker, flags, extra] = value;
  if (!isSegment(segment)) return false;
  // superstruct's record() accepts any non-null object, arrays included.
  if (!children || typeof children !== "object") return false;
  if (
    !isOptionalNullable(
      url,
      (v) => Array.isArray(v) && v.length === 2 && v.every(isString),
    ) ||
    !isOptionalNullable(marker, (v) => REFRESH_MARKERS.has(v as string)) ||
    !isOptionalNullable(flags, (v) => typeof v === "number") ||
    !(extra === undefined || isString(extra))
  ) {
    return false;
  }
  return Object.values(children).every((child) =>
    isRouterState(child, depth + 1),
  );
}

/** True when Next would reject the header ("could not be parsed"/"too large"). */
export function isMalformedRouterStateHeader(value: string): boolean {
  if (value.length > MAX_ROUTER_STATE_LENGTH) return true;
  try {
    return !isRouterState(JSON.parse(decodeURIComponent(value)));
  } catch {
    return true;
  }
}

/**
 * Why the request must be rejected with 400, or null when it is fine.
 * Only looks at the method and three headers, never at the body.
 */
export function unsupportedNextRequest(req: {
  method: string;
  headers: Headers;
}): "server-action" | "form-post" | "router-state" | null {
  if (req.method === "POST" && req.headers.has(ACTION_HEADER)) {
    return "server-action";
  }
  const contentType = req.headers.get("content-type")?.toLowerCase();
  if (req.method === "POST" && contentType?.startsWith(FORM_CONTENT_TYPE)) {
    return "form-post";
  }
  const routerState = req.headers.get(ROUTER_STATE_HEADER);
  if (routerState !== null && isMalformedRouterStateHeader(routerState)) {
    return "router-state";
  }
  return null;
}
