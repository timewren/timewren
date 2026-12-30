/**
 * Removes personal data from error text before it reaches the console, the cron
 * run log or error reports. A failed Drizzle query is named
 * "Failed query: <sql>\nparams: <values>"; the values can be names, addresses,
 * notes or tokens. The SQL text and the database error code are kept, because
 * they are what is needed to find the fault.
 */

// Only at the start of a line, so an ordinary "Missing params: id" is kept.
const QUERY_PARAMS = /\s*(?:\n|\\n)params:[\s\S]*$/;
const EMAIL =
  /[^\s@"'<>(),;:=[\]{}]{1,64}@[\p{L}\p{N}.-]{1,190}\.\p{L}{2,24}/gu;
// Postgres repeats the rejected value: invalid input syntax for type uuid: "…"
const PG_REJECTED_VALUE =
  /(invalid input (?:syntax|value) for [^:]+: )"[^"]*"/g;

// Fields the database drivers put on an error that hold values from the row or
// the query, e.g. detail: "Key (email)=(…) already exists.". console.error
// prints every enumerable field.
const VALUE_FIELDS = [
  "detail",
  "where",
  "internal_query",
  "internalQuery",
  "params",
  "parameters",
  "args",
];

const MAX_DEPTH = 5;

export function redactText(text: string): string {
  return text
    .replace(QUERY_PARAMS, "")
    .replace(PG_REJECTED_VALUE, '$1"[value]"')
    .replace(EMAIL, "[email]");
}

/**
 * The error with clean message, stack and causes, and without the drivers'
 * value fields; of the extra fields only `code` is kept. Returns the same instance
 * when nothing had to be removed, so error reporting can still recognise it.
 */
export function redactError(error: unknown, depth = 0): unknown {
  if (typeof error === "string") return redactText(error);
  if (!(error instanceof Error)) return error;

  const message = redactText(error.message);
  const cause =
    error.cause === undefined || depth >= MAX_DEPTH
      ? undefined
      : redactError(error.cause, depth + 1);
  const hasValues = Object.keys(error).some((k) => VALUE_FIELDS.includes(k));
  if (!hasValues && message === error.message && cause === error.cause) {
    return error;
  }

  const clean = new Error(message, cause === undefined ? undefined : { cause });
  clean.name = error.name;
  // The stack starts with the message; the frames below it are kept.
  clean.stack = error.stack?.split(error.message).join(message);
  const code = (error as { code?: unknown }).code;
  return code === undefined ? clean : Object.assign(clean, { code });
}

/** Cleans every string in plain objects and arrays, e.g. cron run metadata. */
export function redactValue<T>(value: T): T {
  if (typeof value === "string") return redactText(value) as T;
  if (Array.isArray(value)) return value.map((v) => redactValue(v)) as T;
  if (value && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, redactValue(v)]),
    ) as T;
  }
  return value;
}
