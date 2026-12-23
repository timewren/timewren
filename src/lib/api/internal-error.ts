/**
 * Interne fejl i API-svar: database-, runtime- og netværksfejl må ikke ende i
 * svaret (SQL og værdier). Kalderen får en fast tekst med et kort fejl-id, og
 * samme id står på fejlrapporten og i serverloggen. Beskeder, som koden selv
 * har skrevet, ændres ikke.
 */
import * as Sentry from "@sentry/nextjs";
import { TECHNICAL_MESSAGE } from "@/lib/trpc/technical-message";
import { redactError, redactValue } from "@/lib/utils/redact-error";
import { scrubError } from "@/lib/utils/sentry";

const TECHNICAL_NAMES = new Set([
  "DrizzleError",
  "DrizzleQueryError",
  "PostgresError",
  "TypeError",
  "ReferenceError",
  "RangeError",
  "SyntaxError",
  "AggregateError",
]);

// SQLSTATE (23505), Node (ECONNREFUSED) og postgres-js (CONNECT_TIMEOUT)
const TECHNICAL_CODE = /^([0-9A-Z]{5}|E[A-Z]{3,}|CONNECT[A-Z_]+)$/;

export function isTechnicalError(error: unknown): error is Error {
  if (!(error instanceof Error)) return false;
  const e = error as Error & {
    code?: unknown;
    query?: unknown;
    $metadata?: unknown;
  };
  return (
    TECHNICAL_NAMES.has(error.constructor.name) ||
    TECHNICAL_NAMES.has(error.name) ||
    (typeof e.code === "string" && TECHNICAL_CODE.test(e.code)) ||
    e.query !== undefined ||
    e.$metadata !== undefined ||
    TECHNICAL_MESSAGE.test(error.message)
  );
}

/**
 * Sandt, når beskeden til brugeren er teknisk og skal skiftes ud: årsagens
 * egen tekst (som tRPC kopierer) eller rå database-/runtimetekst. En besked,
 * koden selv har skrevet, bliver stående, også når årsagen er teknisk.
 */
export function exposesTechnicalText(error: {
  message: string;
  cause?: unknown;
}): boolean {
  if (!isTechnicalError(error.cause)) return false;
  const { message } = error.cause;
  return (
    (message !== "" && error.message.includes(message)) ||
    TECHNICAL_MESSAGE.test(error.message)
  );
}

export function newErrorId(): string {
  return crypto.randomUUID().slice(0, 8);
}

/** Rapportér fejlen uden værdier og returnér id'et, svaret må nævne. */
export function reportInternalError(
  error: Error,
  context: {
    route: string;
    userId?: string;
    tags?: Record<string, string>;
    extra?: Record<string, unknown>;
    /** Når svaret allerede har fået et id, før fejlen rapporteres. */
    errorId?: string;
  },
): string {
  const errorId = context.errorId ?? newErrorId();
  const safe = redactError(scrubError(error));
  const cause = error.cause as { code?: unknown } | undefined;
  const dbCode = cause?.code ?? (error as { code?: unknown }).code;

  console.error(`[${context.route}] error ${errorId}:`, safe);
  Sentry.captureException(safe, {
    tags: {
      ...context.tags,
      route: context.route,
      error_id: errorId,
      ...(typeof dbCode === "string" ? { error_code: dbCode } : {}),
    },
    user: context.userId ? { id: context.userId } : undefined,
    extra: redactValue(context.extra),
  });
  return errorId;
}
