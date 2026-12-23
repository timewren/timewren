import type { NextRequest } from "next/server";
import { replayedInvoice } from "@/lib/api/idempotency";
import { idempotentCreate } from "@/lib/api/idempotent-route";
import {
  previewEntryInvoice,
  selectInvoiceEntries,
} from "@/lib/api/invoice-from-entries";
import {
  type ApiContext,
  authenticateApiKey,
  corsPreflightResponse,
  errorResponse,
  handleTrpcError,
  requireScope,
  successResponse,
  withRateLimitHeaders,
} from "@/lib/api/middleware";

/**
 * POST /api/v1/invoices/from-time-entries
 *
 * Generate a draft invoice (with an itemized specification + computed total)
 * from time entries for a client. If `timeEntryIds` is omitted, all unbilled
 * billable entries for the client are used automatically. The selected entries
 * are marked as billed and linked to the new invoice.
 *
 * Pass `?dryRun=true` (or `{ "dryRun": true }`) to preview the line items and
 * total WITHOUT creating the invoice or marking anything billed — useful for an
 * agent to show the result before committing.
 *
 * Body: { clientId, timeEntryIds?, notes?, dueDate?, dryRun? }
 */
export async function POST(request: NextRequest) {
  const auth = await authenticateApiKey(request);
  if ("error" in auth) return auth.error;

  const scopeErr = requireScope(auth.context, "invoices", "write");
  if (scopeErr) return scopeErr;

  return idempotentCreate(
    request,
    auth.context,
    "api.invoices.fromTime",
    () => createFromTimeEntries(request, auth),
    (id) => replayedInvoice(() => auth.context.caller.invoices.getById({ id })),
  );
}

async function createFromTimeEntries(
  request: NextRequest,
  auth: { context: ApiContext },
) {
  try {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return errorResponse(400, "BAD_REQUEST", "Invalid JSON body");
    }
    if (typeof body !== "object" || body === null) {
      return errorResponse(
        400,
        "BAD_REQUEST",
        "Request body must be an object",
      );
    }
    const b = body as Record<string, unknown>;

    const clientId = b.clientId;
    if (typeof clientId !== "string" || !clientId) {
      return errorResponse(
        400,
        "BAD_REQUEST",
        "clientId is required. Use GET /api/v1/clients to list client IDs.",
      );
    }
    const notes = typeof b.notes === "string" ? b.notes : undefined;
    const dueDate = typeof b.dueDate === "string" ? b.dueDate : undefined;
    const dryRun =
      b.dryRun === true ||
      request.nextUrl.searchParams.get("dryRun") === "true";

    // Only a missing list means "all": an empty or broken one must not
    const explicitIds = Array.isArray(b.timeEntryIds)
      ? b.timeEntryIds.filter((x): x is string => typeof x === "string")
      : null;
    if (b.timeEntryIds != null && !explicitIds?.length) {
      return errorResponse(
        400,
        "BAD_REQUEST",
        "timeEntryIds must be a non-empty array of ids. Leave it out to invoice all unbilled billable time.",
      );
    }

    // Every invoiceable entry of the client, or exactly the explicit ids.
    const selected = await selectInvoiceEntries(
      auth.context.caller.invoices,
      clientId,
      explicitIds,
    );

    if (!selected?.length) {
      return errorResponse(
        400,
        "NO_BILLABLE_ENTRIES",
        explicitIds
          ? "One or more of the given timeEntryIds cannot be invoiced for this client: not found, already billed, prepaid, non-billable or awaiting approval."
          : "No unbilled billable time entries found for this client. Use GET /api/v1/reports/unbilled to see which clients have billable time, or check that the entries are marked billable and have a rate.",
      );
    }

    // Dry run: compute the preview without creating anything.
    if (dryRun) {
      return withRateLimitHeaders(
        successResponse({
          dryRun: true,
          clientId,
          ...previewEntryInvoice(selected),
        }),
        auth.context.rateLimit,
      );
    }

    const result = await auth.context.caller.invoices.generateFromTimeEntries({
      clientId,
      timeEntryIds: selected.map((e) => e.id),
      notes,
      dueDate,
    });

    return withRateLimitHeaders(
      successResponse(result, 201),
      auth.context.rateLimit,
    );
  } catch (error) {
    return handleTrpcError(error, "/api/v1/invoices/from-time-entries");
  }
}

export function OPTIONS() {
  return corsPreflightResponse();
}
