/**
 * What an accounting system says went wrong. The outer message is often only
 * "Validation failed", and the reason lies in nested lists: e-conomic has
 * `errors.date.errors[].errorMessage`, Dinero a text per field in
 * `validationErrors`, ASP.NET lists of texts in `ModelState`.
 */
export interface ProviderError {
  /** The innermost texts, else the outer one; empty for an unknown answer. */
  texts: string[];
  codes: string[];
}

const TEXT_KEYS = ["errorMessage", "message", "error"];
const ERROR_LISTS = /^(errors?|validationErrors|modelState)$/i;
/** Fields that explain an error, or repeat what was sent; never its text. */
const DETAILS =
  /^(value|inputValue|property(Name)?|field|developerHint|logId|(error)?code|arrayIndex)$/i;
const MAX_TEXTS = 3;
const MAX_LENGTH = 300;

export function readProviderError(body: unknown): ProviderError {
  const texts = new Set<string>();
  const codes = new Set<string>();

  /** Answers whether a text was found; `listed` is inside a list of errors. */
  const visit = (node: unknown, listed: boolean): boolean => {
    if (typeof node === "string") {
      if (!listed || !node.trim()) return false;
      texts.add(node.trim());
      return true;
    }
    if (Array.isArray(node)) {
      return node.map((child) => visit(child, listed)).some(Boolean);
    }
    if (!node || typeof node !== "object") return false;

    const entries = Object.entries(node);
    const own = TEXT_KEYS.map(
      (wanted) =>
        entries.find(
          ([key, value]) =>
            key.toLowerCase() === wanted.toLowerCase() &&
            typeof value === "string" &&
            value.trim(),
        )?.[1] as string | undefined,
    ).find(Boolean);
    let deeper = false;
    for (const [key, child] of entries) {
      if (/^(error)?code$/i.test(key) && child !== null) {
        codes.add(String(child));
      }
      const nested = typeof child === "object" && child !== null;
      const visits = nested
        ? ERROR_LISTS.test(key) || (listed && !DETAILS.test(key))
        : listed && !own && !DETAILS.test(key);
      if (visits) deeper = visit(child, true) || deeper;
    }
    if (!deeper && own) texts.add(own.trim());
    return deeper || !!own;
  };

  visit(body, false);
  return { texts: [...texts], codes: [...codes] };
}

/**
 * Whether the accounting system itself wrote this error: Billy, Dinero and
 * e-conomic answer with an error code or `errorMessage`. A gateway in front of
 * them answers with a web page, nothing, or JSON with only a `message`.
 */
export function isProviderRefusal(body: unknown): boolean {
  if (!body || typeof body !== "object") return false;
  return Object.entries(body).some(
    ([key, value]) =>
      /^(code|errorCode|errorMessage)$/i.test(key) &&
      (typeof value === "number" ||
        (typeof value === "string" && value.trim() !== "")),
  );
}

/** The texts as one short message without the credentials we sent. */
export function providerErrorText(
  { texts }: ProviderError,
  headers: HeadersInit | undefined,
): string {
  let text = texts.slice(0, MAX_TEXTS).join("; ");
  new Headers(headers).forEach((value, name) => {
    const secret = value.replace(/^Bearer /, "");
    if (secret && /authorization|token|key/i.test(name)) {
      text = text.replaceAll(secret, "***");
    }
  });
  return text.length > MAX_LENGTH ? `${text.slice(0, MAX_LENGTH - 1)}…` : text;
}
