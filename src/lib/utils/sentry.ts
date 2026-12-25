import * as Sentry from "@sentry/nextjs";
import { redactError, redactText, redactValue } from "./redact-error";

/**
 * Capture an exception to Sentry with route context.
 * Use in API routes, webhooks, and cron jobs.
 */
export function captureRouteError(
  error: unknown,
  context: {
    route: string;
    type?: "webhook" | "cron" | "api";
    userId?: string;
    extra?: Record<string, unknown>;
    /** Groups by this instead of the stack trace. Never an id or user text. */
    fingerprint?: string[];
  },
) {
  Sentry.captureException(redactError(error), {
    tags: {
      source: context.type || "api",
      route: context.route,
    },
    user: context.userId ? { id: context.userId } : undefined,
    extra: redactValue(context.extra),
    ...(context.fingerprint && { fingerprint: context.fingerprint }),
  });
}

// Drizzle's "Failed query: …\nparams: <values>" carries the bound values,
// typically a user id or the user's own text.
const QUERY_PARAMS = /\nparams: [\s\S]*$/;
// Postgres quotes the rejected input: `invalid input syntax for type uuid: "…"`.
const QUOTED_VALUE = /: "[\s\S]*"$/;
// …and mid-text: `value "…" is out of range for type integer`.
const OUT_OF_RANGE = /\bvalue "[\s\S]*" is out of range/;
const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.\p{L}{2,}/gu;

/** An error text without query values, quoted input and e-mail addresses. */
function scrubErrorText(text: string): string {
  return text
    .replace(QUERY_PARAMS, "")
    .replace(QUOTED_VALUE, ': "[Filtered]"')
    .replace(OUT_OF_RANGE, 'value "[Filtered]" is out of range')
    .replace(EMAIL, "[email]");
}

/**
 * A copy of an error that is safe to send: cleaned message, the stack frames
 * without the original message, and a cleaned cause. A SyntaxError quotes the
 * text it could not parse (a request body), so its message is dropped.
 */
export function scrubError(error: unknown, depth = 0): Error {
  if (!(error instanceof Error)) return new Error(cronErrorText(error));
  const message =
    error instanceof SyntaxError
      ? "Invalid syntax (text removed)"
      : scrubErrorText(error.message);
  const cause =
    error.cause instanceof Error && depth < 3
      ? scrubError(error.cause, depth + 1)
      : undefined;
  const clean = new Error(message, cause ? { cause } : undefined);
  clean.name = error.name;
  const at = error.stack?.indexOf(error.message) ?? -1;
  const frames =
    at === -1
      ? []
      : (error.stack ?? "")
          .slice(at + error.message.length)
          .split("\n")
          .filter((line) => /^\s+at /.test(line));
  clean.stack = [`${error.name}: ${message}`, ...frames].join("\n");
  // The database or Node error code holds no values and names the fault.
  const { code } = error as { code?: unknown };
  return code === undefined ? clean : Object.assign(clean, { code });
}

// Matched by name, not instanceof: Turbopack can duplicate classes across
// server chunks.
const EXPECTED_CAUSES = new Set([
  "IntegrationAuthError",
  "RateLimitError",
  "SyncRejection",
]);

/**
 * Report a server error that a route turned into a response. Expected client
 * errors (a TRPCError other than INTERNAL_SERVER_ERROR/TIMEOUT) are not
 * reported.
 */
export function captureUnexpectedError(
  error: unknown,
  context: Parameters<typeof captureRouteError>[1],
) {
  let unexpected = error;
  if (error instanceof Error && error.name === "TRPCError") {
    const { code } = error as Error & { code?: string };
    if (code !== "INTERNAL_SERVER_ERROR" && code !== "TIMEOUT") return;
    unexpected = error.cause ?? error;
  }
  if (unexpected instanceof Error && EXPECTED_CAUSES.has(unexpected.name)) {
    return;
  }
  captureRouteError(scrubError(unexpected), context);
}

/**
 * The text of a cron failure without Drizzle's bound query values (Sentry
 * TIMETRACK-22/-23), rejected database values and e-mail addresses.
 */
export function cronErrorText(error: unknown): string {
  const message =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "Unknown error";
  return scrubErrorText(redactText(message));
}

/**
 * One failed item of a cron run. The id (user, package, export …) is kept
 * apart from the text, so the text is the same for every item and never has
 * to be parsed for ids. Stored as is in the run log (cron_job_logs.metadata).
 */
export interface CronFailure {
  id?: string;
  error: string;
}

/** `label` names the step when one job has several (e.g. "Sletning af eksport"). */
export function cronFailure(
  id: string | undefined,
  error: unknown,
  label?: string,
): CronFailure {
  const text = cronErrorText(error);
  return {
    ...(id ? { id } : {}),
    error: label ? `${label}: ${text}` : text,
  };
}

/**
 * Report the per-item failures of a cron run as one error. The message holds
 * the distinct failure texts, never the ids, so the issue groups across runs;
 * the count goes in a tag. The ids stay in the cron run log.
 */
export function captureCronErrors(
  failures: readonly CronFailure[],
  route: string,
) {
  if (failures.length === 0) return;
  const distinct = [...new Set(failures.map((f) => f.error))];
  Sentry.captureException(new Error(distinct.join("; ")), {
    tags: { source: "cron", route, "cron.failed": String(failures.length) },
  });
}

type ServerMessageOptions = Pick<
  Sentry.Event,
  "level" | "tags" | "fingerprint" | "user" | "extra"
>;

/**
 * Send en driftsbesked (ikke en fejl) til Sentry fra serveren.
 *
 * Brug denne i stedet for Sentry.captureMessage på serveren: Next-SDK'et
 * hænger en syntetisk stacktrace på beskeden, og så navngiver Sentry issuet
 * efter den minificerede funktion i øverste frame ("C" i TIMETRACK-1W/1Z).
 * captureEvent sender beskeden uden stacktrace, så titlen er selve teksten.
 */
export function captureServerMessage(
  message: string,
  options: ServerMessageOptions = {},
) {
  Sentry.captureEvent({ ...options, message, level: options.level ?? "info" });
}
