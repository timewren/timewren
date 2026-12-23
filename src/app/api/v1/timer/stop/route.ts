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
import { stopAndSaveTimer } from "@/lib/timer/api-timer";

/**
 * POST /api/v1/timer/stop — stop the timer and save the time as an entry.
 * Body (optional): { description }. DELETE /api/v1/timer discards instead.
 */
export async function POST(request: NextRequest) {
  const auth = await authenticateApiKey(request);
  if ("error" in auth) return auth.error;

  const scopeErr = requireScope(auth.context, "time", "write");
  if (scopeErr) return scopeErr;

  let description: unknown;
  const raw = await request.text();
  if (raw.trim()) {
    try {
      description = (JSON.parse(raw) as { description?: unknown } | null)
        ?.description;
    } catch {
      return errorResponse(400, "BAD_REQUEST", "Invalid JSON body");
    }
  }

  if (
    description !== undefined &&
    (typeof description !== "string" || description.length > 500)
  ) {
    return errorResponse(
      400,
      "BAD_REQUEST",
      "description must be a string of at most 500 characters",
    );
  }

  try {
    const entry = await stopAndSaveTimer(auth.context.caller, { description });
    return withRateLimitHeaders(
      successResponse(entry, 201),
      auth.context.rateLimit,
    );
  } catch (error) {
    return handleTrpcError(error, "/api/v1/timer/stop");
  }
}

export function OPTIONS() {
  return corsPreflightResponse();
}
