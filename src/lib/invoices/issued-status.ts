/** Statuses of an invoice the client has received. Everything else is a draft. */
export const ISSUED_INVOICE_STATUSES = ["sent", "paid", "overdue"] as const;

export function isIssuedInvoiceStatus(status: string | null | undefined) {
  return (ISSUED_INVOICE_STATUSES as readonly string[]).includes(status ?? "");
}
