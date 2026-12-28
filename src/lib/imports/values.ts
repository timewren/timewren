/**
 * Reads dates, amounts and statuses from an imported file. Anything that can be read in more
 * than one way is null, so the row is reported instead of being saved with a guessed value.
 */
import type { Locale } from "@/i18n/config";
import { toLocalDateStr } from "@/lib/format";

/** Languages where a number date is not always written with the day first. */
const NOT_DAY_FIRST: readonly Locale[] = ["en", "ja", "ko", "zh-Hans"];

/** English and Danish names. Others are not guessed from their first letters. */
const MONTHS = [
  "january januar jan",
  "february februar feb",
  "march marts mar",
  "april apr",
  "may maj",
  "june juni jun",
  "july juli jul",
  "august aug",
  "september sept sep",
  "october oktober oct okt",
  "november nov",
  "december dec",
].map((names) => names.split(" "));

function utcDay(year: number, month: number, day: number): Date | null {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
    ? date
    : null;
}

/** "5 Nov 2026", "Nov 5, 2026" and "2026-Nov-05", also with an English weekday in front. */
function readNamedMonth(value: string): Date | null {
  const text = value.replace(/^(mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?,? /i, "");
  const dayFirst = /^(\d{1,2})\.?[ /-]([a-z]+)\.?,?[ /-](\d{4})$/i.exec(text);
  const monthFirst = /^([a-z]+)\.?[ /-](\d{1,2}),?[ /-](\d{4})$/i.exec(text);
  const yearFirst = /^(\d{4})[ /-]([a-z]+)\.?[ /-](\d{1,2})$/i.exec(text);
  const [day, name, year] = dayFirst
    ? [dayFirst[1], dayFirst[2], dayFirst[3]]
    : monthFirst
      ? [monthFirst[2], monthFirst[1], monthFirst[3]]
      : yearFirst
        ? [yearFirst[3], yearFirst[2], yearFirst[1]]
        : ["", "", ""];
  const month = MONTHS.findIndex((m) => m.includes(name.toLowerCase())) + 1;
  return month ? utcDay(Number(year), month, Number(day)) : null;
}

function readDay(value: string, locale: Locale): Date | null {
  const yearFirst = /^(\d{4})([-/.])(\d{1,2})\2(\d{1,2})$/.exec(value);
  if (yearFirst)
    return utcDay(
      Number(yearFirst[1]),
      Number(yearFirst[3]),
      Number(yearFirst[4]),
    );

  const parts = /^(\d{1,2})([-./])(\d{1,2})\2(\d{4})$/.exec(value);
  if (!parts) return readNamedMonth(value);
  const [first, second, year] = [parts[1], parts[3], parts[4]].map(Number);
  const dayFirst = utcDay(year, second, first);
  if (parts[2] === "." || (parts[2] === "-" && !NOT_DAY_FIRST.includes(locale)))
    return dayFirst;
  const monthFirst = utcDay(year, first, second);
  if (dayFirst && monthFirst && first !== second) return null;
  return dayFirst ?? monthFirst;
}

const CLOCK =
  /^(.+?)(?:T|,? )(\d{1,2}):(\d{2})(?::(\d{2})(?:[.,](\d{1,9}))?)?(?: ?([ap])m)?(?: ?(Z|UTC|GMT|(?:UTC|GMT)?[+-]\d{2}(?::?\d{2})?))?$/i;

/** The day in the text, and the exact moment when it also has a time with a zone. */
function readDate(
  text: string,
  locale: Locale,
): { day: Date; moment: Date | null } | null {
  if (text.length > 100) return null;
  const value = text.trim().replace(/\s+/g, " ");
  const clock = CLOCK.exec(value);
  const day = readDay(clock ? clock[1] : value, locale);
  if (!day || !clock) return day && { day, moment: null };

  const [, , hours, minutes, seconds = "0", fraction = "0", half, zone] = clock;
  let hour = Number(hours);
  if (half) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (half.toLowerCase() === "p" ? 12 : 0);
  }
  const time =
    ((hour * 60 + Number(minutes)) * 60 + Number(seconds)) * 1000 +
    Math.floor(Number(`0.${fraction}`) * 1000);
  if (Number(minutes) > 59 || Number(seconds) > 59 || time > 86_400_000)
    return null;
  // A time without a zone does not say which moment it is, so only the day is used
  if (!zone) return { day, moment: null };
  const offset = /([+-])(\d{2}):?(\d{2})?$/.exec(zone);
  const offsetMinutes = Number(offset?.[3] ?? 0);
  const ahead = offset
    ? (Number(offset[2]) * 60 + offsetMinutes) * (offset[1] === "-" ? -1 : 1)
    : 0;
  // Clocks are at most 12 hours behind UTC and 14 hours ahead of it
  if (offsetMinutes > 59 || ahead < -12 * 60 || ahead > 14 * 60) return null;
  return { day, moment: new Date(day.getTime() + time - ahead * 60_000) };
}

/**
 * 2026-11-05 (also 2026/11/5), 05.11.2026 and 5 Nov 2026 have one meaning. 05-11-2026 is day first,
 * except in the languages above. 05/11/2026 may come from an American program whatever the
 * language, so with a slash one of the two numbers must be above 12, or both the same.
 * A time may follow all of them. The year has four digits.
 */
export function parseImportDate(text: string, locale: Locale): Date | null {
  const date = readDate(text, locale);
  return date && (date.moment ?? date.day);
}

/** The same date as yyyy-MM-dd. A moment with a zone is the day it was where the code runs. */
export function parseImportDay(text: string, locale: Locale): string | null {
  const date = readDate(text, locale);
  if (!date) return null;
  return date.moment
    ? toLocalDateStr(date.moment)
    : date.day.toISOString().slice(0, 10);
}

/**
 * The number as the database takes it. "1000,00", "1.000,00" and "1,000.00" are the same amount;
 * "1.000" is null, because it is both one and one thousand.
 */
export function parseImportNumber(text: string): string | null {
  const value = text
    .trim()
    .replace("\u2212", "-")
    .replace(/^([-+]?)(?:kr\.?|DKK)\s?/i, "$1")
    .replace(/(?:kr\.?|DKK)$/i, "")
    .trimEnd()
    .replace(/(\d),-$/, "$1,00")
    .replace(/(\d)\.$/, "$1")
    .replace(/^\+(?=[\d.,])/, "")
    .replace(/^(-?)(?=[.,]\d)/, (sign) => `${sign}0`)
    .replace(/(?<=\d)\s(?=\d{3}(\D|$))/g, "");
  if (/^-?(0\d+|[1-9]\d{0,2})[.,]\d{3}$/.test(value)) return null;
  if (/^-?\d+([.,]\d+)?$/.test(value)) return value.replace(",", ".");
  if (/^-?\d{1,3}(\.\d{3})+,\d+$/.test(value))
    return value.replaceAll(".", "").replace(",", ".");
  if (/^-?\d{1,3}(,\d{3})+\.\d+$/.test(value)) return value.replaceAll(",", "");
  if (/^-?\d{1,3}((\.\d{3}){2,}|(,\d{3}){2,})$/.test(value))
    return value.replace(/[.,]/g, "");
  return null;
}

/**
 * Hours in one row, above 0. A time entry holds less than 1000 hours, so "1.250" can only be
 * 1.25 here, unlike an amount.
 */
export function parseImportHours(text: string): number | null {
  const value = text
    .trim()
    .replace(/(\d\s?)(?:h|hrs?|hours?|t|timer?|std|stunden?|horas?)\.?$/i, "$1")
    .trimEnd()
    .replace(/^(\d{1,3}[.,]\d{3})$/, (decimal) => `${decimal}0`);
  const hours = Number(parseImportNumber(value) ?? Number.NaN);
  return hours >= 0.01 && hours < 1000 ? hours : null;
}

/** A number from a JSON file as text. Its dot is always a decimal, so 37.125 is not thousands. */
export function jsonNumberText(value: number): string {
  const text = String(value);
  return /\.\d{3}$/.test(text) ? `${text}0` : text;
}

const INVOICE_STATUSES = {
  draft: "draft",
  kladde: "draft",
  sent: "sent",
  sendt: "sent",
  paid: "paid",
  betalt: "paid",
  overdue: "overdue",
  forfalden: "overdue",
} as const;

export function parseImportInvoiceStatus(
  text: string | undefined,
): "draft" | "sent" | "paid" | "overdue" | null {
  const key = text?.trim().toLowerCase();
  if (!key) return "draft";
  return Object.hasOwn(INVOICE_STATUSES, key)
    ? INVOICE_STATUSES[key as keyof typeof INVOICE_STATUSES]
    : null;
}
