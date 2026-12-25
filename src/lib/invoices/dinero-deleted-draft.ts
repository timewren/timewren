import { tr } from "@/i18n/server-text";
import type { db as dbType } from "@/lib/db";
import type { invoices } from "@/lib/db/schema";
import { isRateLimited } from "@/lib/integrations/base";
import type { DineroIntegration } from "@/lib/integrations/dinero";
import {
  contactResolves,
  releaseMissingProviderLink,
} from "./provider-export-state";

type LinkedInvoice = Pick<
  typeof invoices.$inferSelect,
  | "id"
  | "userId"
  | "organizationId"
  | "kind"
  | "status"
  | "invoiceNumber"
  | "dineroInvoiceGuid"
>;

/**
 * Clears the link to a draft that Dinero says is deleted (isDeletedDineroDraft),
 * so the invoice can be exported again. Only for an invoice that is a draft in
 * TimeTrack too, and only when the connection is provably the company it was
 * exported to (canReleaseMissingProviderLink). A credit note's link is always
 * kept. Any error keeps the link, and a used quota (429) is thrown, so the caller
 * stops asking.
 * A sync passes one lookup of the company for all its invoices.
 * Resolves true when the link was cleared.
 */
export async function releaseDeletedDineroDraft(
  database: Pick<typeof dbType, "query" | "update">,
  dinero: DineroIntegration,
  invoice: LinkedInvoice,
  client: { updatedAt: Date; dineroId: string | null } | null | undefined,
  currentAccountId = () => dinero.getConnectedOrganizationId(),
): Promise<boolean> {
  const externalId = invoice.dineroInvoiceGuid;
  if (!externalId || invoice.kind !== "invoice" || invoice.status !== "draft") {
    return false;
  }
  try {
    const released = await releaseMissingProviderLink({
      database,
      provider: "dinero",
      invoice,
      client,
      externalId,
      currentAccountId,
      clientContactExists: () =>
        contactResolves(client?.dineroId, (id) => dinero.getContact(id)),
    });
    if (released) {
      console.warn(
        `[Dinero] The draft of invoice ${invoice.invoiceNumber} is deleted in Dinero — cleared dineroInvoiceGuid`,
      );
    }
    return released;
  } catch (error) {
    if (isRateLimited(error)) throw error;
    console.error(
      `[Dinero] Could not check the company of invoice ${invoice.id}:`,
      error,
    );
    return false;
  }
}

/** Tells the user why the link to a deleted draft was kept. */
export const deletedDraftKept = (
  invoice: Pick<LinkedInvoice, "kind" | "status">,
) =>
  tr("serverErrors", "integrations.dinero.deletedDraftKept", {
    reason:
      invoice.kind === "credit_note"
        ? "creditNote"
        : invoice.status === "draft"
          ? "company"
          : "issued",
  });
