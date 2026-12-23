/**
 * VAT (moms) calculation utilities for Danish freelancers.
 *
 * Supports quarterly (kvartalsvis), semi-annual (halvårlig) and monthly
 * VAT periods. The user's `vatPeriod` is read from their settings — pass
 * it to `computeVatOverview` via the `vatPeriod` input.
 */

import { danishPublicHolidays } from "@/lib/holidays/danish";
import { roundMoney } from "@/lib/money";
import { addDaysToDateStr, toCopenhagenDateStr } from "@/lib/time/copenhagen";

// -------------------------------------------------------------------------
// Period types
// -------------------------------------------------------------------------

/**
 * The VAT declaration cadence for the user. Matches `users.vatPeriod`
 * values: 'monthly' | 'quarterly' | 'semi_annual' | 'none'.
 *
 * 'none' means the user is not VAT-registered and no calculations apply.
 */
export type VatPeriodKind = "monthly" | "quarterly" | "semi_annual";

export interface VatPeriod {
  kind: VatPeriodKind;
  /** Human-readable label, e.g. "April 2026", "Q2 2026", "H1 2026" */
  label: string;
  /** ISO date "YYYY-MM-DD" of first day */
  from: string;
  /** ISO date "YYYY-MM-DD" of last day */
  to: string;
  year: number;
  /** Internal ordinal: 1-12 for monthly, 1-4 for quarterly, 1-2 for semi-annual */
  ordinal: number;
}

// -------------------------------------------------------------------------
// Legacy quarter types (kept for backwards-compat with existing callers)
// -------------------------------------------------------------------------

export interface VatQuarter {
  label: string;
  from: string;
  to: string;
  quarter: 1 | 2 | 3 | 4;
  year: number;
}

export interface VatDeadline {
  /** Human-readable Danish label, e.g. "20. juli 2026" */
  label: string;
  daysUntil: number;
  /** The period label, e.g. "Q2 2026" / "April 2026" / "H1 2026" */
  periodLabel: string;
}

export interface VatOverviewInput {
  /** Issued invoices and credit notes ('sent', 'overdue' or 'paid') */
  invoices: Array<{
    issueDate: Date;
    /** Ex-VAT amount (invoices.amount stores ex-VAT totals) */
    amountExVat: number;
    /** The invoice's own VAT, as on its PDF (0 for reverse charge etc.) */
    vat: number;
  }>;
  /** Today's date (injected for testability) */
  today: Date;
  /** User's VAT period. Defaults to 'quarterly' when not specified. */
  vatPeriod?: VatPeriodKind;
}

export interface VatOverview {
  periodKind: VatPeriodKind;
  ytdInvoicedExVat: number;
  ytdVat: number;
  currentPeriod: {
    label: string;
    from: string;
    to: string;
    invoicedExVat: number;
    vat: number;
    /** False while a finished period is shown until its deadline. */
    isOngoing: boolean;
  };
  nextDeadline: VatDeadline;
  /** Recommended savings = same as currentPeriod.vat */
  recommendedSavings: number;
}

// -------------------------------------------------------------------------
// Helpers: string formatting
// -------------------------------------------------------------------------

/** Zero-pad 2 digits. */
function pad(n: number): string {
  return String(n).padStart(2, "0");
}

/** Last day of the given 0-indexed month. */
function lastDayOfMonth(year: number, month: number): number {
  return new Date(year, month + 1, 0).getDate();
}

const DANISH_MONTHS = [
  "januar",
  "februar",
  "marts",
  "april",
  "maj",
  "juni",
  "juli",
  "august",
  "september",
  "oktober",
  "november",
  "december",
];

/**
 * Format a Date as a Danish date string, e.g. "20. juli 2026".
 */
export function formatDanishDate(date: Date): string {
  return `${date.getDate()}. ${DANISH_MONTHS[date.getMonth()]} ${date.getFullYear()}`;
}

// -------------------------------------------------------------------------
// Period resolvers
// -------------------------------------------------------------------------

/**
 * Return the calendar month containing `date` as a VAT period.
 */
function getMonthlyPeriod(date: Date): VatPeriod {
  const year = date.getFullYear();
  const month = date.getMonth(); // 0-indexed
  const from = `${year}-${pad(month + 1)}-01`;
  const to = `${year}-${pad(month + 1)}-${pad(lastDayOfMonth(year, month))}`;
  const label = `${DANISH_MONTHS[month].charAt(0).toUpperCase()}${DANISH_MONTHS[month].slice(1)} ${year}`;
  return {
    kind: "monthly",
    label,
    from,
    to,
    year,
    ordinal: month + 1, // 1-12
  };
}

/**
 * Return the quarter containing `date` as a VAT period.
 */
function getQuarterlyPeriod(date: Date): VatPeriod {
  const year = date.getFullYear();
  const month = date.getMonth();
  let quarter: 1 | 2 | 3 | 4;
  let from: string;
  let to: string;
  if (month <= 2) {
    quarter = 1;
    from = `${year}-01-01`;
    to = `${year}-03-31`;
  } else if (month <= 5) {
    quarter = 2;
    from = `${year}-04-01`;
    to = `${year}-06-30`;
  } else if (month <= 8) {
    quarter = 3;
    from = `${year}-07-01`;
    to = `${year}-09-30`;
  } else {
    quarter = 4;
    from = `${year}-10-01`;
    to = `${year}-12-31`;
  }
  return {
    kind: "quarterly",
    label: `Q${quarter} ${year}`,
    from,
    to,
    year,
    ordinal: quarter,
  };
}

/**
 * Return the half-year containing `date` as a VAT period.
 * H1 = Jan-Jun, H2 = Jul-Dec.
 */
function getSemiAnnualPeriod(date: Date): VatPeriod {
  const year = date.getFullYear();
  const month = date.getMonth();
  const half: 1 | 2 = month <= 5 ? 1 : 2;
  const from = half === 1 ? `${year}-01-01` : `${year}-07-01`;
  const to = half === 1 ? `${year}-06-30` : `${year}-12-31`;
  return {
    kind: "semi_annual",
    label: `H${half} ${year}`,
    from,
    to,
    year,
    ordinal: half,
  };
}

/**
 * Return the VAT period containing `date`, for the given period kind.
 */
export function getVatPeriodForDate(
  date: Date,
  kind: VatPeriodKind,
): VatPeriod {
  switch (kind) {
    case "monthly":
      return getMonthlyPeriod(date);
    case "quarterly":
      return getQuarterlyPeriod(date);
    case "semi_annual":
      return getSemiAnnualPeriod(date);
  }
}

// -------------------------------------------------------------------------
// Deadline resolvers
// -------------------------------------------------------------------------

/** The date itself, or the next banking day after a weekend or holiday. */
function nextBankingDay(year: number, month: number, day: number): Date {
  const holidays = new Set(danishPublicHolidays(year).map((h) => h.date));
  let dateStr = `${year}-${pad(month)}-${pad(day)}`;
  for (;;) {
    const [y, m, d] = dateStr.split("-").map(Number);
    const date = new Date(y, m - 1, d);
    const weekend = date.getDay() === 0 || date.getDay() === 6;
    if (!weekend && !holidays.has(dateStr)) return date;
    dateStr = addDaysToDateStr(dateStr, 1);
  }
}

/**
 * Danish VAT deadline for the period, from
 * https://skat.dk/erhverv/moms/frister-indberet-og-betal-moms
 *
 * - Monthly: the 25th of the following month; June is due on 18 August.
 * - Quarterly: the 1st of the third month after the quarter (Q1 → 1 June,
 *   Q2 → 1 September, Q3 → 1 December, Q4 → 1 March).
 * - Semi-annual: H1 → 1 September, H2 → 1 March.
 *
 * A deadline on a weekend or public holiday moves to the next banking day.
 */
export function getNextDeadlineForPeriod(
  period: Pick<VatPeriod, "kind" | "year" | "ordinal">,
): Date {
  const { kind, year, ordinal } = period;
  if (kind === "monthly") {
    if (ordinal === 6) return nextBankingDay(year, 8, 18);
    return ordinal === 12
      ? nextBankingDay(year + 1, 1, 25)
      : nextBankingDay(year, ordinal + 1, 25);
  }
  const lastMonth = kind === "quarterly" ? ordinal * 3 : ordinal * 6;
  return lastMonth === 12
    ? nextBankingDay(year + 1, 3, 1)
    : nextBankingDay(year, lastMonth + 3, 1);
}

/** The period before `period`. */
function previousPeriod(period: VatPeriod): VatPeriod {
  const [year, month] = period.from.split("-").map(Number);
  return getVatPeriodForDate(new Date(year, month - 1, 0), period.kind);
}

/**
 * The period to settle next: the oldest one whose deadline has not passed.
 * The quarter that ended in December is shown until 1 March.
 */
export function getPeriodToSettle(today: Date, kind: VatPeriodKind): VatPeriod {
  let period = getVatPeriodForDate(today, kind);
  for (;;) {
    const previous = previousPeriod(period);
    if (daysUntilDeadline(today, getNextDeadlineForPeriod(previous)) < 0) {
      return period;
    }
    period = previous;
  }
}

// -------------------------------------------------------------------------
// Legacy quarter helpers (kept for compatibility with earlier callers)
// -------------------------------------------------------------------------

/**
 * @deprecated Use `getVatPeriodForDate(date, 'quarterly')` instead.
 */
export function getVatQuarter(date: Date): VatQuarter {
  const p = getQuarterlyPeriod(date);
  return {
    label: p.label,
    from: p.from,
    to: p.to,
    quarter: p.ordinal as 1 | 2 | 3 | 4,
    year: p.year,
  };
}

/**
 * @deprecated Use `getNextDeadlineForPeriod` instead.
 */
export function getQuarterDeadline(quarter: VatQuarter): Date {
  return getNextDeadlineForPeriod({
    kind: "quarterly",
    year: quarter.year,
    ordinal: quarter.quarter,
  });
}

// -------------------------------------------------------------------------
// Date math
// -------------------------------------------------------------------------

/**
 * Days between today and deadline. 0 if same day, negative if past.
 */
export function daysUntilDeadline(today: Date, deadline: Date): number {
  const todayMs = Date.UTC(
    today.getFullYear(),
    today.getMonth(),
    today.getDate(),
  );
  const deadlineMs = Date.UTC(
    deadline.getFullYear(),
    deadline.getMonth(),
    deadline.getDate(),
  );
  return Math.round((deadlineMs - todayMs) / (1000 * 60 * 60 * 24));
}

// -------------------------------------------------------------------------
// Main computation
// -------------------------------------------------------------------------

/**
 * Compute all VAT overview figures for the widget, respecting the user's
 * VAT period (monthly / quarterly / semi-annual). Defaults to quarterly
 * if `vatPeriod` is not provided.
 */
export function computeVatOverview(input: VatOverviewInput): VatOverview {
  const { invoices, today, vatPeriod = "quarterly" } = input;

  const currentYear = today.getFullYear();
  const currentPeriod = getPeriodToSettle(today, vatPeriod);
  const deadline = getNextDeadlineForPeriod(currentPeriod);
  const daysUntil = daysUntilDeadline(today, deadline);

  // YTD boundary: 1st Jan of current year
  const ytdFrom = `${currentYear}-01-01`;
  const ytdTo = `${currentYear}-12-31`;

  const year = { exVat: 0, vat: 0 };
  const period = { exVat: 0, vat: 0 };

  for (const inv of invoices) {
    const dateStr = toCopenhagenDateStr(inv.issueDate);
    if (dateStr >= ytdFrom && dateStr <= ytdTo) {
      year.exVat += inv.amountExVat;
      year.vat += inv.vat;
    }
    if (dateStr >= currentPeriod.from && dateStr <= currentPeriod.to) {
      period.exVat += inv.amountExVat;
      period.vat += inv.vat;
    }
  }

  const periodVat = roundMoney(period.vat);

  return {
    periodKind: vatPeriod,
    ytdInvoicedExVat: roundMoney(year.exVat),
    ytdVat: roundMoney(year.vat),
    currentPeriod: {
      label: currentPeriod.label,
      from: currentPeriod.from,
      to: currentPeriod.to,
      invoicedExVat: roundMoney(period.exVat),
      vat: periodVat,
      isOngoing:
        currentPeriod.from === getVatPeriodForDate(today, vatPeriod).from,
    },
    nextDeadline: {
      label: formatDanishDate(deadline),
      daysUntil,
      periodLabel: currentPeriod.label,
    },
    recommendedSavings: periodVat,
  };
}
