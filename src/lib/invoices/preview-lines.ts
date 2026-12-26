/**
 * The lines behind the web app's invoice preview, for callers that show them
 * one by one (MCP). The entries are chosen by `loadInvoicePreview`; amounts are
 * calculated as `invoices.generateFromTimeEntries` does it: the hours the
 * client is invoiced for (`withInvoiceHours`), then each line's amount rounded.
 */
import { eq, inArray } from "drizzle-orm";
import type { db as dbType } from "@/lib/db";
import { clients, timeEntries } from "@/lib/db/schema";
import { sumMoney } from "@/lib/format";
import { entryInvoiceLines } from "@/lib/invoicing/entry-lines";
import { withInvoiceHours } from "@/lib/invoicing/entry-rounding";
import {
  hasMissingRate,
  sumHoursWithoutRate,
} from "@/lib/invoicing/missing-rate";

export async function loadInvoicePreviewLines(
  db: typeof dbType,
  clientId: string,
  entryIds: string[],
) {
  const rows = entryIds.length
    ? await db
        .select({
          id: timeEntries.id,
          date: timeEntries.date,
          description: timeEntries.description,
          hours: timeEntries.hours,
          billableRate: timeEntries.billableRate,
        })
        .from(timeEntries)
        .where(inArray(timeEntries.id, entryIds))
        .orderBy(timeEntries.date, timeEntries.id)
    : [];
  const [client] = await db
    .select({ roundInvoiceHours: clients.roundInvoiceHours })
    .from(clients)
    .where(eq(clients.id, clientId));
  const entries = await withInvoiceHours(
    db,
    { roundInvoiceHours: client?.roundInvoiceHours ?? false },
    rows,
  );
  const lineItems = entryInvoiceLines(entries).map((line, i) => ({
    timeEntryId: line.timeEntryId,
    date: entries[i].date.toISOString().slice(0, 10),
    description: entries[i].description || "Tidsregistrering",
    hours: line.quantity,
    rate: line.unitPrice,
    amount: line.amount,
    missingRate: hasMissingRate(entries[i]),
  }));
  return {
    lineItems,
    totalAmount: sumMoney(lineItems.map((l) => l.amount)).toFixed(2),
    hoursWithoutRate: sumHoursWithoutRate(entries),
  };
}
