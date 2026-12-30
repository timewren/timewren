import { toCopenhagenDateStr } from "@/lib/time/copenhagen";

/**
 * Finds the rows of a file that an earlier import has saved, so a corrected file can be
 * imported again. Each saved row answers for one row only: two rows in the file that really
 * are the same are both saved the first time and both skipped the next.
 */
export function savedRows(keys: Iterable<string>) {
  const left = new Map<string, number>();
  for (const key of keys) left.set(key, (left.get(key) ?? 0) + 1);
  return {
    /** Is there a saved row for this one? It is then used up. */
    take(key: string): boolean {
      const count = left.get(key) ?? 0;
      if (count > 0) left.set(key, count - 1);
      return count > 0;
    },
  };
}

const dayOf = (date: Date | null) => date && toCopenhagenDateStr(date);

/** Two decimals, rounded as the database does it: "1.005" and "1.01" are the same. */
const cents = (value: string) => Math.round(Number(`${value}e2`));

/** A file has no spaces around a text. */
const text = (value: string) => value.trim().toLowerCase();

/** Used hours are left out: they grow after the import. */
export const packageKey = (p: {
  name: string;
  clientId: string;
  totalHours: string;
  hourlyRate: string;
  purchaseDate: Date;
  expiryDate: Date | null;
}): string =>
  JSON.stringify([
    text(p.name),
    p.clientId,
    cents(p.totalHours),
    cents(p.hourlyRate),
    dayOf(p.purchaseDate),
    dayOf(p.expiryDate),
  ]);

/**
 * Status and priority are left out: they change after the import. A task without a client
 * counts as one for its project's client, because the import gives it that client.
 */
export const taskKey = (t: {
  title: string;
  description: string | null;
  projectId: string | null;
  clientId: string | null;
  project?: { clientId: string | null } | null;
  deadline: Date | null;
}): string =>
  JSON.stringify([
    text(t.title),
    t.description?.trim() || null,
    t.projectId,
    t.clientId ?? t.project?.clientId ?? null,
    dayOf(t.deadline),
  ]);
