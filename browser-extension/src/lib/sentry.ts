import {
  addBreadcrumb,
  captureException,
  captureMessage,
  init,
} from "@sentry/browser";
import { BRAND } from "../brand";
import { apiBrand, resolveApiUrl } from "../config";
import { isExpectedPrepaidError, transportFailure } from "./api-error";

const DSN = import.meta.env.VITE_SENTRY_DSN as string | undefined;

let initialized = false;

/**
 * The extension token travels in the Authorization header (#1303), but GET
 * tRPC requests still put their input in the `input` query param. Redact that
 * param from any URL Sentry would otherwise capture (fetch breadcrumbs,
 * request URLs), so neither input nor a token from an older build reaches
 * Sentry's infrastructure.
 */
function scrubUrl(url: unknown): string | undefined {
  if (typeof url !== "string") return undefined;
  try {
    const u = new URL(url);
    if (u.searchParams.has("input")) {
      u.searchParams.set("input", "[redacted]");
      return u.toString();
    }
    return url;
  } catch {
    return url;
  }
}

const IS_FIREFOX = import.meta.env.MODE === "firefox";

/**
 * Firefox: fejlrapporter er en valgfri datatype (technicalAndInteraction i
 * manifestets data_collection_permissions). De sendes kun, hvis brugeren har
 * givet lov. Ældre Firefox uden den API sender intet.
 */
async function mayReportErrors(): Promise<boolean> {
  if (!IS_FIREFOX) return true;
  try {
    return await chrome.permissions.contains({
      data_collection: ["technicalAndInteraction"],
    } as chrome.permissions.Permissions);
  } catch {
    return false;
  }
}

/** Kun fejl: ingen tracing, ingen ydelsesmålinger. */
export function initSentry(context: "popup" | "newtab" | "background") {
  if (initialized || !DSN) return;
  initialized = true;
  void mayReportErrors().then((allowed) => {
    if (allowed) startSentry(context);
  });
}

function startSentry(context: "popup" | "newtab" | "background") {
  init({
    dsn: DSN,
    environment: import.meta.env.MODE,
    release: `${BRAND.packagePrefix}@${chrome.runtime.getManifest().version}`,
    beforeBreadcrumb(breadcrumb) {
      if (
        (breadcrumb.category === "fetch" || breadcrumb.category === "xhr") &&
        breadcrumb.data?.url
      ) {
        const scrubbed = scrubUrl(breadcrumb.data.url);
        if (scrubbed) breadcrumb.data.url = scrubbed;
      }
      return breadcrumb;
    },
    async beforeSend(event, hint) {
      // Also cover unhandled rejections outside the tRPC client.
      if (
        transportFailure(hint.originalException) ||
        isExpectedPrepaidError(hint.originalException)
      ) {
        return null;
      }
      event.tags = { ...event.tags, extensionContext: context };
      if (!event.tags.brand) {
        try {
          event.tags.brand = apiBrand(await resolveApiUrl());
        } catch {
          // Keep the event unbranded if storage or server permission is unavailable.
        }
      }
      const url = event.request?.url;
      if (url) {
        const scrubbed = scrubUrl(url);
        if (scrubbed && event.request) event.request.url = scrubbed;
      }
      return event;
    },
  });
}

export const Sentry = { addBreadcrumb, captureException, captureMessage };
