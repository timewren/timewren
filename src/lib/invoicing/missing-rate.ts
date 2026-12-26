// Without Drizzle, so client components can use the rule.
import { roundMoney } from "@/lib/money";

/**
 * No hourly rate was found for the entry. An agreed rate of 0 is a rate: the
 * line is 0 in both cases, but only a missing rate is something to look at.
 */
export function hasMissingRate(entry: { billableRate: string | null }) {
  return entry.billableRate === null;
}

/** The hours that end up as 0 on an invoice because no rate was found. */
export function sumHoursWithoutRate(
  entries: { hours: string | number | null; billableRate: string | null }[],
): number {
  return roundMoney(
    entries
      .filter(hasMissingRate)
      .reduce((sum, entry) => sum + Number(entry.hours ?? 0), 0),
  );
}
