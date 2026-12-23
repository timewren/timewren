import type { NextRequest } from "next/server";
import {
  authenticateApiKey,
  corsPreflightResponse,
  errorResponse,
  handleTrpcError,
  requireScope,
  successResponse,
  withRateLimitHeaders,
} from "@/lib/api/middleware";
import { restTimerSyncInput } from "@/lib/api/timer-guards";

/**
 * GET /api/v1/timer — Get current timer status
 */
export async function GET(request: NextRequest) {
  const auth = await authenticateApiKey(request);
  if ("error" in auth) return auth.error;

  const scopeErr = requireScope(auth.context, "time", "read");
  if (scopeErr) return scopeErr;

  try {
    const state = await auth.context.caller.timerSync.getState();
    return withRateLimitHeaders(successResponse(state), auth.context.rateLimit);
  } catch (error) {
    return handleTrpcError(error, "/api/v1/timer");
  }
}

/**
 * POST /api/v1/timer — Start or sync timer
 * Body: { isRunning, projectId, clientId, description, ... }
 */
export async function POST(request: NextRequest) {
  const auth = await authenticateApiKey(request);
  if ("error" in auth) return auth.error;

  const scopeErr = requireScope(auth.context, "time", "write");
  if (scopeErr) return scopeErr;

  try {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return errorResponse(400, "BAD_REQUEST", "Invalid JSON body");
    }

    const b = body as Record<string, unknown>;

    // Valgfri vagtfelter (docs/sync.md): med dem lander skrivningen kun på
    // den session/version klienten kender, og en gentaget start med samme
    // clientOpId er én start. Uden dem virker kaldet som før.
    const result = await auth.context.caller.timerSync.sync(
      restTimerSyncInput(b),
    );

    return withRateLimitHeaders(
      successResponse(result),
      auth.context.rateLimit,
    );
  } catch (error) {
    return handleTrpcError(error, "/api/v1/timer");
  }
}

/**
 * DELETE /api/v1/timer — Stop and clear the timer
 */
export async function DELETE(request: NextRequest) {
  const auth = await authenticateApiKey(request);
  if ("error" in auth) return auth.error;

  const scopeErr = requireScope(auth.context, "time", "write");
  if (scopeErr) return scopeErr;

  try {
    const result = await auth.context.caller.timerSync.clear({
      source: "web",
    });
    return withRateLimitHeaders(
      successResponse(result),
      auth.context.rateLimit,
    );
  } catch (error) {
    return handleTrpcError(error, "/api/v1/timer");
  }
}

export function OPTIONS() {
  return corsPreflightResponse();
}
