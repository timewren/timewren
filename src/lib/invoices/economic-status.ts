import {
  type EconomicIntegration,
  type EconomicInvoice,
  economicAmounts,
} from "@/lib/integrations/economic";
import { isDraftInvoiceNumber } from "./draft-number";
import {
  bookedRounding,
  type InvoicedAmount,
  isOneOreOrLess,
  isPaidButRounding,
  type ReadAmounts,
  readDueDate,
} from "./provider-check";
import { isProviderNotFound } from "./provider-export-state";

export interface EconomicLinkedInvoice {
  invoiceNumber: string;
  amount: string;
  economicInvoiceNumber: number | null;
}

/**
 * Whether a booked e-conomic invoice is the given TimeTrack invoice. e-conomic
 * numbers drafts and booked invoices in separate series, so the number alone
 * can belong to somebody else's invoice. The customer must match, and so must
 * the reference we sent; without a reference the net amount decides, and it
 * may be 0.01 off like the export allows.
 */
export function isSameEconomicInvoice(
  booked: EconomicInvoice,
  invoice: EconomicLinkedInvoice,
  customerNumber: number | null | undefined,
): boolean {
  if (!customerNumber || booked.customer?.customerNumber !== customerNumber) {
    return false;
  }
  const reference = booked.references?.other?.trim();
  if (reference && !isDraftInvoiceNumber(reference)) {
    return reference === invoice.invoiceNumber;
  }
  return (
    typeof booked.netAmount === "number" &&
    isOneOreOrLess(booked.netAmount - Number(invoice.amount))
  );
}

/**
 * The booked e-conomic invoice of an exported invoice, or null while it is a
 * draft there or cannot be identified for certain. A draft booked in e-conomic
 * gets a new number, so it is found through our reference.
 */
export async function loadBookedEconomicInvoice(
  economic: Pick<
    EconomicIntegration,
    "getBookedInvoice" | "findBookedInvoicesByReference"
  >,
  invoice: EconomicLinkedInvoice,
  customerNumber: number | null | undefined,
): Promise<EconomicInvoice | null> {
  if (invoice.economicInvoiceNumber) {
    try {
      const found = await economic.getBookedInvoice(
        invoice.economicInvoiceNumber,
      );
      if (isSameEconomicInvoice(found, invoice, customerNumber)) return found;
    } catch (error) {
      if (!isProviderNotFound(error)) throw error;
    }
  }
  if (isDraftInvoiceNumber(invoice.invoiceNumber)) return null;
  const candidates = (
    await economic.findBookedInvoicesByReference(invoice.invoiceNumber)
  ).filter((candidate) =>
    isSameEconomicInvoice(candidate, invoice, customerNumber),
  );
  return candidates.length === 1 ? candidates[0] : null;
}

/** The number, payment, due date and amounts of loadBookedEconomicInvoice. */
export async function findBookedEconomicInvoice(
  economic: Parameters<typeof loadBookedEconomicInvoice>[0],
  invoice: EconomicLinkedInvoice & InvoicedAmount,
  customerNumber: number | null | undefined,
): Promise<{
  bookedInvoiceNumber: number;
  isPaid: boolean;
  dueDate?: string;
  amounts: ReadAmounts;
} | null> {
  const booked = await loadBookedEconomicInvoice(
    economic,
    invoice,
    customerNumber,
  );
  if (!booked?.bookedInvoiceNumber) return null;
  return {
    bookedInvoiceNumber: booked.bookedInvoiceNumber,
    dueDate: readDueDate(booked.dueDate),
    amounts: economicAmounts(booked),
    // A missing balance is unknown, never paid.
    isPaid:
      booked.remainder === 0 ||
      isPaidButRounding(
        bookedRounding(invoice, booked.grossAmount),
        booked.remainder,
      ),
  };
}
