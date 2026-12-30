const NUMBER_LIKE = /^[+-]?[\d\s.,()/-]+$/;

/**
 * Phone numbers and formatted amounts, e.g. "+45 12 34 56 78" or "-1.250,00".
 * The digit check is separate so the regex stays linear on long input.
 */
function isNumberLike(value: string): boolean {
  const text = value.trimStart();
  return NUMBER_LIKE.test(text) && /\d/.test(text);
}

/**
 * Neutralize spreadsheet formulas without changing ordinary text. A text that already has
 * apostrophes in front of a formula gets one more, so an import can remove exactly the one
 * from here. Use it once for each value; escapeCsv does it already.
 */
export function sanitizeForSpreadsheet(value: string): string {
  const text = value.replace(/^'+/, "");
  if (isNumberLike(text)) return value;
  return /^[=+\-@\t\r]/.test(text) || /^\s+[=+\-@]/.test(text)
    ? `'${value}`
    : value;
}

/** The text as it was before sanitizeForSpreadsheet put an apostrophe in front of it. */
export function restoreFromSpreadsheet(value: string): string {
  const text = value.slice(1);
  return value.startsWith("'") && sanitizeForSpreadsheet(text) === value
    ? text
    : value;
}

export function escapeCsv(
  value: string | number | null | undefined,
  options: {
    delimiter?: string;
    quoteComma?: boolean;
    alwaysQuote?: boolean;
    /** Only set for values already formatted as numbers by the caller. */
    numeric?: boolean;
  } = {},
): string {
  const raw = value == null ? "" : String(value);
  const text =
    typeof value === "number" || options.numeric
      ? raw
      : sanitizeForSpreadsheet(raw);
  if (
    options.alwaysQuote ||
    text.includes(options.delimiter ?? ";") ||
    (options.quoteComma && text.includes(",")) ||
    /["\r\n]/.test(text)
  ) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}
