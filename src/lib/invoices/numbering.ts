import { eq, sql } from "drizzle-orm";
import { invoices } from "@/lib/db/schema";
import { formatInvoiceSequence } from "@/lib/org/region";
import { getOrgRegion } from "@/lib/org/region.server";
import { DRAFT_NUMBER_PREFIXES, isDraftInvoiceNumber } from "./draft-number";

/**
 * Compute the next "INV-NNN" invoice number for a given user or org.
 *
 * When `orgId` is provided the sequence is scoped to the organization so all
 * members share one sequential numbering. Falls back to per-user scope.
 *
 * Finds the maximum trailing integer across all existing invoice numbers
 * (regardless of prefix: "INV-042", "2025-042" and "0042" all contribute 42).
 * This is robust to:
 * - Backdated imports: ordering is by numeric suffix, not createdAt.
 * - Custom formats in imports: regex extracts any trailing digits.
 * - Garbage values: rows without trailing digits contribute 0.
 *
 * Concurrency is handled by a per-user/org transaction advisory lock plus the
 * existing unique constraint as a last-resort collision guard. Callers must
 * already be inside a transaction.
 */
export async function computeNextInvoiceNumber(
  // biome-ignore lint/suspicious/noExplicitAny: drizzle tx typing is complex
  tx: any,
  userId: string,
  orgId?: string | null,
): Promise<string> {
  // Serialize concurrent invoice creation for this user/org inside the current
  // transaction. hashtextextended returns a stable bigint for any text.
  const scopeKey = orgId || userId;
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${scopeKey}, 0))`,
  );

  // When orgId is available, scope exclusively to the org so each organization
  // gets its own independent invoice number sequence. Pre-org invoices
  // (organization_id = null) are excluded — they belong to a different scope.
  // When there is no org, fall back to per-user scope (backwards compatible).
  // Kladder (alle sprogs præfikser, fund 18) forbruger ikke numre.
  const notDraft = sql.join(
    DRAFT_NUMBER_PREFIXES.map(
      (prefix) => sql`AND invoice_number NOT LIKE ${`${prefix}%`}`,
    ),
    sql` `,
  );
  const result = orgId
    ? await tx.execute(sql`
        SELECT COALESCE(
          MAX(CAST(SUBSTRING(invoice_number FROM '(\\d+)$') AS INTEGER)),
          0
        )::int AS max_num
        FROM invoices
        WHERE organization_id = ${orgId}
          ${notDraft}
      `)
    : await tx.execute(sql`
        SELECT COALESCE(
          MAX(CAST(SUBSTRING(invoice_number FROM '(\\d+)$') AS INTEGER)),
          0
        )::int AS max_num
        FROM invoices
        WHERE user_id = ${userId}
          ${notDraft}
      `);

  // postgres-js returns rows directly as an array
  const rows = result as { max_num: number }[];
  const maxNumber = rows[0]?.max_num ?? 0;
  // Præfikset følger organisationen: "INV-001" som før, en dansk
  // organisation oprettet efter runde 2 løbenumre uden præfiks (fund 11).
  return formatInvoiceSequence(await getOrgRegion(tx, orgId), maxNumber + 1);
}

/**
 * Tildel det rigtige, fortlobende fakturanummer ved udstedelse (#196).
 * Kladder baerer et UDKAST-placeholder; forst her forbruges et nummer af
 * serien. No-op for fakturaer der allerede har et rigtigt nummer
 * (grandfathered kladder / gensend). Skal koeres i en transaktion.
 */
export async function ensureRealInvoiceNumber(
  // biome-ignore lint/suspicious/noExplicitAny: drizzle tx typing is complex
  tx: any,
  invoice: { id: string; invoiceNumber: string },
  userId: string,
  orgId?: string | null,
): Promise<string> {
  if (!isDraftInvoiceNumber(invoice.invoiceNumber)) {
    return invoice.invoiceNumber;
  }
  const invoiceNumber = await computeNextInvoiceNumber(tx, userId, orgId);
  await tx
    .update(invoices)
    .set({ invoiceNumber, updatedAt: new Date() })
    .where(eq(invoices.id, invoice.id));
  return invoiceNumber;
}
