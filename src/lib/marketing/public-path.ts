import { READABLE_PATH } from "@/lib/google-ads-page";

/** Set on the 404 page, which also answers mistyped private links. */
export const NOT_FOUND_ATTRIBUTE = "data-not-found";

/** Sent instead of the address of a page that is not public. */
export const UNKNOWN_PATH = "/404";

/**
 * The current path as it may be sent to page statistics. A mistyped personal
 * link also ends on the public 404 page, so that page and any path that is not
 * made of plain words are sent as one fixed name.
 */
export function publicPath(): string {
  const { pathname } = window.location;
  if (document.querySelector(`[${NOT_FOUND_ATTRIBUTE}]`)) return UNKNOWN_PATH;
  return READABLE_PATH.test(pathname) ? pathname : UNKNOWN_PATH;
}
