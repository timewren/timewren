import { dayRowsForMonth, monthSlug } from "./arbejdsdage-seo";
import { MONTH_NAMES, WEEKDAY_NAMES } from "./workdays";

/**
 * En tom timeseddel for én måned som CSV: dato, ugedag, helligdage og norm er
 * udfyldt. Overskrifterne Dato, Timer, Beskrivelse og Kunde er dem, TimeTracks
 * CSV-import genkender, så den udfyldte fil kan hentes ind under Tid.
 */
export const TIMESHEET_COLUMNS = [
  "Dato",
  "Ugedag",
  "Start",
  "Slut",
  "Pause (min)",
  "Timer",
  "Beskrivelse",
  "Kunde",
  "Norm",
  "Bemærkning",
] as const;

const danish = (value: number) =>
  String(Math.round(value * 100) / 100).replace(".", ",");

export function monthTimesheetCsv(
  year: number,
  month: number,
  hoursPerWeek: number,
): string {
  if (!MONTH_NAMES[month] || !(hoursPerWeek > 0 && hoursPerWeek <= 80)) {
    throw new RangeError("Ugyldig måned eller arbejdstid");
  }
  const rows = dayRowsForMonth(year, month).map((r) => {
    const [y, m, d] = r.date.split("-");
    const works = r.kind === "arbejdsdag" || r.kind === "valgfri";
    return [
      `${d}-${m}-${y}`,
      WEEKDAY_NAMES[r.weekday],
      "",
      "",
      "",
      "",
      "",
      "",
      works ? danish(hoursPerWeek / 5) : "0",
      r.name ?? "",
    ].join(";");
  });
  // BOM og CRLF: så viser Excel æ, ø og å rigtigt.
  return `\uFEFF${[TIMESHEET_COLUMNS.join(";"), ...rows].join("\r\n")}\r\n`;
}

export function monthTimesheetName(year: number, month: number): string {
  return `timeseddel-${monthSlug(month)}-${year}.csv`;
}
