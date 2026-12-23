/**
 * The REST side of `runOnce`: a create route with an optional
 * `Idempotency-Key` header.
 */
import type { NextRequest, NextResponse } from "next/server";
import {
  createdId,
  IDEMPOTENCY_KEY_HEADER,
  IDEMPOTENCY_KEY_MAX,
  IDEMPOTENCY_KEY_MIN,
  runOnce,
} from "./idempotency";
import {
  type ApiContext,
  errorResponse,
  handleTrpcError,
  successResponse,
  withRateLimitHeaders,
} from "./middleware";

export async function idempotentCreate(
  request: NextRequest,
  context: ApiContext,
  scope: string,
  run: () => Promise<NextResponse>,
  load: (id: string) => Promise<unknown>,
): Promise<NextResponse> {
  const key = request.headers.get(IDEMPOTENCY_KEY_HEADER) ?? undefined;
  if (
    key !== undefined &&
    (key.length < IDEMPOTENCY_KEY_MIN || key.length > IDEMPOTENCY_KEY_MAX)
  ) {
    return withRateLimitHeaders(
      errorResponse(
        400,
        "BAD_REQUEST",
        `${IDEMPOTENCY_KEY_HEADER} must be ${IDEMPOTENCY_KEY_MIN} to ${IDEMPOTENCY_KEY_MAX} characters`,
      ),
      context.rateLimit,
    );
  }
  try {
    return await runOnce(context, scope, key, {
      run,
      idOf: async (response) => {
        if (!response.ok) return undefined;
        const body = (await response.clone().json()) as { data?: unknown };
        return createdId(body.data);
      },
      replay: async (id) =>
        withRateLimitHeaders(
          successResponse(await load(id), 201),
          context.rateLimit,
        ),
    });
  } catch (error) {
    return handleTrpcError(error, request.nextUrl.pathname);
  }
}
