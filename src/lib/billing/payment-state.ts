import type { AluntaInvoice } from "@/lib/alunta";
import { danishDay, loadSeatInvoices } from "./seat-payments";

/**
 * - `owed`: der er en ubetalt faktura, som er forfalden
 * - `paid`: den nuværende periode er betalt efter `since`, og intet er åbent
 * - `unclear`: fakturaerne afgør det ikke
 */
export type PaymentState = "owed" | "paid" | "unclear";

type BilledInvoice = AluntaInvoice & {
  is_cancelled?: boolean;
  outstanding?: number;
  paid_at?: string | null;
  invoice_lines?: {
    subscription_uuid?: string | null;
    period_start?: string | null;
    period_end?: string | null;
    is_proration?: boolean;
  }[];
};

/**
 * Skylder kunden for abonnementet? Aluntas status på abonnementet følger kun
 * datoerne, så svaret står på fakturaerne. Et afvist kort efterlader ikke altid
 * en faktura. At der ingen åben er, beviser derfor ikke, at der er betalt.
 * Kaster, hvis Alunta fejler.
 */
export async function loadPaymentState(
  customerUuid: string | null | undefined,
  subUuid: string,
  since: Date,
  now: Date = new Date(),
): Promise<PaymentState> {
  const invoices = await loadSeatInvoices(customerUuid);
  if (!invoices) return "unclear";
  const today = danishDay(now);
  let paid = false;
  let open = false;
  for (const invoice of invoices as BilledInvoice[]) {
    const lines = (invoice.invoice_lines ?? []).filter(
      (line) => line.subscription_uuid === subUuid,
    );
    if (lines.length === 0 || invoice.is_cancelled) continue;
    const { status, outstanding, paid_at } = invoice;
    if (status === "credited" || status === "creditnote") continue;
    if (status === "paid" || status === "overpaid") {
      const current = lines.some(
        (line) =>
          !line.is_proration &&
          !!line.period_start &&
          !!line.period_end &&
          line.period_start.slice(0, 10) <= today &&
          line.period_end.slice(0, 10) >= today,
      );
      if (outstanding !== 0) open = true;
      else if (current && paid_at && Date.parse(paid_at) >= since.getTime()) {
        paid = true;
      }
      continue;
    }
    // Er den ikke `overdue`, kan betalingen være på vej fra banken.
    if (status === "overdue" && (outstanding ?? 0) > 0) return "owed";
    open = true;
  }
  return paid && !open ? "paid" : "unclear";
}
