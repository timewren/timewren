import { and, eq, inArray, sql } from "drizzle-orm";
import type { db } from "@/lib/db";
import { timeEntries } from "@/lib/db/schema";
import { nonDemoTime } from "@/lib/demo/time";
import { roundMoney, sumMoney } from "@/lib/format";
import { formatDanishDate } from "@/lib/recurring-invoices/schedule";
import { RESOLVED_CLIENT_ID, unbilledTimeEntryFilter } from "./unbilled";

/**
 * Entries that can go on an invoice now: the shared "unbilled time" rule,
 * without demo time. Requires `false` (not NULL) for billed and prepaid, as
 * markEntriesBilled does, so everything offered can also be billed.
 */
export function invoiceableEntriesFilter(scope: {
  userId: string;
  orgId: string | null | undefined;
}) {
  return and(
    unbilledTimeEntryFilter({ userId: scope.userId, orgId: scope.orgId }),
    eq(timeEntries.isBilled, false),
    eq(timeEntries.isPrepaid, false),
    nonDemoTime(),
  );
}

/**
 * The given entries, oldest first, or null when any of them cannot be billed
 * to the client: already billed, prepaid, non-billable, awaiting approval,
 * another client's or another tenant's.
 */
export async function findInvoiceableEntries(
  database: Pick<typeof db, "query">,
  scope: {
    userId: string;
    orgId: string | null | undefined;
    clientId: string;
  },
  entryIds: string[],
) {
  const ids = [...new Set(entryIds)];
  const entries = await database.query.timeEntries.findMany({
    where: and(
      inArray(timeEntries.id, ids),
      invoiceableEntriesFilter(scope),
      sql`${RESOLVED_CLIENT_ID} = ${scope.clientId}`,
    ),
    with: { project: true },
  });
  if (
    entries.length !== ids.length ||
    entries.some((e) => (e.clientId ?? e.project?.clientId) !== scope.clientId)
  ) {
    return null;
  }
  return entries.sort(
    (a, b) =>
      a.date.getTime() - b.date.getTime() ||
      ids.indexOf(a.id) - ids.indexOf(b.id),
  );
}

interface LineEntry {
  id: string;
  date: Date;
  hours: string;
  billableRate: string | null;
  description: string | null;
  project?: { name: string } | null;
}

/** The text an invoice line gets when it is made from a time entry. */
export function entryLineDescription(
  entry: Pick<LineEntry, "date" | "description" | "project">,
): string {
  const date = formatDanishDate(entry.date.toISOString().slice(0, 10));
  const project = entry.project?.name ? `${entry.project.name}: ` : "";
  return `${date} – ${project}${entry.description || "Tidsregistrering"}`;
}

/**
 * One invoice line per entry, each rounded to two decimals, so the invoice
 * is the sum of the lines it shows and "billed" always means "has a line".
 */
export function entryInvoiceLines(entries: LineEntry[]) {
  return entries.map((entry, sortOrder) => {
    const hours = Number.parseFloat(entry.hours || "0");
    const rate = Number.parseFloat(entry.billableRate || "0");
    return {
      description: entryLineDescription(entry),
      quantity: hours.toFixed(2),
      unitPrice: rate.toFixed(2),
      amount: roundMoney(hours * rate).toFixed(2),
      timeEntryId: entry.id,
      sortOrder,
    };
  });
}

/**
 * Whether `amount` is the entries' own total. Callers that add up unrounded
 * amounts may differ from the rounded lines by up to half an øre per line.
 */
export function isEntryTotal(
  amount: number,
  lines: { amount: string }[],
): boolean {
  const total = sumMoney(lines.map((line) => line.amount));
  return Math.abs(amount - total) <= 0.005 * (lines.length + 1) + 1e-9;
}
