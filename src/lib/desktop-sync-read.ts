import { and, eq, gte, inArray, isNull, or, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  clients,
  invoiceLines,
  invoices,
  prepaidPackages,
  projects,
  timeEntries,
} from "@/lib/db/schema";
import { readSyncTombstones } from "@/lib/desktop-sync-tombstones";
import {
  accessSatisfies,
  resolveModuleAccess,
} from "@/lib/permissions/role-access";
import { getAccessibleClientIds } from "@/lib/trpc/routers/clientAccess";

interface SyncEntity {
  type: string;
  action: "create" | "update" | "delete";
  data: Record<string, unknown>;
}

// Full and incremental sync differ only in timestamps and deletion notices.
export async function readDesktopEntities(
  userId: string,
  orgId: string | null,
  since?: Date,
): Promise<SyncEntity[]> {
  const [ids, invoiceAccess, packageAccess] = orgId
    ? await Promise.all([
        getAccessibleClientIds(db, userId, orgId),
        resolveModuleAccess(db, userId, orgId, "invoices"),
        resolveModuleAccess(db, userId, orgId, "klippekort"),
      ])
    : ([null, "write", "write"] as const);
  const showInvoices = accessSatisfies(invoiceAccess, "read");
  const showPackages = accessSatisfies(packageAccess, "read");
  const entities: SyncEntity[] = [];
  function append(type: string, rows: Record<string, unknown>[]) {
    for (const data of rows) {
      entities.push({
        type,
        action:
          !since || (data.createdAt as Date) >= since ? "create" : "update",
        data,
      });
    }
  }

  // clients.list and projects.list are available to the time picker.
  append(
    "client",
    await db
      .select()
      .from(clients)
      .where(
        and(
          orgId
            ? eq(clients.organizationId, orgId)
            : eq(clients.userId, userId),
          ids !== null ? inArray(clients.id, ids) : undefined,
          since && gte(clients.updatedAt, since),
        ),
      ),
  );
  append(
    "project",
    await db
      .select()
      .from(projects)
      .where(
        and(
          orgId
            ? eq(projects.organizationId, orgId)
            : eq(projects.userId, userId),
          ids !== null
            ? or(isNull(projects.clientId), inArray(projects.clientId, ids))
            : undefined,
          since && gte(projects.updatedAt, since),
        ),
      ),
  );

  // Like time.list with onlyOwn, including entries linked through a project.
  const effectiveClient = sql`coalesce(${timeEntries.clientId}, (select p.client_id from projects p where p.id = ${timeEntries.projectId}))`;
  append(
    "time_entry",
    await db
      .select()
      .from(timeEntries)
      .where(
        and(
          eq(timeEntries.userId, userId),
          orgId ? eq(timeEntries.organizationId, orgId) : undefined,
          ids !== null
            ? or(isNull(effectiveClient), inArray(effectiveClient, ids))
            : undefined,
          since && gte(timeEntries.updatedAt, since),
        ),
      ),
  );

  if (showPackages) {
    append(
      "klippekort",
      await db
        .select()
        .from(prepaidPackages)
        .where(
          and(
            orgId
              ? eq(prepaidPackages.organizationId, orgId)
              : eq(prepaidPackages.userId, userId),
            ids !== null
              ? or(
                  isNull(prepaidPackages.clientId),
                  inArray(prepaidPackages.clientId, ids),
                )
              : undefined,
            since && gte(prepaidPackages.updatedAt, since),
          ),
        ),
    );
  }
  if (showInvoices) {
    const visibleInvoices = await db
      .select()
      .from(invoices)
      .where(
        and(
          orgId
            ? eq(invoices.organizationId, orgId)
            : eq(invoices.userId, userId),
          ids !== null ? inArray(invoices.clientId, ids) : undefined,
          since && gte(invoices.updatedAt, since),
        ),
      );
    for (const invoice of visibleInvoices) {
      append("invoice_draft", [invoice]);
      append(
        "invoice_line",
        await db
          .select()
          .from(invoiceLines)
          .where(eq(invoiceLines.invoiceId, invoice.id)),
      );
    }
  }

  if (!since) return entities;
  const liveIds = new Set(
    entities
      .filter((e) => !e.data.isArchived)
      .map((e) => `${e.type}:${e.data.id}`),
  );
  for (const deletion of await readSyncTombstones({
    db,
    userId,
    organizationId: orgId,
    sinceDate: since,
    clientIds: ids,
  })) {
    const { type, data } = deletion;
    if (liveIds.has(`${type}:${data.id}`)) continue;
    if ((type === "invoice_draft" || type === "invoice_line") && !showInvoices)
      continue;
    if (type === "klippekort" && !showPackages) continue;
    entities.push(deletion);
  }
  return entities;
}
