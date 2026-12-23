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

// GET /api/v1/projects/[id]/expenses — materialer og udlæg på en sag
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await authenticateApiKey(request);
  if ("error" in auth) return auth.error;

  const scopeErr = requireScope(auth.context, "projects", "read");
  if (scopeErr) return scopeErr;

  try {
    const { id } = await params;
    const includeArchived =
      request.nextUrl.searchParams.get("includeArchived") === "true";
    const result = await auth.context.caller.jobs.expenses.list({
      projectId: id,
      includeArchived,
    });
    return withRateLimitHeaders(
      successResponse(result),
      auth.context.rateLimit,
    );
  } catch (error) {
    return handleTrpcError(error, "/api/v1/projects/[id]/expenses");
  }
}

// POST /api/v1/projects/[id]/expenses — registrér et materiale på sagen
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await authenticateApiKey(request);
  if ("error" in auth) return auth.error;

  const scopeErr = requireScope(auth.context, "time", "write");
  if (scopeErr) return scopeErr;

  try {
    const { id } = await params;
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return errorResponse(400, "BAD_REQUEST", "Invalid JSON body");
    }
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return errorResponse(400, "BAD_REQUEST", "Body must be a JSON object");
    }
    const result = await auth.context.caller.jobs.expenses.create({
      ...(body as Record<string, unknown>),
      projectId: id,
    } as Parameters<typeof auth.context.caller.jobs.expenses.create>[0]);
    return withRateLimitHeaders(
      successResponse(result, 201),
      auth.context.rateLimit,
    );
  } catch (error) {
    return handleTrpcError(error, "/api/v1/projects/[id]/expenses");
  }
}

export function OPTIONS() {
  return corsPreflightResponse();
}
