import type { Period } from './period';
import type { RouterOutputs } from '~/api/app-router';

type CoverageSummary = RouterOutputs['coverage']['getSummary'];

export type CoveragePeriod = 'week' | 'month';

/** Dækningsgrad findes for dag/uge/måned; Overbliks "År" har ingen. */
export function coveragePeriod(period: Period): CoveragePeriod | null {
  return period === 'year' ? null : period;
}

export type CoverageModel = {
  /** Logget ÷ arbejdstid, 0..1 */
  fraction: number;
  loggedHours: number;
  expectedHours: number;
  /** Fakturerbar andel af den loggede tid, 0..1; null uden logget tid */
  billableShare: number | null;
  /** Under 80 % i en afsluttet/igangværende periode er værd at se på */
  low: boolean;
};

/**
 * Tallet på kortet. I en igangværende uge/måned bruges "til og med i dag"
 * (som web), ellers ville mandag altid vise 20 %. Uden arbejdstid (fx en
 * freelancer uden ugemål eller en uge med ferie) giver procenten ingen
 * mening, og kortet skjules (null).
 */
export function coverageModel(data: CoverageSummary | undefined): CoverageModel | null {
  if (!data)
    return null;
  const basis = data.toDate ?? data;
  if (basis.coveragePct == null || basis.expectedHours <= 0)
    return null;
  const fraction = basis.coveragePct / 100;
  return {
    fraction,
    loggedHours: basis.loggedHours,
    expectedHours: basis.expectedHours,
    billableShare: data.toDate ? billableShareToDate(data.days, data.today) : data.billableSharePct == null ? null : data.billableSharePct / 100,
    low: fraction < 0.8,
  };
}

/**
 * Fakturerbar andel af dagene til og med i dag: samme udsnit som web's
 * `coverageToDate`. Periodens `billableSharePct` tæller også tid, der er
 * forudregistreret senere i ugen, og må ikke stå ved siden af timer til i dag.
 */
function billableShareToDate(days: CoverageSummary['days'], today: string): number | null {
  let billable = 0;
  let logged = 0;
  for (const day of days) {
    if (day.date > today)
      continue;
    billable += day.billableHours;
    logged += day.loggedHours;
  }
  return logged > 0 ? billable / logged : null;
}
