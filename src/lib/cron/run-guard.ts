import { and, eq, gt, or, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { cronJobLogs } from "@/lib/db/schema";
import { CRON_RUN_STALE_AFTER_MS } from "./expected-schedule";

export { CRON_RUN_STALE_AFTER_MS };

/**
 * Starter en kørsel af `jobName`: returnerer id på den nye cron_job_logs-række,
 * eller `null` når en tidligere kørsel af samme job stadig er i gang.
 *
 * Tjek og indsættelse sker i én transaktion bag en advisory lock, så to
 * samtidige kald ikke begge slipper igennem. Transaktionen indeholder kun de
 * to SQL-kald; selve jobbet kører udenfor.
 */
export async function startCronRun(
  jobName: string,
  startedAt: Date,
): Promise<string | null> {
  const aliveSince = new Date(startedAt.getTime() - CRON_RUN_STALE_AFTER_MS);
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`cron:${jobName}`}))`,
    );
    const [running] = await tx
      .select({ id: cronJobLogs.id })
      .from(cronJobLogs)
      .where(
        and(
          eq(cronJobLogs.jobName, jobName),
          eq(cronJobLogs.status, "running"),
          or(
            gt(cronJobLogs.startedAt, aliveSince),
            sql`(${cronJobLogs.metadata}->>'heartbeatAt')::timestamptz > ${aliveSince.toISOString()}::timestamptz`,
          ),
        ),
      )
      .limit(1);
    if (running) return null;

    const [row] = await tx
      .insert(cronJobLogs)
      .values({ jobName, status: "running", startedAt })
      .returning({ id: cronJobLogs.id });
    return row.id;
  });
}
