import { sumMoney } from "@/lib/format";
import { entryInvoiceLines } from "@/lib/invoicing/entry-lines";
import {
  hasMissingRate,
  sumHoursWithoutRate,
} from "@/lib/invoicing/missing-rate";
import type { AppRouter } from "@/lib/trpc/routers";

type InvoicesCaller = Pick<
  ReturnType<AppRouter["createCaller"]>["invoices"],
  "previewFromTimeEntries" | "getUninvoicedTimeEntries"
>;

/**
 * The entries "invoice from time entries" uses in the REST API and MCP: every
 * entry of the client that can be invoiced and that the caller may see, or
 * exactly the given ids. Null when a given id is not one of them, so an entry
 * is never left off without the caller knowing.
 */
export async function selectInvoiceEntries(
  invoices: InvoicesCaller,
  clientId: string,
  entryIds?: string[] | null,
) {
  const [preview, uninvoiced] = await Promise.all([
    invoices.previewFromTimeEntries({ clientId }),
    invoices.getUninvoicedTimeEntries({ clientId }),
  ]);
  const visible = new Set(preview.entryIds);
  const entries = uninvoiced
    .filter((entry) => visible.has(entry.id))
    .sort((a, b) => a.date.getTime() - b.date.getTime());
  if (!entryIds?.length) return entries;

  const wanted = new Set(entryIds);
  const selected = entries.filter((entry) => wanted.has(entry.id));
  return selected.length === wanted.size ? selected : null;
}

/** The dry run: the same lines and total the invoice would get. */
export function previewEntryInvoice(
  entries: NonNullable<Awaited<ReturnType<typeof selectInvoiceEntries>>>,
) {
  const lines = entryInvoiceLines(entries);
  return {
    entryCount: lines.length,
    totalAmount: sumMoney(lines.map((line) => line.amount)).toFixed(2),
    hoursWithoutRate: sumHoursWithoutRate(entries),
    lineItems: lines.map((line, i) => ({
      timeEntryId: line.timeEntryId,
      date: entries[i].date.toISOString().slice(0, 10),
      description: entries[i].description || "Tidsregistrering",
      hours: line.quantity,
      rate: line.unitPrice,
      amount: line.amount,
      missingRate: hasMissingRate(entries[i]),
    })),
  };
}
