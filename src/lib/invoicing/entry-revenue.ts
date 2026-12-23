// Uden Drizzle, så klientkomponenter også kan bruge reglen.

/** Ren JS-tvilling af `revenueFilter()` (`unbilled.ts`). */
export function countsAsRevenue(entry: {
  isBillable: boolean | null;
  isPrepaid: boolean | null;
}): boolean {
  return entry.isBillable !== false || entry.isPrepaid === true;
}

/**
 * Omsætningen fra en post: timer × sats. Ikke-fakturerbar tid er ikke
 * omsætning, heller ikke når posten har en sats, medmindre den er trukket på
 * et klippekort.
 */
export function entryRevenue(entry: {
  hours: string | null;
  billableRate: string | null;
  isBillable: boolean | null;
  isPrepaid: boolean | null;
}): number {
  if (!countsAsRevenue(entry)) return 0;
  return (
    Number.parseFloat(entry.hours || "0") *
    Number.parseFloat(entry.billableRate || "0")
  );
}
