import { and, count, type SQL, sql } from "drizzle-orm";
import type { db } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { activationMilestones } from "@/lib/telemetry/activation";
import { excludeTestOrganization } from "@/lib/test-accounts";
import { ACTIVATION_COHORT_DAYS } from "./metric-definitions";

// Use the same calculations as the cron, with the admin workspace filter
// applied BEFORE counting days. A user can belong to both kinds of workspace.
export function milestoneCounts(
  database: Pick<typeof db, "select">,
  population: SQL,
  includeTestAccounts?: boolean,
  now?: Date,
) {
  // For the dashboard give every member the entire local day 14.
  const window =
    now &&
    sql`${users.createdAt} >= ${new Date(now.getTime() - (15 + ACTIVATION_COHORT_DAYS) * 86400000).toISOString()}
    AND ${users.createdAt} < ${new Date(now.getTime() - 15 * 86400000).toISOString()}`;
  const filter = and(
    window,
    excludeTestOrganization(sql`te.organization_id`, includeTestAccounts),
  );
  return database
    .select({
      brand: users.brand,
      returnCohort: count(),
      secondActiveDay: sql<number>`count(milestones.second_day)`.mapWith(
        Number,
      ),
      activeWeek2: sql<number>`count(milestones.week_two)`.mapWith(Number),
    })
    .from(users)
    .leftJoin(
      sql`(${activationMilestones(filter)}) milestones`,
      sql`milestones.user_id = "user".id`,
    )
    .where(and(population, window))
    .groupBy(users.brand);
}
