import type { NextRequest } from "next/server";
import { sendInvoiceFromApi } from "@/lib/api/invoice-send";
import {
  authenticateApiKey,
  corsPreflightResponse,
  errorResponse,
  handleTrpcError,
  requireScope,
  successResponse,
  withRateLimitHeaders,
} from "@/lib/api/middleware";

// POST /api/v1/invoices/[id]/send — send the invoice email to the client.
// Body is optional: { "resend": true } emails an invoice that is not a draft.
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await authenticateApiKey(request);
  if ("error" in auth) return auth.error;

  const scopeErr = requireScope(auth.context, "invoices", "write");
  if (scopeErr) return scopeErr;

  const resend = parseResend(await request.text());
  if (resend === null) {
    return withRateLimitHeaders(
      errorResponse(
        400,
        "BAD_REQUEST",
        'The body must be empty or JSON like { "resend": true }',
      ),
      auth.context.rateLimit,
    );
  }

  try {
    const { id } = await params;

    const result = await sendInvoiceFromApi({
      caller: auth.context.caller,
      userId: auth.context.userId,
      organizationId: auth.context.organizationId,
      id,
      resend,
    });
    return withRateLimitHeaders(
      successResponse(result),
      auth.context.rateLimit,
    );
  } catch (error) {
    return handleTrpcError(error, "/api/v1/invoices/[id]/send");
  }
}

function parseResend(body: string): boolean | null {
  if (!body.trim()) return false;
  try {
    const parsed: unknown = JSON.parse(body);
    if (typeof parsed !== "object" || parsed === null) return null;
    const { resend = false } = parsed as { resend?: unknown };
    return typeof resend === "boolean" ? resend : null;
  } catch {
    return null;
  }
}

export function OPTIONS() {
  return corsPreflightResponse();
}
