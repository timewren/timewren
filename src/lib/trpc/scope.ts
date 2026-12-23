import { eq, type SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";

/**
 * Tenant scope for a table with both columns: rows of the active organisation,
 * or the user's own rows when there is none.
 */
export function ownedBy(
  table: { organizationId: PgColumn; userId: PgColumn },
  { orgId, userId }: { orgId: string | null | undefined; userId: string },
): SQL {
  return orgId ? eq(table.organizationId, orgId) : eq(table.userId, userId);
}
