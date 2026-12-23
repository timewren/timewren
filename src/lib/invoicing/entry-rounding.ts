import { eq, sql } from "drizzle-orm";
import type { db } from "@/lib/db";
import { clients, projects, timeEntries, users } from "@/lib/db/schema";
import { resolveRoundingConfig, roundHours } from "@/lib/utils/rounding";

/**
 * The entries with the hours an invoice bills. Clients with "Use rounding on
 * invoices" get the rounding rule the reports use: the project's, else the
 * client's, else that of the person who registered the time, so the numbers do
 * not depend on who makes the invoice. Other clients get the registered hours.
 *
 * Everything that previews or creates an invoice from time goes through here.
 * The hours keep two decimals like the invoice line, so hours × rate is the
 * line's amount. The time entry itself is never changed.
 */
export async function withInvoiceHours<E extends { id: string; hours: string }>(
  database: Pick<typeof db, "select">,
  client: { roundInvoiceHours: boolean },
  entries: E[],
): Promise<E[]> {
  if (!client.roundInvoiceHours || entries.length === 0) return entries;

  const rounding = <T extends typeof projects | typeof clients | typeof users>(
    table: T,
  ) => ({
    roundingEnabled: table.roundingEnabled,
    roundingMinutes: table.roundingMinutes,
    roundingMethod: table.roundingMethod,
  });
  const none = {
    roundingEnabled: null,
    roundingMinutes: null,
    roundingMethod: null,
  };
  const ids = entries.map((entry) => entry.id).join(",");
  const rows = await database
    .select({
      id: timeEntries.id,
      project: rounding(projects),
      client: rounding(clients),
      user: rounding(users),
    })
    .from(timeEntries)
    .leftJoin(projects, eq(projects.id, timeEntries.projectId))
    .leftJoin(
      clients,
      sql`${clients.id} = COALESCE(${timeEntries.clientId}, ${projects.clientId})`,
    )
    .leftJoin(users, eq(users.id, timeEntries.userId))
    // One parameter however many entries there are.
    .where(sql`${timeEntries.id} = ANY(string_to_array(${ids}, ',')::uuid[])`);
  const rules = new Map(
    rows.map((row) => [
      row.id,
      resolveRoundingConfig(
        row.user ?? none,
        row.client ?? none,
        row.project ?? none,
      ),
    ]),
  );
  return entries.map((entry) => ({
    ...entry,
    hours: roundHours(
      Number.parseFloat(entry.hours || "0"),
      rules.get(entry.id) ?? null,
    ).toFixed(2),
  }));
}
