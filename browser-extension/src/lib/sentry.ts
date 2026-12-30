import {
  addBreadcrumb,
  breadcrumbsIntegration,
  captureException,
  captureMessage,
  type Event,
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

const EMAIL =
  /[^\s@"'<>(),;:=[\]{}]{1,64}@[\p{L}\p{N}.-]{1,190}\.\p{L}{2,24}/gu;

/** Replaces e-mail addresses in every text in a value. */
function withoutEmails<T>(value: T): T | undefined {
  if (value === undefined) return undefined;
  try {
    return JSON.parse(
      JSON.stringify(value, (_key, part) =>
        typeof part === "string" ? part.replace(EMAIL, "[email]") : part,
      ),
    ) as T;
  } catch {
    // A value that cannot be read is left out; the report is still sent.
    return undefined;
  }
}

/**
 * Reports carry an internal id only. An API error is sent as procedure, kind
 * and status (tags) without its text.
 */
export const withoutPersonalData = () => ({
  name: "WithoutPersonalData",
  processEvent<T extends Event>(event: T): T {
    if (event.user) {
      const { id } = event.user;
      event.user = id === undefined ? undefined : { id };
    }
    event.message = withoutEmails(event.message);
    // The SDK's copy of a rejected value that is not an error.
    delete event.extra?.__serialized__;
    event.extra = withoutEmails(event.extra);
    event.tags = withoutEmails(event.tags);
    event.breadcrumbs = withoutEmails(event.breadcrumbs);
    for (const exception of event.exception?.values ?? []) {
      if (exception.type === "ApiError") exception.value = "API error";
      else exception.value = withoutEmails(exception.value);
    }
    return event;
  },
});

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
    // Replaces the default of the same name: no clicks or keys. Console lines
    // are left out below.
    integrations: [
      breadcrumbsIntegration({ dom: false }),
      withoutPersonalData(),
    ],
    beforeBreadcrumb(breadcrumb) {
      if (breadcrumb.category === "console") return null;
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
