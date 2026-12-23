import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { cronJobLogs } from "@/lib/db/schema";
import { redactError, redactText, redactValue } from "@/lib/utils/redact-error";
import { captureRouteError } from "@/lib/utils/sentry";
import { startCronHeartbeat } from "./heartbeat";
import { startCronRun } from "./run-guard";

interface CronRunResult {
  itemsProcessed?: number;
  itemsSucceeded?: number;
  itemsFailed?: number;
  metadata?: Record<string, unknown>;
}

/**
 * Jobs running in this process right now. The DB guard (run-guard.ts) treats
 * a "running" row older than CRON_RUN_STALE_AFTER_MS as a crashed run, so a
 * job that is merely slow (curl's --max-time 300 gives up, but the handler
 * keeps running on the server) would otherwise get a second, concurrent run
 * on the next tick. A restarted process starts empty, so a real crash is
 * still recovered by the stale rule.
 */
const runningInProcess = new Set<string>();

/**
 * Wraps a cron route handler with:
 * - Bearer CRON_SECRET auth check
 * - cron_job_logs row (started → success|error|partial)
 * - overlap-guard: en kørsel springes over, mens forrige kørsel af samme job er
 *   i gang (i denne proces, eller ifølge cron_job_logs på tværs af replicas)
 * - én logning af en kastet fejl: én console.error-linje og ét Sentry-event med
 *   jobnavn og varighed. Ruterne skal derfor ikke selv fange, rapportere og
 *   kaste videre; så bliver samme fejl rapporteret to gange.
 *
 * `prepare` runs after the auth check and before the first database call. Its
 * result is the handler's second argument.
 *
 * Usage:
 *   export const GET = withCronLogging("import", async (request) => {
 *     // existing body — must return either a CronRunResult (for JSON success)
 *     // or throw an Error (will be logged as 'error')
 *     return { itemsProcessed: 10, itemsSucceeded: 9, itemsFailed: 1 };
 *   });
 */
export function withCronLogging<T = undefined>(
  jobName: string,
  handler: (request: Request, prepared: T) => Promise<CronRunResult | Response>,
  prepare?: () => Promise<T>,
): (request: Request) => Promise<Response> {
  return async (request: Request) => {
    const cronSecret = process.env.CRON_SECRET;
    if (!cronSecret) {
      return NextResponse.json(
        { error: "Cron not configured" },
        { status: 500 },
      );
    }
    const authHeader = request.headers.get("authorization");
    const expected = `Bearer ${cronSecret}`;
    if (
      !authHeader ||
      authHeader.length !== expected.length ||
      !crypto.timingSafeEqual(Buffer.from(authHeader), Buffer.from(expected))
    ) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    if (runningInProcess.has(jobName)) return skippedResponse(jobName);
    runningInProcess.add(jobName);
    try {
      const prepared = (await prepare?.()) as T;
      return await runLogged(jobName, () => handler(request, prepared));
    } finally {
      runningInProcess.delete(jobName);
    }
  };
}

/** Forrige kørsel er stadig i gang: 200, så curl -f ikke melder fejl. */
function skippedResponse(jobName: string): Response {
  console.warn(`[Cron] ${jobName} skipped: previous run still running`);
  return NextResponse.json({ success: true, jobName, skipped: true });
}

async function runLogged(
  jobName: string,
  handler: () => Promise<CronRunResult | Response>,
): Promise<Response> {
  const startedAt = new Date();
  const logRowId = await startCronRun(jobName, startedAt);
  if (!logRowId) return skippedResponse(jobName);

  const stopHeartbeat = startCronHeartbeat(logRowId);
  try {
    const result = await handler().finally(stopHeartbeat);

    // If handler returned a Response object directly, still log success
    // with no item counts
    if (result instanceof Response) {
      const completedAt = new Date();
      await db
        .update(cronJobLogs)
        .set({
          status: "success",
          completedAt,
          durationMs: completedAt.getTime() - startedAt.getTime(),
          metadata: null,
        })
        .where(eq(cronJobLogs.id, logRowId));
      return result;
    }

    // Handler returned a CronRunResult
    const { itemsProcessed, itemsSucceeded, itemsFailed, metadata } = result;
    const completedAt = new Date();
    const hasPartialFailure =
      typeof itemsFailed === "number" && itemsFailed > 0;
    await db
      .update(cronJobLogs)
      .set({
        status: hasPartialFailure ? "partial" : "success",
        completedAt,
        durationMs: completedAt.getTime() - startedAt.getTime(),
        itemsProcessed: itemsProcessed ?? 0,
        itemsSucceeded: itemsSucceeded ?? 0,
        itemsFailed: itemsFailed ?? 0,
        metadata: redactValue(metadata) ?? null,
      })
      .where(eq(cronJobLogs.id, logRowId));

    return NextResponse.json({
      success: true,
      jobName,
      itemsProcessed: itemsProcessed ?? 0,
      itemsSucceeded: itemsSucceeded ?? 0,
      itemsFailed: itemsFailed ?? 0,
    });
  } catch (error) {
    const completedAt = new Date();
    const durationMs = completedAt.getTime() - startedAt.getTime();
    const errorMessage = redactText(
      error instanceof Error ? error.message : String(error),
    );
    // Den ene logning af fejlen: konsollen (Grafana/Loki) og Sentry.
    // cron_job_logs alene giver ingen alarm, så en cron der begynder at
    // fejle, opdages først når nogen kigger i admin-monitoringen.
    console.error(
      `[Cron] ${jobName} failed after ${durationMs} ms:`,
      errorMessage,
    );
    captureRouteError(error, {
      route: `/api/cron/${jobName}`,
      type: "cron",
      extra: { jobName, durationMs },
    });
    try {
      await db
        .update(cronJobLogs)
        .set({
          status: "error",
          completedAt,
          durationMs,
          errorMessage: errorMessage.slice(0, 8000),
        })
        .where(eq(cronJobLogs.id, logRowId));
    } catch (dbErr) {
      console.error(
        `[${jobName}] Failed to log cron error:`,
        redactError(dbErr),
      );
    }
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}
