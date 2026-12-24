import { and, eq, isNull, type SQL } from "drizzle-orm";
import type { db as dbType } from "@/lib/db";
import { invoices } from "@/lib/db/schema";

/**
 * The link an answer from an accounting system was asked with. The invoice can
 * get another link while the answer is on its way, and then the answer is about
 * something else. So whatever is saved because of it must still have this link.
 *
 * e-conomic numbers drafts and booked invoices in separate series, so the two
 * numbers are never compared with each other.
 */
export type ProviderLink =
  | { provider: "billy" | "dinero"; externalId: string }
  | {
      provider: "economic";
      draftNumber: number | null;
      bookedNumber: number | null;
    };

/**
 * SQL: the invoice has this link. In an UPDATE or SELECT ... FOR UPDATE it is
 * checked on the locked row. An e-conomic invoice is known by its draft number,
 * which stays when it is booked, and by the booked number only without one.
 */
export function hasLink(link: ProviderLink): SQL | undefined {
  if (link.provider !== "economic") {
    return eq(
      link.provider === "billy"
        ? invoices.billyInvoiceId
        : invoices.dineroInvoiceGuid,
      link.externalId,
    );
  }
  if (link.draftNumber !== null) {
    return eq(invoices.economicDraftInvoiceNumber, link.draftNumber);
  }
  return and(
    isNull(invoices.economicDraftInvoiceNumber),
    link.bookedNumber === null
      ? isNull(invoices.economicInvoiceNumber)
      : eq(invoices.economicInvoiceNumber, link.bookedNumber),
  );
}

/**
 * Saves the number the invoice was booked with in e-conomic. `invoice` is the
 * row e-conomic was asked with. Resolves its link, or null when the invoice has
 * another link now: then the answer must not be used.
 */
export async function saveEconomicBookedNumber(
  db: Pick<typeof dbType, "update">,
  invoice: Pick<
    typeof invoices.$inferSelect,
    "id" | "economicDraftInvoiceNumber" | "economicInvoiceNumber"
  >,
  bookedNumber: number,
): Promise<ProviderLink | null> {
  const asked = {
    provider: "economic",
    draftNumber: invoice.economicDraftInvoiceNumber,
    bookedNumber: invoice.economicInvoiceNumber,
  } as const;
  if (bookedNumber === asked.bookedNumber) return asked;
  const saved = await db
    .update(invoices)
    .set({ economicInvoiceNumber: bookedNumber, updatedAt: new Date() })
    .where(and(eq(invoices.id, invoice.id), hasLink(asked)))
    .returning({ id: invoices.id });
  return saved.length > 0 ? { ...asked, bookedNumber } : null;
}
