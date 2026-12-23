import { and, asc, eq, inArray, isNull, ne, or } from "drizzle-orm";
import { db } from "@/lib/db";
import { invoices, members, users } from "@/lib/db/schema";

type AccountingSource = "billy" | "dinero";

/**
 * Every user connected to the accounting account, oldest first. The account
 * id is not unique: colleagues, or one person with two logins, can connect
 * the same account.
 */
export async function findConnectedUserIds(
  source: AccountingSource,
  accountId: string,
): Promise<string[]> {
  const rows = await db.query.users.findMany({
    where: eq(
      source === "billy"
        ? users.billyOrganizationId
        : users.dineroOrganizationId,
      accountId,
    ),
    columns: { id: true },
    orderBy: [asc(users.createdAt), asc(users.id)],
  });
  return rows.map((row) => row.id);
}

/**
 * The invoices linked to the provider's invoice, in any organization a
 * connected user is a member of. A colleague may have exported the invoice
 * through the connected user's account, so the match is org-wide. Solo
 * invoices (no organization) and the invoices of a user without memberships
 * match on their owner.
 *
 * More than one match is possible, since two workspaces can link the same
 * provider invoice. They all describe that invoice, so the caller updates
 * each of them. `connectedUserId` is a connected user with access to the
 * invoice, for the sync log.
 *
 * Deleted invoices keep their external id but never match: deleted is a final
 * state. Drafts do match, unlike in the invoice-sync cron: an export can
 * approve the invoice at the provider while it is still a draft here, and
 * then this payment event is what marks it paid.
 */
export async function findLinkedInvoices(
  source: AccountingSource,
  externalInvoiceId: string,
  connectedUserIds: string[],
) {
  const memberships = await db.query.members.findMany({
    where: inArray(members.userId, connectedUserIds),
    columns: { userId: true, organizationId: true },
  });
  const orgIds = [...new Set(memberships.map((m) => m.organizationId))];
  const withoutOrg = connectedUserIds.filter(
    (id) => !memberships.some((m) => m.userId === id),
  );

  const rows = await db.query.invoices.findMany({
    where: and(
      eq(
        source === "billy"
          ? invoices.billyInvoiceId
          : invoices.dineroInvoiceGuid,
        externalInvoiceId,
      ),
      // status is nullable, and NULL <> 'deleted' is not true
      or(isNull(invoices.status), ne(invoices.status, "deleted")),
      or(
        inArray(invoices.organizationId, orgIds),
        and(
          isNull(invoices.organizationId),
          inArray(invoices.userId, connectedUserIds),
        ),
        inArray(invoices.userId, withoutOrg),
      ),
    ),
    columns: {
      id: true,
      userId: true,
      invoiceNumber: true,
      status: true,
      organizationId: true,
    },
    orderBy: [asc(invoices.createdAt), asc(invoices.id)],
  });

  return rows.map(({ userId, organizationId, ...invoice }) => ({
    ...invoice,
    connectedUserId:
      connectedUserIds.find((id) =>
        memberships.some(
          (m) => m.userId === id && m.organizationId === organizationId,
        ),
      ) ?? userId,
  }));
}
