import { and, eq, isNull, ne } from "drizzle-orm";
import type { db as dbType } from "@/lib/db";
import { invoices } from "@/lib/db/schema";
import { loadIssuedVatValues } from "@/lib/invoices/issued-values";
import { loadMissingPriceLines } from "@/lib/invoices/missing-prices";
import { isOneOreOrLess } from "@/lib/invoices/provider-check";
import { hasLink, type ProviderLink } from "@/lib/invoices/provider-link";
import { emitWebhookEvent } from "@/lib/webhooks/events";

/**
 * Markér en faktura betalt og send `invoice.paid`-webhooken (#1110).
 *
 * Fælles vej for regnskabssync (cron, Billy/Dinero-webhooks) og de manuelle
 * "tjek status"-knapper, som før satte status uden at sende eventet.
 * Opdateringen er vagtet med `status <> 'paid'`, så en faktura der allerede
 * er betalt (fx af en samtidig cron-kørsel og webhook) ikke ændres og ikke
 * annonceres to gange, og med `status = previousStatus`, så en faktura der er
 * slettet eller ændret siden kalderen læste den, ikke overskrives (samme
 * mønster som lockInvoiceStatus). Returnerer den opdaterede faktura, eller
 * null hvis intet blev ændret.
 *
 * `link` er det link, regnskabsprogrammet blev spurgt med. Har fakturaen fået
 * et andet, mens svaret var undervejs, handler svaret ikke om den, og intet
 * ændres.
 *
 * En kladde låses, mens dens beløb og moms læses, og den betales. `netThere` er
 * nettobeløbet i regnskabsprogrammet: er kladdens et andet, ændres intet. Det
 * gør der heller ikke, når en af kladdens linjer mangler en pris.
 *
 * Webhooken sendes til fakturaens ejer/org, ikke den der udløste synken.
 */
export async function markInvoicePaid(
  db: Pick<typeof dbType, "update" | "transaction">,
  params: {
    invoiceId: string;
    link: ProviderLink;
    paidDate: Date;
    previousStatus: string | null;
    netThere?: number;
  },
) {
  const save = async (
    tx: Pick<typeof dbType, "update">,
    issued?: Awaited<ReturnType<typeof loadIssuedVatValues>>,
  ) => {
    const [row] = await tx
      .update(invoices)
      .set({
        status: "paid",
        ...issued,
        paidDate: params.paidDate,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(invoices.id, params.invoiceId),
          hasLink(params.link),
          // `status <> 'paid'` er NULL for status NULL, så den gren vagtes alene
          params.previousStatus === null
            ? isNull(invoices.status)
            : and(
                ne(invoices.status, "paid"),
                eq(invoices.status, params.previousStatus),
              ),
        ),
      )
      .returning();
    return row;
  };

  // En kladde, der er eksporteret og betalt i regnskabsprogrammet, er
  // udstedt dér: lås dens værdier som ved enhver anden udstedelse.
  const updated =
    params.previousStatus === "draft"
      ? await db.transaction(async (tx) => {
          const [draft] = await tx
            .select()
            .from(invoices)
            .where(and(eq(invoices.id, params.invoiceId), hasLink(params.link)))
            .for("update");
          if (
            draft?.status !== "draft" ||
            (params.netThere !== undefined &&
              !isOneOreOrLess(params.netThere - Number(draft.amount))) ||
            (await loadMissingPriceLines(tx, draft.id)).length > 0
          ) {
            return undefined;
          }
          return save(tx, await loadIssuedVatValues(tx, draft));
        })
      : await save(db);

  if (!updated) return null;

  emitWebhookEvent({
    userId: updated.userId,
    orgId: updated.organizationId,
    eventType: "invoice.paid",
    eventId: updated.id,
    data: { invoice: updated, previousStatus: params.previousStatus },
    clientId: updated.clientId,
  });

  return updated;
}
