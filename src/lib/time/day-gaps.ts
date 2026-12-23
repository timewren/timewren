/**
 * Huller i ugen: hvilke dage mangler tid i forhold til normtiden?
 *
 * Normtiden pr. dag kommer fra arbejdsplanen (`coverage.getSummary().days`,
 * som tager højde for skema, fridage og helligdage). En dag er:
 *
 * - `off`: ingen normtid (weekend, fridag).
 * - `future`: efter i dag; den kan ikke mangle noget endnu.
 * - `done`: logget mindst normtiden (minus tolerancen).
 * - `short`: noget logget, men under normtiden.
 * - `empty`: intet logget på en arbejdsdag, der er gået (eller i dag).
 *
 * Tolerancen (15 min) gør, at 7,3 t på en 7,4-dag ikke tæller som et hul.
 */
export const GAP_TOLERANCE_HOURS = 0.25;

export type DayGapState = "off" | "future" | "done" | "short" | "empty";

export interface DayGap {
  date: string;
  expectedHours: number;
  loggedHours: number;
  missingHours: number;
  state: DayGapState;
}

export function dayGaps(
  days: readonly { date: string; expectedHours: number; loggedHours: number }[],
  today: string,
  toleranceHours: number = GAP_TOLERANCE_HOURS,
): DayGap[] {
  return days.map((d) => {
    const missing = Math.max(
      0,
      Math.round((d.expectedHours - d.loggedHours) * 100) / 100,
    );
    const state: DayGapState =
      d.expectedHours <= 0
        ? "off"
        : d.date > today
          ? "future"
          : missing <= toleranceHours
            ? "done"
            : d.loggedHours > 0
              ? "short"
              : "empty";
    return {
      date: d.date,
      expectedHours: d.expectedHours,
      loggedHours: d.loggedHours,
      missingHours: state === "short" || state === "empty" ? missing : 0,
      state,
    };
  });
}

/** Samlet manglende tid i ugen (kun dage der er gået, og i dag). */
export function totalMissingHours(gaps: readonly DayGap[]): number {
  return (
    Math.round(gaps.reduce((sum, g) => sum + g.missingHours, 0) * 100) / 100
  );
}
