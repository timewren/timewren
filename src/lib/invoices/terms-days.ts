import { toLocalDateStr } from "@/lib/format";

type InvoiceDates = { issueDate: Date | null; dueDate: Date | null };

/**
 * Days from the invoice date to the due date, counted in calendar days.
 * undefined when the invoice has no due date, or one before the invoice date.
 */
export function invoiceTermsDays({
  issueDate,
  dueDate,
}: InvoiceDates): number | undefined {
  if (!issueDate || !dueDate) return undefined;
  const days =
    (Date.parse(toLocalDateStr(dueDate)) -
      Date.parse(toLocalDateStr(issueDate))) /
    86_400_000;
  return days >= 0 ? days : undefined;
}

/** The payment terms sent to Billy and Dinero. */
export const exportTermsDays = (
  invoice: InvoiceDates,
  chosen: number | undefined,
): number => chosen ?? invoiceTermsDays(invoice) ?? 14;
