/**
 * Mandagens ugeoverblik (cron `weekly-summary`): ud over timer og omsætning
 * de tre tal, en freelancer styrer ugen efter.
 *
 * - Fakturerbare timer: poster markeret fakturerbare.
 * - Belægningsgrad: fakturerbare timer i forhold til normtiden (arbejdsplanen
 *   med fridage og helligdage trukket fra). Uden normtid: intet tal.
 * - Mangler: arbejdsdage under normtiden, talt som i ugevisningens
 *   "Mangler"-række (`dayGaps`, 15 min tolerance), så mail og ugevisning
 *   giver samme tal.
 */
import { dayGaps, totalMissingHours } from "@/lib/time/day-gaps";

export interface WeekOverviewEntry {
  hours: number;
  isBillable: boolean | null;
  /** Postens danske dato, YYYY-MM-DD */
  date: string;
}

export interface WeekOverview {
  billableHours: number;
  /** Normtiden for ugen; 0 = ingen normtid */
  expectedHours: number;
  /** Fakturerbare timer / normtid i hele procent; null uden normtid */
  utilizationPct: number | null;
  missingHours: number;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function weekOverview(
  entries: readonly WeekOverviewEntry[],
  weekDates: readonly string[],
  hoursFor: (date: string) => number,
): WeekOverview {
  const logged = new Map<string, number>();
  let billable = 0;
  for (const e of entries) {
    logged.set(e.date, (logged.get(e.date) ?? 0) + e.hours);
    // Som i resten af appen: ikke sat = fakturerbar (kolonnens default)
    if (e.isBillable !== false) billable += e.hours;
  }
  const days = weekDates.map((date) => ({
    date,
    expectedHours: Math.max(0, hoursFor(date)),
    loggedHours: logged.get(date) ?? 0,
  }));
  const expected = round2(days.reduce((s, d) => s + d.expectedHours, 0));
  // Ugen er gået: alle dage tæller (i dag = ugens sidste dag)
  const gaps = dayGaps(days, weekDates[weekDates.length - 1] ?? "");
  return {
    billableHours: round2(billable),
    expectedHours: expected,
    utilizationPct:
      expected > 0 ? Math.round((billable / expected) * 100) : null,
    missingHours: totalMissingHours(gaps),
  };
}
