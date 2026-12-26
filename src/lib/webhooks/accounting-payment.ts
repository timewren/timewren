import { and, eq } from "drizzle-orm";
import { tr } from "@/i18n/server-text";
import { db } from "@/lib/db";
import { clients, integrationSyncLogs, invoices, users } from "@/lib/db/schema";
import { formatCurrency } from "@/lib/format";
import { BillyIntegration } from "@/lib/integrations/billy";
import { DineroIntegration } from "@/lib/integrations/dinero";
import { getValidDineroToken } from "@/lib/integrations/dinero-oauth";
import {
  type FollowResult,
  isFollowed,
  loadFollowedExports,
  markExportedInvoiceSent,
} from "@/lib/invoices/follow-export";
import { invoiceLabel } from "@/lib/invoices/invoice-label";
import { markInvoicePaid } from "@/lib/invoices/mark-paid";
import { loadMissingPriceLines } from "@/lib/invoices/missing-prices";
import { isOneOreOrLess } from "@/lib/invoices/provider-check";
import { describeDifferences } from "@/lib/invoices/provider-export";
import { hasLink } from "@/lib/invoices/provider-link";
import { decrypt } from "@/lib/utils/encryption";
import type { findLinkedInvoices } from "./accounting-invoices";

type AccountingSource = "billy" | "dinero";
type LinkedInvoice = Awaited<ReturnType<typeof findLinkedInvoices>>[number];

/** The invoice as it is in Billy or Dinero, read with the user's connection. */
async function readThere(
  source: AccountingSource,
  externalId: string,
  invoice: typeof invoices.$inferSelect,
  connectedUserId: string,
) {
  const user = await db.query.users.findFirst({
    where: eq(users.id, connectedUserId),
    columns: {
      billyApiKey: true,
      dineroApiKey: true,
      dineroRefreshToken: true,
      dineroOrganizationId: true,
    },
  });
  if (source === "billy") {
    if (!user?.billyApiKey) {
      throw new Error("Billy is not connected");
    }
    return new BillyIntegration(decrypt(user.billyApiKey)).getInvoiceStatus(
      externalId,
      invoice,
    );
  }
  const apiKey = user?.dineroRefreshToken
    ? // @ts-expect-error - db type mismatch between drizzle versions
      (await getValidDineroToken(db, connectedUserId))?.accessToken
    : user?.dineroApiKey && decrypt(user.dineroApiKey);
  if (!apiKey || !user?.dineroOrganizationId || !invoice.dineroInvoiceGuid) {
    throw new Error("Dinero is not connected");
  }
  return new DineroIntegration(
    apiKey,
    user.dineroOrganizationId,
  ).getInvoiceStatus(externalId, "invoice", invoice);
}

const PROVIDER_NAME = { billy: "Billy", dinero: "Dinero" };

/**
 * Why a payment was not registered. No sync looks at a draft that does not
 * follow its export, so its texts only say to mark it by hand.
 */
type UnregisteredReason =
  | "paymentNotRead"
  | "paymentNotReadUnfollowed"
  | "paymentAmountDiffers"
  | "paymentAmountDiffersUnfollowed"
  | "paymentDiffers"
  | "paymentNotIssued"
  | "paymentPriceMissing";

/**
 * Tells the user in the activity log (Settings → Integrations) that a payment
 * was not registered. The provider gets 200 and may never send it again.
 */
async function logUnregisteredPayment(
  source: AccountingSource,
  draft: typeof invoices.$inferSelect,
  connectedUserId: string,
  reason: UnregisteredReason,
  /** The net amount there, when it was read. */
  netThere: number | undefined,
  blocked: FollowResult["blocked"],
) {
  const user = await db.query.users.findFirst({
    where: eq(users.id, connectedUserId),
    columns: { locale: true },
  });
  const client = await db.query.clients.findFirst({
    where: eq(clients.id, draft.clientId),
    columns: { name: true },
  });
  const money = (amount: number | string) =>
    formatCurrency(amount, { decimals: 2, suffix: "", locale: user?.locale });
  await db.insert(integrationSyncLogs).values({
    userId: connectedUserId,
    organizationId: draft.organizationId,
    integrationType: source,
    operation: "register_payment",
    status: "error",
    itemsFailed: 1,
    errorMessage: await tr(
      "serverErrors",
      `integrations.${reason}`,
      {
        invoice: await invoiceLabel(
          { ...draft, clientName: client?.name ?? "" },
          user?.locale,
        ),
        provider: PROVIDER_NAME[source],
        ...(netThere !== undefined && {
          there: money(netThere),
          here: money(draft.amount),
        }),
        ...(Array.isArray(blocked) && {
          differences: await describeDifferences(
            blocked,
            PROVIDER_NAME[source],
            user?.locale ?? undefined,
          ),
        }),
      },
      user?.locale,
    ),
    metadata: { invoiceId: draft.id },
  });
}

/**
 * Marks an invoice as paid when Billy or Dinero says it is. The payload does
 * not carry the amounts, so a draft is read there first: with another amount,
 * or when it cannot be read, it stays a draft, and the user is told. A draft
 * that follows its export is issued, with its number, before it is paid; VAT
 * and currency must be the same too. One exported before that rule is paid
 * without, as it always has been.
 *
 * `externalId` is the invoice the payment is for. An invoice that gets another
 * link meanwhile is not changed, and nothing is logged.
 *
 * Resolves false when the invoice stays a draft, or has another link.
 */
export async function settlePaidInvoice(
  source: AccountingSource,
  externalId: string,
  linked: LinkedInvoice,
  paidDate: Date,
): Promise<boolean> {
  const link = { provider: source, externalId };
  /** The invoice as it is now, if it still has the link. */
  const readLinked = () =>
    db.query.invoices.findFirst({
      where: and(eq(invoices.id, linked.id), hasLink(link)),
    });
  let previousStatus = linked.status;
  /** The net amount a draft without the mark must still have. */
  let mustMatch: number | undefined;
  if (linked.status === "draft") {
    const draft = await readLinked();
    if (!draft) return false;

    const follows = isFollowed(
      await loadFollowedExports(db, [draft]),
      source,
      draft,
    );
    let netThere: number | undefined;
    let blocked: FollowResult["blocked"];
    try {
      const there = await readThere(
        source,
        externalId,
        draft,
        linked.connectedUserId,
      );
      if (there.isBooked) {
        netThere = there.amounts.net;
        if (follows) {
          ({ blocked } = await markExportedInvoiceSent(
            db,
            link,
            draft.id,
            there,
          ));
        }
      }
    } catch (error) {
      console.error(
        `[${source}] could not check or issue the paid invoice ${draft.id}:`,
        error,
      );
    }

    // Read again: the user or a sync can have changed it at the same time.
    const now = await readLinked();
    if (!now) return false;
    if (now.status === "draft") {
      if ((await loadMissingPriceLines(db, now.id)).length > 0) {
        await logUnregisteredPayment(
          source,
          now,
          linked.connectedUserId,
          "paymentPriceMissing",
          netThere,
          blocked,
        );
        return false;
      }
      const sameAmount =
        netThere !== undefined && isOneOreOrLess(netThere - Number(now.amount));
      if (follows || !sameAmount) {
        const reason =
          netThere === undefined || blocked === "unread"
            ? "paymentNotRead"
            : !sameAmount
              ? "paymentAmountDiffers"
              : blocked
                ? "paymentDiffers"
                : "paymentNotIssued";
        await logUnregisteredPayment(
          source,
          now,
          linked.connectedUserId,
          follows ||
            reason === "paymentNotIssued" ||
            reason === "paymentDiffers"
            ? reason
            : `${reason}Unfollowed`,
          netThere,
          blocked,
        );
        return false;
      }
      mustMatch = netThere;
    } else if (now.status !== "sent" && now.status !== "overdue") {
      // Any other status was set by the user meanwhile, and is kept.
      return true;
    }
    previousStatus = now.status;
  }
  // + invoice.paid webhook (#1110)
  const paid = await markInvoicePaid(db, {
    invoiceId: linked.id,
    link,
    paidDate,
    previousStatus,
    netThere: mustMatch,
  });
  if (paid) return true;
  // The draft was changed after the check: check it again.
  if (mustMatch !== undefined) {
    return settlePaidInvoice(source, externalId, linked, paidDate);
  }
  return !!(await readLinked());
}
