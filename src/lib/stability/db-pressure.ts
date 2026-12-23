import postgres from "postgres";
import { db } from "@/lib/db";
import type { DbPressure } from "./detectors";

/**
 * Connections in use and the longest transaction in our own database, as
 * numbers only: no query text, users or addresses are read. Uses a connection
 * of its own, so it also answers when the app's pool is full.
 *
 * Only the app's connections count. pg_dump and psql set another
 * application_name, and a backup may hold a transaction for minutes.
 */
export async function sampleDbPressure(): Promise<DbPressure> {
  const appName =
    db.$client.options.connection.application_name ?? "postgres.js";
  const sql = postgres(process.env.DATABASE_URL ?? "", {
    max: 1,
    connect_timeout: 10,
    connection: {
      application_name: "timetrack-stability",
      statement_timeout: 5000,
    },
  });
  try {
    const [row] = await sql<
      { busy: number; waiting: number; oldest: number }[]
    >`
      SELECT count(*)::int AS busy,
             count(*) FILTER (WHERE wait_event_type = 'Lock')::int AS waiting,
             coalesce(floor(max(extract(epoch FROM clock_timestamp() - xact_start))), 0)::int AS oldest
      FROM pg_stat_activity
      WHERE datname = current_database()
        AND backend_type = 'client backend'
        AND application_name = ${appName}
        AND state <> 'idle'`;
    return {
      busyConnections: row.busy,
      waitingForLock: row.waiting,
      longestTransactionSeconds: row.oldest,
      poolMax: db.$client.options.max,
    };
  } finally {
    await sql.end({ timeout: 1 });
  }
}
