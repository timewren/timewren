/**
 * A draft that is booked, approved or sent in Billy, Dinero or e-conomic
 * becomes sent in TimeTrack. Only drafts exported since this rule existed
 * follow: the export leaves a mark in its `link_invoice_draft` log, and a draft
 * without one is never changed.
 */
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { tr } from "@/i18n/server-text";
import type { db as dbType } from "@/lib/db";
import {
  clients,
  integrationSyncLogs,
  invoiceLines,
  invoices,
  users,
} from "@/lib/db/schema";
import {
  addDaysToDateStr,
  copenhagenToday,
  toCopenhagenDateStr,
} from "@/lib/time/copenhagen";
import { invoiceLabel } from "./invoice-label";
import { issuedValues } from "./issued-values";
import { loadMissingPriceLines } from "./missing-prices";
import { ensureRealInvoiceNumber } from "./numbering";
import { invoicePdfTotals } from "./pdf-totals";
import {
  type AmountDifference,
  isOneOreOrLess,
  type ReadInvoice,
  realDifferences,
} from "./provider-check";
import { describeDifferences } from "./provider-export";
import { hasLink, type ProviderLink } from "./provider-link";
import { type AccountingProviderId, PROVIDER_NAMES } from "./provider-vat";
import {
  FRIENDLY_REMINDER_DAYS_BEFORE,
  RYKKER_INTERVAL_DAYS,
} from "./reminder-rules";

type Database = typeof dbType;
type InvoiceRow = typeof invoices.$inferSelect;

type LinkedInvoice = Pick<
  InvoiceRow,
  | "id"
  | "kind"
  | "billyInvoiceId"
  | "dineroInvoiceGuid"
  | "economicDraftInvoiceNumber"
>;

export const LINK_OPERATION = "link_invoice_draft";
const SENT_OPERATION = "mark_invoice_sent";
const FOLLOW_OPERATION = "follow_invoice";

/**
 * The mark in the link log. `dueDate` (YYYY-MM-DD) is the one we sent, until the
 * accounting system's own is read (saveExportedDueDate).
 */
export const followMark = (dueDate?: string) => ({
  followsStatus: true,
  ...(dueDate && { dueDate }),
});

const linkedId = (provider: AccountingProviderId, invoice: LinkedInvoice) =>
  provider === "billy"
    ? invoice.billyInvoiceId
    : provider === "dinero"
      ? invoice.dineroInvoiceGuid
      : invoice.economicDraftInvoiceNumber;

const loggedInvoiceId = sql<string>`${integrationSyncLogs.metadata}->>'invoiceId'`;

/** Provider, invoice and external id -> the due date in the mark. */
export type FollowedExports = Map<string, string | undefined>;

const followKey = (
  provider: string,
  invoiceId: string,
  externalId: string | number,
) => `${provider}:${invoiceId}:${externalId}`;

/** The marked exports of the invoices, which must share organization or owner. */
export async function loadFollowedExports(
  db: Pick<Database, "select">,
  rows: Pick<InvoiceRow, "id" | "userId" | "organizationId">[],
): Promise<FollowedExports> {
  if (rows.length === 0) return new Map();
  const [{ organizationId, userId }] = rows;
  const logs = await db
    .select({
      provider: integrationSyncLogs.integrationType,
      metadata: integrationSyncLogs.metadata,
    })
    .from(integrationSyncLogs)
    .where(
      and(
        organizationId
          ? eq(integrationSyncLogs.organizationId, organizationId)
          : eq(integrationSyncLogs.userId, userId),
        eq(integrationSyncLogs.operation, LINK_OPERATION),
        sql`${integrationSyncLogs.metadata} @> '{"followsStatus":true}'::jsonb`,
        inArray(
          loggedInvoiceId,
          rows.map((row) => row.id),
        ),
      ),
    );
  return new Map(
    logs.map(({ provider, metadata }) => {
      const link = metadata as {
        invoiceId: string;
        externalId: string | number;
        dueDate?: string;
      };
      return [
        followKey(provider, link.invoiceId, link.externalId),
        link.dueDate,
      ];
    }),
  );
}

/** Whether the invoice's current link is a marked export. Never a credit note. */
export function isFollowed(
  followed: FollowedExports,
  provider: AccountingProviderId,
  invoice: LinkedInvoice,
): boolean {
  const externalId = linkedId(provider, invoice);
  return (
    invoice.kind === "invoice" &&
    externalId !== null &&
    followed.has(followKey(provider, invoice.id, externalId))
  );
}

export interface FollowResult {
  sent: boolean;
  /**
   * Why a followed draft was not marked: what differs, "unread" when the
   * accounting system did not answer with every amount, or "priceMissing" when
   * a line still needs a price.
   */
  blocked?: AmountDifference[] | "unread" | "priceMissing";
}

/**
 * Marks an exported draft as sent, with the number, dates and locked VAT it
 * gets when the user marks it. The caller has seen that it is booked in the
 * accounting system, and passes the amounts it has there and the link it asked
 * with. The row is locked and must still be a draft with that link, so a status
 * set meanwhile is never overwritten, and an answer about an earlier export
 * never marks a new one.
 *
 * Sent locks the amounts, and the PDF and the reminders claim them. So net,
 * VAT, total and currency, with the values that are about to be locked, must be
 * the booked ones, apart from the rounding the export allows. Else it stays a
 * draft.
 *
 * Sends no mail and no `invoice.sent` webhook: the user did not mark it here.
 * Automatic reminders wait (see reminderHold).
 */
export async function markExportedInvoiceSent(
  db: Pick<Database, "transaction">,
  link: ProviderLink,
  invoiceId: string,
  there: ReadInvoice,
): Promise<FollowResult> {
  const { provider } = link;
  return db.transaction(async (tx) => {
    const [invoice] = await tx
      .select()
      .from(invoices)
      .where(and(eq(invoices.id, invoiceId), hasLink(link)))
      .for("update");
    if (invoice?.status !== "draft") return { sent: false };
    const followed = await loadFollowedExports(tx, [invoice]);
    if (!isFollowed(followed, provider, invoice)) return { sent: false };
    const externalId = linkedId(provider, invoice) as string | number;
    if ((await loadMissingPriceLines(tx, invoice.id)).length > 0) {
      return { sent: false, blocked: "priceMissing" };
    }

    // Read once: the values that are compared are the ones that are locked.
    const issued = await issuedValues(tx, invoice, invoice.userId);
    const lines = await tx
      .select({ amount: invoiceLines.amount })
      .from(invoiceLines)
      .where(eq(invoiceLines.invoiceId, invoice.id));
    const differences = realDifferences(
      provider,
      invoicePdfTotals({ invoice: { ...invoice, ...issued, lines } }),
      there,
    );
    if (!differences) return { sent: false, blocked: "unread" };
    // The PDF adds up the lines; lists and reminders use the amount.
    const net = there.amounts.net as number;
    if (
      !differences.some(({ field }) => field === "net") &&
      !isOneOreOrLess(net - Number(invoice.amount))
    ) {
      differences.unshift({
        field: "net",
        invoice: Number(invoice.amount),
        provider: net,
      });
    }
    if (differences.length > 0) return { sent: false, blocked: differences };

    await ensureRealInvoiceNumber(
      tx,
      invoice,
      invoice.userId,
      invoice.organizationId,
    );
    await tx
      .update(invoices)
      .set({ status: "sent", ...issued, updatedAt: new Date() })
      .where(eq(invoices.id, invoice.id));
    await tx.insert(integrationSyncLogs).values({
      userId: invoice.userId,
      organizationId: invoice.organizationId,
      integrationType: provider,
      operation: SENT_OPERATION,
      status: "success",
      metadata: {
        invoiceId: invoice.id,
        externalId,
        ...reminderHold(
          issued.dueDate,
          there.dueDate ??
            followed.get(followKey(provider, invoice.id, externalId)),
        ),
      },
    });
    return { sent: true };
  });
}

/**
 * Tells the user in the activity log (Settings → Integrations) why a booked
 * invoice is still a draft. The syncs run again and again, so the same reason
 * is only written once.
 */
export async function logStaysDraft(
  db: Pick<Database, "select" | "insert">,
  provider: AccountingProviderId,
  invoiceId: string,
  blocked: NonNullable<FollowResult["blocked"]>,
) {
  const [invoice] = await db
    .select({
      invoiceNumber: invoices.invoiceNumber,
      clientName: clients.name,
      userId: invoices.userId,
      organizationId: invoices.organizationId,
      locale: users.locale,
    })
    .from(invoices)
    .innerJoin(users, eq(users.id, invoices.userId))
    .innerJoin(clients, eq(clients.id, invoices.clientId))
    .where(eq(invoices.id, invoiceId));
  if (!invoice) return;
  const name = PROVIDER_NAMES[provider];
  const locale = invoice.locale ?? undefined;
  const values = {
    invoice: await invoiceLabel(invoice, locale),
    provider: name,
  };
  const errorMessage =
    blocked === "unread" || blocked === "priceMissing"
      ? await tr(
          "serverErrors",
          `integrations.staysDraft.${blocked}`,
          values,
          locale,
        )
      : await tr(
          "serverErrors",
          "integrations.staysDraft.differs",
          {
            ...values,
            differences: await describeDifferences(blocked, name, locale),
          },
          locale,
        );
  const [last] = await db
    .select({ errorMessage: integrationSyncLogs.errorMessage })
    .from(integrationSyncLogs)
    .where(
      and(
        eq(integrationSyncLogs.operation, FOLLOW_OPERATION),
        eq(integrationSyncLogs.integrationType, provider),
        eq(loggedInvoiceId, invoiceId),
      ),
    )
    .orderBy(desc(integrationSyncLogs.createdAt))
    .limit(1);
  if (last?.errorMessage === errorMessage) return;
  await db.insert(integrationSyncLogs).values({
    userId: invoice.userId,
    organizationId: invoice.organizationId,
    integrationType: provider,
    operation: FOLLOW_OPERATION,
    status: "error",
    itemsFailed: 1,
    errorMessage,
    metadata: { invoiceId },
  });
}

/**
 * markExportedInvoiceSent for the export and the syncs: when the draft stays a
 * draft because of its amounts, the user can see why.
 */
export async function followBookedInvoice(
  db: Pick<Database, "transaction" | "select" | "insert">,
  link: ProviderLink,
  invoiceId: string,
  there: ReadInvoice,
): Promise<FollowResult> {
  const result = await markExportedInvoiceSent(db, link, invoiceId, there);
  if (result.blocked) {
    await logStaysDraft(db, link.provider, invoiceId, result.blocked);
  }
  return result;
}

/** What the reminder and overdue crons must know about such an invoice. */
export interface ReminderHold {
  /** The client's due date, when it is later than the one in TimeTrack. */
  dueDate?: string;
  /** No automatic reminder or overdue mark before this day. */
  holdUntil?: string;
}

/**
 * The client got the invoice from the accounting system, so its later due date
 * counts. An invoice that is due, or so nearly that the friendly reminder would
 * go out at once, waits as long as there is between two reminders: the user
 * must have time to see that it is sent now.
 */
export function reminderHold(
  ours: Date | null,
  theirs: string | undefined,
  today: string = copenhagenToday(),
): ReminderHold {
  if (!ours) return {};
  const own = toCopenhagenDateStr(ours);
  const later = theirs && theirs > own ? theirs : undefined;
  const soon = addDaysToDateStr(today, FRIENDLY_REMINDER_DAYS_BEFORE);
  return {
    ...(later && { dueDate: later }),
    ...((later ?? own) <= soon && {
      holdUntil: addDaysToDateStr(today, RYKKER_INTERVAL_DAYS),
    }),
  };
}

/** The holds of the invoices that were marked as sent by an export. */
export async function loadReminderHolds(
  db: Pick<Database, "select">,
  invoiceIds: string[],
): Promise<Map<string, ReminderHold>> {
  if (invoiceIds.length === 0) return new Map();
  const logs = await db
    .select({
      invoiceId: loggedInvoiceId,
      metadata: integrationSyncLogs.metadata,
    })
    .from(integrationSyncLogs)
    .where(
      and(
        eq(integrationSyncLogs.operation, SENT_OPERATION),
        inArray(loggedInvoiceId, invoiceIds),
      ),
    );
  return new Map(
    logs.map(({ invoiceId, metadata }) => [
      invoiceId,
      metadata as ReminderHold,
    ]),
  );
}

/** SQL: the invoice is not held back from being overdue on `today`. */
export const notHeldBack = (today: string) => sql`NOT EXISTS (
  SELECT 1 FROM ${integrationSyncLogs}
  WHERE ${integrationSyncLogs.operation} = ${SENT_OPERATION}
    AND ${loggedInvoiceId} = ${invoices.id}::text
    AND (${integrationSyncLogs.metadata}->>'dueDate' >= ${today}
      OR ${integrationSyncLogs.metadata}->>'holdUntil' > ${today})
)`;
