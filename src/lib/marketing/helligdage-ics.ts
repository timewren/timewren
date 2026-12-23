import { addDaysToDateStr } from "@/lib/time/copenhagen";
import {
  formatHours,
  type Holiday,
  officialHolidays,
  workdaysByMonth,
} from "./workdays";

/**
 * Kalenderfil med årets officielle helligdage og antal arbejdsdage pr. måned.
 * Alle aftaler er heldags og optager ikke tid (TRANSP:TRANSPARENT), så filen
 * ikke spærrer nogens kalender.
 */

/** Årene med kalenderfil. Ældre år har ingen værdi i en kalender. */
export const ICS_YEARS = [2026, 2027, 2028, 2029] as const;

export function icsPath(year: number): string {
  return `/kalender/helligdage-${year}.ics`;
}

/** "helligdage-2027.ics" → 2027. Alt andet, også ukendte år, giver null. */
export function icsYear(file: string): number | null {
  const year = Number(/^helligdage-(\d{4})\.ics$/.exec(file)?.[1]);
  return ICS_YEARS.find((y) => y === year) ?? null;
}

/** RFC 5545 3.3.11: backslash, semikolon, komma og linjeskift escapes. */
function escapeText(text: string): string {
  return text
    .replace(/\\/g, "\\\\")
    .replace(/([;,])/g, "\\$1")
    .replace(/\n/g, "\\n");
}

/** RFC 5545 3.1: højst 75 bytes pr. linje; æ, ø og å fylder to. */
function fold(line: string): string {
  const encoder = new TextEncoder();
  const lines: string[] = [];
  let current = "";
  let bytes = 0;
  for (const char of line) {
    const size = encoder.encode(char).length;
    if (bytes + size > 75) {
      lines.push(current);
      current = " ";
      bytes = 1;
    }
    current += char;
    bytes += size;
  }
  return [...lines, current].join("\r\n");
}

function event(uid: string, day: Holiday, description: string): string[] {
  const compact = (date: string) => date.replaceAll("-", "");
  return [
    "BEGIN:VEVENT",
    `UID:${uid}@timetrack.dk`,
    // Fast tidspunkt: filen er den samme, hver gang den bygges.
    "DTSTAMP:20261222T000000Z",
    `DTSTART;VALUE=DATE:${compact(day.date)}`,
    `DTEND;VALUE=DATE:${compact(addDaysToDateStr(day.date, 1))}`,
    `SUMMARY:${escapeText(day.name)}`,
    `DESCRIPTION:${escapeText(description)}`,
    "TRANSP:TRANSPARENT",
    "END:VEVENT",
  ];
}

export function helligdageIcs(year: number): string {
  const holidays = officialHolidays(year).flatMap((h) =>
    event(`helligdag-${h.date}`, h, "Officiel dansk helligdag."),
  );
  const months = workdaysByMonth(year).flatMap((m) => {
    const first = `${year}-${String(m.month + 1).padStart(2, "0")}-01`;
    return event(
      `arbejdsdage-${first.slice(0, 7)}`,
      { date: first, name: `${m.name}: ${m.workdays} arbejdsdage` },
      `${formatHours(m.hours)} timer ved 37 timer om ugen. Helligdage på hverdage er trukket fra.`,
    );
  });
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//TimeTrack//Danske helligdage//DA",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:Helligdage og arbejdsdage ${year}`,
    ...holidays,
    ...months,
    "END:VCALENDAR",
  ]
    .map((line) => `${fold(line)}\r\n`)
    .join("");
}
