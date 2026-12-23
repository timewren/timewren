import { and } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type * as schema from "@/lib/db/schema";
import { timeEntries } from "@/lib/db/schema";
import { nonDemoTime } from "@/lib/demo/time";
import { unbilledEntryValue, unbilledTimeEntryFilter } from "./unbilled";

/**
 * The user's own unbilled hours and value for reminder mails: time that can be
 * invoiced (see `unbilled.ts`), without example data.
 */
export async function loadReminderUnbilled(
  db: PostgresJsDatabase<typeof schema>,
  userId: string,
  orgId: string | null,
): Promise<{ unbilledHours: number; unbilledValue: number }> {
  const entries = await db
    .select({
      hours: timeEntries.hours,
      billableRate: timeEntries.billableRate,
    })
    .from(timeEntries)
    .where(
      and(
        unbilledTimeEntryFilter({ userId, orgId, onlyOwnEntries: true }),
        nonDemoTime(),
      ),
    );
  return {
    unbilledHours: entries.reduce(
      (sum, e) => sum + Number.parseFloat(e.hours || "0"),
      0,
    ),
    unbilledValue: entries.reduce((sum, e) => sum + unbilledEntryValue(e), 0),
  };
}
