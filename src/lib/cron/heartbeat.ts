import { and, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { cronJobLogs } from "@/lib/db/schema";

export const CRON_HEARTBEAT_MS = 60 * 1000;

/**
 * Marks a run as alive every minute while its job works, so run-guard.ts can
 * tell a long run from one whose process died. Kept in the row's `metadata`,
 * which the finished run overwrites. Returns the function that stops it.
 */
export function startCronHeartbeat(runId: string): () => void {
  const timer = setInterval(() => {
    db.update(cronJobLogs)
      .set({
        metadata: sql`jsonb_build_object('heartbeatAt', ${new Date().toISOString()}::text)`,
      })
      // Never on a finished run: its metadata is the result.
      .where(and(eq(cronJobLogs.id, runId), eq(cronJobLogs.status, "running")))
      .catch((error: unknown) => {
        console.error(
          "[Cron] heartbeat failed:",
          error instanceof Error ? error.message : error,
        );
      });
  }, CRON_HEARTBEAT_MS);
  timer.unref?.();
  return () => clearInterval(timer);
}
