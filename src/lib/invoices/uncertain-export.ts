import { and, desc, eq, or, sql } from "drizzle-orm";
import type { db as dbType } from "@/lib/db";
import { integrationSyncLogs } from "@/lib/db/schema";
import { IntegrationError } from "@/lib/integrations/base";
import { lineMoney, roundMoney } from "@/lib/money";
import {
  type InvoiceProvider,
  invoiceLogScope,
  type ProviderLogInvoice,
  providerInvoiceLogFilter,
} from "./provider-export-state";

/**
 * The draft may be in the accounting system without a link to it here
 * (createDraftOnce). The message tells the user what to do.
 */
export class DraftUncertainError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, { cause });
    this.name = "DraftUncertainError";
  }
}

/**
 * A create call with no usable answer (timeout, network error, 5xx): the
 * provider may have made the invoice. Export errors are logged with this, so
 * the next attempt looks for that invoice before it creates another.
 */
export function mayHaveSucceeded(error: unknown): boolean {
  if (error instanceof DraftUncertainError) return true;
  if (!(error instanceof IntegrationError)) return false;
  return (
    error.code === "NETWORK_ERROR" ||
    error.statusCode === 408 ||
    (error.statusCode !== undefined && error.statusCode >= 500)
  );
}

/** Has an export of the invoice ended without an answer since it last worked? */
export async function hadUncertainExport(
  db: Pick<typeof dbType, "select">,
  provider: InvoiceProvider | "economic",
  invoice: ProviderLogInvoice,
): Promise<boolean> {
  const [last] = await db
    .select({ status: integrationSyncLogs.status })
    .from(integrationSyncLogs)
    .where(
      and(
        invoiceLogScope(invoice),
        providerInvoiceLogFilter(provider, "export_invoice", {
          invoiceId: invoice.id,
        }),
        or(
          eq(integrationSyncLogs.status, "success"),
          sql`${integrationSyncLogs.metadata} @> '{"uncertain":true}'::jsonb`,
        ),
      ),
    )
    .orderBy(desc(integrationSyncLogs.createdAt))
    .limit(1);
  return last?.status === "error";
}

/**
 * Net total of the lines being exported, to recognise an earlier draft. The
 * provider may round each line to øre or only the total, so both count.
 */
export function sameNetAmount(
  lines: Array<{ quantity: number; price: number }>,
  amount: number | undefined,
): boolean {
  if (amount === undefined) return false;
  const perLine = roundMoney(
    lines.reduce((sum, l) => sum + lineMoney(l.quantity, l.price), 0),
  );
  const onTotal = lines.reduce((sum, l) => sum + l.quantity * l.price, 0);
  return [perLine, onTotal].some((total) => Math.abs(total - amount) < 0.015);
}
