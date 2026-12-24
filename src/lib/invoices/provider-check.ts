/**
 * Compares what an accounting system calculated with what the invoice's PDF
 * shows. The systems add VAT themselves, so the draft is read back before
 * anything is booked or sent.
 */
import { round2 } from "@/lib/einvoice/model";
import { isDateStr } from "@/lib/time/copenhagen";
import {
  type InvoicePdfTotals,
  type InvoicePdfTotalsInput,
  invoicePdfTotals,
} from "./pdf-totals";
import type { AccountingProviderId } from "./provider-vat";

export interface CheckedAmounts {
  net: number;
  vat: number;
  total: number;
  currency: string;
}

/** The same amounts as a provider answers them; a field can be missing. */
export type ReadAmounts = {
  [K in keyof CheckedAmounts]: CheckedAmounts[K] | undefined;
};

/** An invoice's amounts as they were read in the accounting system. */
export interface ReadInvoice {
  amounts: ReadAmounts;
  /** Dinero: how many lines have VAT that was rounded. */
  productLines?: number;
  /** YYYY-MM-DD; missing when it was not answered, or cannot be read. */
  dueDate?: string;
}

/**
 * The calendar date an accounting system answered. Anything else counts as no
 * answer, so the date we know is used and no reminder goes out because of it.
 */
export function readDueDate(value: unknown): string | undefined {
  const date = typeof value === "string" ? value.slice(0, 10) : "";
  return isDateStr(date) ? date : undefined;
}

export interface AmountDifference {
  field: keyof CheckedAmounts;
  invoice: number | string;
  provider: number | string;
}

const toOre = (amount: number) => Math.round(round2(amount) * 100);

/** Every difference, to the øre; null when the answer lacks an amount. */
export function amountDifferences(
  invoice: CheckedAmounts,
  provider: ReadAmounts,
): AmountDifference[] | null {
  const differences: AmountDifference[] = [];
  for (const field of ["net", "vat", "total"] as const) {
    const actual = provider[field];
    if (typeof actual !== "number" || !Number.isFinite(actual)) return null;
    if (toOre(actual) !== toOre(invoice[field])) {
      differences.push({ field, invoice: invoice[field], provider: actual });
    }
  }
  if (!provider.currency) return null;
  if (provider.currency !== invoice.currency) {
    differences.push({
      field: "currency",
      invoice: invoice.currency,
      provider: provider.currency,
    });
  }
  return differences;
}

/** An invoice with ordinary 25 % VAT, whose amounts may be rounded apart. */
export const isOrdinary = (totals: InvoicePdfTotals) =>
  totals.showVat && !totals.vatNote && totals.vatRate === 25;

/**
 * How many øre VAT and total may differ in Dinero, which rounds the VAT of
 * every line while the PDF rounds the whole invoice: half an øre per line,
 * rounded down, but always one (docs/integrations/accounting-vat.md).
 */
export const dineroRoundingLimit = (productLines: number) =>
  Math.max(1, Math.floor(productLines / 2));

/**
 * The two systems only rounded differently: VAT and total differ by at most
 * `limit` øre, and net by one. Net is the sum of the lines, which are sent
 * with the PDF's own amounts in whole øre (providerInvoiceLines).
 */
export function isRoundingDifference(
  differences: AmountDifference[],
  limit = 1,
): boolean {
  return differences.every(
    ({ field, invoice, provider }) =>
      typeof invoice === "number" &&
      typeof provider === "number" &&
      Math.abs(toOre(provider) - toOre(invoice)) <=
        (field === "net" ? 1 : limit),
  );
}

/** Dinero rounds per line; Billy and e-conomic the document, like the PDF. */
export const roundingLimit = (
  provider: AccountingProviderId,
  productLines = 0,
) => (provider === "dinero" ? dineroRoundingLimit(productLines) : 1);

export const toAmounts = (totals: InvoicePdfTotals): CheckedAmounts => ({
  net: totals.subtotal,
  vat: totals.vatAmount,
  total: totals.total,
  currency: totals.currency,
});

/**
 * The differences between an invoice and the accounting system that are more
 * than the rounding an ordinary 25 % invoice may have (see checkDraft). Null
 * when the answer lacks an amount.
 */
export function realDifferences(
  provider: AccountingProviderId,
  totals: InvoicePdfTotals,
  there: ReadInvoice,
): AmountDifference[] | null {
  const differences = amountDifferences(toAmounts(totals), there.amounts);
  return differences &&
    isOrdinary(totals) &&
    isRoundingDifference(
      differences,
      roundingLimit(provider, there.productLines),
    )
    ? []
    : differences;
}

/** Two amounts that are the same apart from one øre. */
export function isOneOreOrLess(amount: number | undefined): boolean {
  return typeof amount === "number" && Math.abs(toOre(amount)) <= 1;
}

/** The columns that say what the customer was asked to pay. */
export type InvoicedAmount = Pick<
  InvoicePdfTotalsInput["invoice"],
  "amount" | "vatTreatment" | "issuedVatRate" | "issuedVatRegistered"
>;

/**
 * How many øre more than the customer was asked to pay the invoice was booked
 * with, when that is only rounding (see checkDraft), else 0. `limit` is for
 * ordinary 25 % invoices; others get one øre. Invoices from before the issued
 * values were kept are taken as ordinary. A credit note, which e-conomic books
 * with a negative total, is not paid by the customer and gets 0.
 */
export function bookedRounding(
  invoice: InvoicedAmount,
  bookedTotal: number | undefined,
  limit = 1,
): number {
  if (
    typeof bookedTotal !== "number" ||
    !Number.isFinite(bookedTotal) ||
    bookedTotal <= 0
  ) {
    return 0;
  }
  const totals = invoicePdfTotals({
    invoice,
    companyProfile: { vatRegistered: true },
  });
  const ore = toOre(bookedTotal) - toOre(totals.total);
  return Math.abs(ore) <= (isOrdinary(totals) ? limit : 1) ? ore : 0;
}

/**
 * Whether a customer has paid at least what the invoice says, although the
 * accounting system still shows the rounding difference as open.
 */
export function isPaidButRounding(
  rounding: number,
  remaining: number | undefined,
): boolean {
  return (
    rounding !== 0 &&
    typeof remaining === "number" &&
    toOre(remaining) <= rounding
  );
}

/**
 * Billy and Dinero have a document type for credit notes, whose sign their
 * documentation does not state, so only the size is compared there.
 */
export function withoutSign<T extends ReadAmounts>(amounts: T): T {
  const size = (n: number | undefined) =>
    n === undefined ? undefined : Math.abs(n);
  return {
    ...amounts,
    net: size(amounts.net),
    vat: size(amounts.vat),
    total: size(amounts.total),
  };
}
