import type { TimeEntry } from './use-entries';

/** Fakturerings-status for den mængde, brugeren har valgt. */
export type BilledState = 'empty' | 'all' | 'none' | 'mixed';

/**
 * Fælles status for de valgte poster.
 *
 * `isBilled` er nullable i web's schema, så kun `=== true` er faktureret —
 * samme regel som `matchesBilled` i `entry-filter.ts`. `mixed` er sin egen
 * tilstand og ikke en brugbar tilstand at gætte: på tre poster hvor én er
 * faktureret, må knappen sige hvad trykket gør, og "Fjern markering" ville
 * være en løgn om de to andre.
 */
export function billedStateOf(entries: TimeEntry[]): BilledState {
  if (entries.length === 0)
    return 'empty';
  let billed = 0;
  for (const entry of entries) {
    if (entry.isBilled === true)
      billed += 1;
  }
  if (billed === 0)
    return 'none';
  return billed === entries.length ? 'all' : 'mixed';
}

/** Sandt når trykket på knappen sætter `isBilled = true`. */
export function marksBilled(state: BilledState): boolean {
  return state !== 'all';
}

/**
 * Ny udvalgelse: tryk på en valgt post fjerner den, ellers lægges den til.
 *
 * Returnerer et nyt sæt, fordi React skal se en ny reference — og fordi
 * udvalgelsen er holdt i skærmens state, ikke i en kø eller et lager, der
 * kan overleve en opdatering af listen.
 */
export function toggleSelection(current: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(current);
  if (!next.delete(id))
    next.add(id);
  return next;
}

/**
 * Fakturalåsen fra web's `time/billed-lock.ts`: en post er låst, når den er
 * markeret faktureret ELLER hænger på en faktura (`invoiceId`), også hvis
 * `isBilled` er `false` eller `null`.
 */
export function isBilledLocked(entry: Pick<TimeEntry, 'isBilled'> & { invoiceId?: string | null }): boolean {
  return entry.isBilled === true || !!entry.invoiceId;
}

/**
 * Kan de valgte poster flyttes eller trækkes på et klippekort? Serveren afviser
 * hele kaldet, hvis blot én er låst, så knapperne spærres i stedet for at love
 * noget, der ender i en fejl.
 */
export function canMoveToProject(entries: TimeEntry[]): boolean {
  return entries.length > 0 && !entries.some(isBilledLocked);
}

/** Samlede timer for de valgte poster (`hours` er en decimalstreng fra serveren). */
export function selectedHours(entries: TimeEntry[]): number {
  const total = entries.reduce((sum, entry) => sum + (Number.parseFloat(entry.hours) || 0), 0);
  return Math.round(total * 100) / 100;
}
