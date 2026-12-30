import { sql } from "drizzle-orm";
import type { db } from "@/lib/db";

/**
 * Waits until this many other sessions are queued for a lock this transaction
 * holds, directly or behind each other.
 */
export async function untilWaiting(
  tx: Pick<typeof db, "execute">,
  sessions = 1,
) {
  for (let i = 0; i < 500; i++) {
    const [row] = await tx.execute<{ waiting: number }>(
      sql`WITH RECURSIVE queue(pid) AS (
            SELECT pg_backend_pid()
            UNION
            SELECT l.pid FROM pg_locks l
            JOIN queue ON queue.pid = ANY(pg_blocking_pids(l.pid))
            WHERE NOT l.granted
          )
          SELECT count(*)::int - 1 AS waiting FROM queue`,
    );
    if (row.waiting >= sessions) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("Too few sessions waited for the lock");
}
