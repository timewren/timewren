import { tr } from "@/i18n/server-text";
import { isDraftInvoiceNumber } from "./draft-number";

/**
 * How a message starts with an invoice: "Faktura 2026-7", or for a draft, whose
 * placeholder number is shown nowhere else, "Kladden til Kunde ApS".
 */
export const invoiceLabel = (
  invoice: { invoiceNumber: string; clientName: string },
  locale?: string | null,
): Promise<string> =>
  isDraftInvoiceNumber(invoice.invoiceNumber)
    ? tr(
        "serverErrors",
        "integrations.draftFor",
        { client: invoice.clientName },
        locale,
      )
    : tr(
        "serverErrors",
        "integrations.invoiceNumbered",
        { number: invoice.invoiceNumber },
        locale,
      );
