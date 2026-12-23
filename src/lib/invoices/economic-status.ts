import { round2 } from "@/lib/einvoice/model";
import type {
  EconomicIntegration,
  EconomicInvoice,
} from "@/lib/integrations/economic";
import { isDraftInvoiceNumber } from "./draft-number";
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
 * the reference we sent; without a reference the net amount decides.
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
    round2(booked.netAmount) === round2(Number(invoice.amount))
  );
}

/**
 * The booked e-conomic invoice of an exported invoice, or null while it is a
 * draft there or cannot be identified for certain. A draft booked in e-conomic
 * gets a new number, so it is found through our reference.
 */
export async function findBookedEconomicInvoice(
  economic: Pick<
    EconomicIntegration,
    "getBookedInvoice" | "findBookedInvoicesByReference"
  >,
  invoice: EconomicLinkedInvoice,
  customerNumber: number | null | undefined,
): Promise<{ bookedInvoiceNumber: number; isPaid: boolean } | null> {
  let booked: EconomicInvoice | null = null;
  if (invoice.economicInvoiceNumber) {
    try {
      const found = await economic.getBookedInvoice(
        invoice.economicInvoiceNumber,
      );
      if (isSameEconomicInvoice(found, invoice, customerNumber)) booked = found;
    } catch (error) {
      if (!isProviderNotFound(error)) throw error;
    }
  }
  if (!booked && !isDraftInvoiceNumber(invoice.invoiceNumber)) {
    const candidates = (
      await economic.findBookedInvoicesByReference(invoice.invoiceNumber)
    ).filter((candidate) =>
      isSameEconomicInvoice(candidate, invoice, customerNumber),
    );
    if (candidates.length === 1) booked = candidates[0];
  }
  if (!booked?.bookedInvoiceNumber) return null;
  return {
    bookedInvoiceNumber: booked.bookedInvoiceNumber,
    // A missing balance is unknown, never paid.
    isPaid: booked.remainder === 0,
  };
}
