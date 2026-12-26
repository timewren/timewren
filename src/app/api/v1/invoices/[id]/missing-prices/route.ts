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

type Params = { params: Promise<{ id: string }> };

const ROUTE = "/api/v1/invoices/[id]/missing-prices";

// GET /api/v1/invoices/[id]/missing-prices — the lines without a price
export async function GET(request: NextRequest, { params }: Params) {
  const auth = await authenticateApiKey(request);
  if ("error" in auth) return auth.error;

  const scopeErr = requireScope(auth.context, "invoices", "read");
  if (scopeErr) return scopeErr;

  try {
    const { id } = await params;
    return withRateLimitHeaders(
      successResponse(await auth.context.caller.invoices.missingPrices({ id })),
      auth.context.rateLimit,
    );
  } catch (error) {
    return handleTrpcError(error, ROUTE);
  }
}

// POST /api/v1/invoices/[id]/missing-prices — set them, or confirm 0
export async function POST(request: NextRequest, { params }: Params) {
  const auth = await authenticateApiKey(request);
  if ("error" in auth) return auth.error;

  const scopeErr = requireScope(auth.context, "invoices", "write");
  if (scopeErr) return scopeErr;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return errorResponse(400, "BAD_REQUEST", "Invalid JSON body");
  }

  try {
    const { id } = await params;
    const { setMissingPrices } = auth.context.caller.invoices;
    // The procedure validates the lines
    const { lines } = (body ?? {}) as Pick<
      Parameters<typeof setMissingPrices>[0],
      "lines"
    >;
    return withRateLimitHeaders(
      successResponse(await setMissingPrices({ id, lines })),
      auth.context.rateLimit,
    );
  } catch (error) {
    return handleTrpcError(error, ROUTE);
  }
}

export function OPTIONS() {
  return corsPreflightResponse();
}
