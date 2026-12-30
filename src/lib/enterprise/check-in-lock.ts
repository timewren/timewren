import { sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type * as schema from "@/lib/db/schema";

/**
 * Én ad gangen pr. medarbejder, til transaktionen er slut: check-ind og
 * oprydning i åbne stemplinger. Databasen har ingen regel om højst én åben.
 * Tages før låse på selve stemplingerne.
 */
export async function lockCheckIn(
  tx: PostgresJsDatabase<typeof schema>,
  { orgId, userId }: { orgId: string; userId: string },
): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`check-in:${orgId}:${userId}`}, 0))`,
  );
}
