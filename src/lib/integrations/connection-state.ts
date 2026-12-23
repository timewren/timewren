import { and, desc, eq, inArray } from "drizzle-orm";
import type { db as dbType } from "@/lib/db";
import { integrationSyncLogs, members } from "@/lib/db/schema";

export type AccountingProvider = "billy" | "dinero" | "economic";

/** The sync log's `operation` for these rows. They are not syncs. */
export const CONNECTION_OPERATION = "connection";

/**
 * Whether the user must act on an accounting connection: "error" when the
 * provider refused the login, "success" when it worked again. Kept as rows in
 * the sync log, and only when the state changes, so a run every 15 minutes
 * does not fill the log. A temporary failure is neither.
 *
 * Never throws: the state is only for display, and a fault here must not stop
 * the sync or token refresh that reports it.
 */
export async function recordConnectionState(
  ...args: Parameters<typeof writeConnectionState>
): Promise<void> {
  try {
    await writeConnectionState(...args);
  } catch (error) {
    console.error("[connection-state] Could not save the state:", error);
  }
}

async function writeConnectionState(
  db: Pick<typeof dbType, "select" | "insert">,
  userId: string,
  provider: AccountingProvider,
  works: boolean,
  message: string | null = null,
): Promise<void> {
  const [last] = await db
    .select({ status: integrationSyncLogs.status })
    .from(integrationSyncLogs)
    .where(
      and(
        eq(integrationSyncLogs.userId, userId),
        eq(integrationSyncLogs.integrationType, provider),
        eq(integrationSyncLogs.operation, CONNECTION_OPERATION),
      ),
    )
    .orderBy(desc(integrationSyncLogs.createdAt))
    .limit(1);
  const status = works ? "success" : "error";
  // No row means that the connection has always worked.
  if ((last?.status ?? "success") === status) return;
  const [membership] = await db
    .select({ organizationId: members.organizationId })
    .from(members)
    .where(eq(members.userId, userId))
    .limit(1);
  await db.insert(integrationSyncLogs).values({
    userId,
    organizationId: membership?.organizationId ?? null,
    integrationType: provider,
    operation: CONNECTION_OPERATION,
    status,
    errorMessage: message,
  });
}

/** The providers where the user must connect again. */
export async function connectionsNeedingAction(
  db: Pick<typeof dbType, "selectDistinctOn">,
  userId: string,
): Promise<Set<AccountingProvider>> {
  const rows = await db
    .selectDistinctOn([integrationSyncLogs.integrationType], {
      provider: integrationSyncLogs.integrationType,
      status: integrationSyncLogs.status,
    })
    .from(integrationSyncLogs)
    .where(
      and(
        eq(integrationSyncLogs.userId, userId),
        eq(integrationSyncLogs.operation, CONNECTION_OPERATION),
        inArray(integrationSyncLogs.integrationType, [
          "billy",
          "dinero",
          "economic",
        ]),
      ),
    )
    .orderBy(
      integrationSyncLogs.integrationType,
      desc(integrationSyncLogs.createdAt),
    );
  return new Set(
    rows
      .filter((row) => row.status === "error")
      .map((row) => row.provider as AccountingProvider),
  );
}
