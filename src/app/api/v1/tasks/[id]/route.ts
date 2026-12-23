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
import { deleteTaskFromApi } from "@/lib/api/task-delete";

const VALID_STATUSES = ["backlog", "todo", "in_progress", "done"] as const;
const VALID_PRIORITIES = ["low", "medium", "high", "urgent"] as const;
type TaskStatus = (typeof VALID_STATUSES)[number];
type TaskPriority = (typeof VALID_PRIORITIES)[number];

// GET /api/v1/tasks/[id] — get a single task
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await authenticateApiKey(request);
  if ("error" in auth) return auth.error;

  const scopeErr = requireScope(auth.context, "tasks", "read");
  if (scopeErr) return scopeErr;

  try {
    const { id } = await params;
    const result = await auth.context.caller.tasks.getById({ id });
    return withRateLimitHeaders(
      successResponse(result),
      auth.context.rateLimit,
    );
  } catch (error) {
    return handleTrpcError(error, "/api/v1/tasks/[id]");
  }
}

// PATCH /api/v1/tasks/[id] — update a task
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await authenticateApiKey(request);
  if ("error" in auth) return auth.error;

  const scopeErr = requireScope(auth.context, "tasks", "write");
  if (scopeErr) return scopeErr;

  try {
    const { id } = await params;

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return errorResponse(400, "BAD_REQUEST", "Invalid JSON body");
    }

    const b = body as Record<string, unknown>;

    if (
      b.status !== undefined &&
      !VALID_STATUSES.includes(b.status as TaskStatus)
    ) {
      return errorResponse(
        400,
        "BAD_REQUEST",
        `Invalid status. Must be one of: ${VALID_STATUSES.join(", ")}`,
      );
    }
    if (
      b.priority !== undefined &&
      !VALID_PRIORITIES.includes(b.priority as TaskPriority)
    ) {
      return errorResponse(
        400,
        "BAD_REQUEST",
        `Invalid priority. Must be one of: ${VALID_PRIORITIES.join(", ")}`,
      );
    }

    const result = await auth.context.caller.tasks.update({
      id,
      title: b.title as string | undefined,
      description: b.description as string | undefined,
      projectId: b.projectId as string | undefined,
      clientId: b.clientId as string | undefined,
      status: b.status as TaskStatus | undefined,
      priority: b.priority as TaskPriority | undefined,
      deadline:
        b.deadline !== undefined
          ? b.deadline
            ? new Date(b.deadline as string)
            : null
          : undefined,
      parentTaskId: b.parentTaskId as string | undefined,
      estimatedMinutes: b.estimatedMinutes as number | undefined,
      actualMinutes: b.actualMinutes as number | undefined,
      position: b.position as number | undefined,
    });

    return withRateLimitHeaders(
      successResponse(result),
      auth.context.rateLimit,
    );
  } catch (error) {
    return handleTrpcError(error, "/api/v1/tasks/[id]");
  }
}

// DELETE /api/v1/tasks/[id] — delete a task (hard delete, including subtasks).
// Needs ?confirm=true or the body { "confirm": true }; 409 without it.
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await authenticateApiKey(request);
  if ("error" in auth) return auth.error;

  const scopeErr = requireScope(auth.context, "tasks", "write");
  if (scopeErr) return scopeErr;

  const confirm = parseConfirm(
    request.nextUrl.searchParams.get("confirm"),
    await request.text(),
  );
  if (confirm === null) {
    return withRateLimitHeaders(
      errorResponse(
        400,
        "BAD_REQUEST",
        'confirm must be true or false, as ?confirm=true or in a JSON body like { "confirm": true }',
      ),
      auth.context.rateLimit,
    );
  }

  try {
    const { id } = await params;
    const result = await deleteTaskFromApi({
      caller: auth.context.caller,
      id,
      confirm,
    });
    return withRateLimitHeaders(
      successResponse(result),
      auth.context.rateLimit,
    );
  } catch (error) {
    return handleTrpcError(error, "/api/v1/tasks/[id]");
  }
}

/** The query wins over the body; null means the value cannot be read */
function parseConfirm(query: string | null, body: string): boolean | null {
  if (query !== null) {
    return query === "true" ? true : query === "false" ? false : null;
  }
  if (!body.trim()) return false;
  try {
    const parsed: unknown = JSON.parse(body);
    if (typeof parsed !== "object" || parsed === null) return null;
    const { confirm = false } = parsed as { confirm?: unknown };
    return typeof confirm === "boolean" ? confirm : null;
  } catch {
    return null;
  }
}

export function OPTIONS() {
  return corsPreflightResponse();
}
