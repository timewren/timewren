import { type SQL, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type * as schema from "@/lib/db/schema";
import {
  generatedTimeEntries,
  recurringTimeTemplates,
  timeEntries,
} from "@/lib/db/schema";

/**
 * Slet faste skabeloner, også dem der har genereret poster. Fremmednøglerne
 * fra `generated_time_entries` og `time_entries` er uden ON DELETE, så uden
 * oprydningen afviser databasen sletningen. Tidsposterne bevares.
 */
export async function deleteRecurringTemplates(
  tx: Pick<PostgresJsDatabase<typeof schema>, "update" | "delete">,
  where: SQL,
): Promise<void> {
  const templateIds = sql`(SELECT ${recurringTimeTemplates.id} FROM ${recurringTimeTemplates} WHERE ${where})`;
  await tx
    .delete(generatedTimeEntries)
    .where(sql`${generatedTimeEntries.recurringTemplateId} IN ${templateIds}`);
  await tx
    .update(timeEntries)
    .set({ recurringTemplateId: null })
    .where(sql`${timeEntries.recurringTemplateId} IN ${templateIds}`);
  await tx.delete(recurringTimeTemplates).where(where);
}
