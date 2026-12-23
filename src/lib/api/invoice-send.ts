/**
 * Sending an invoice from the public API or MCP (#F15). A retried call must not
 * email the client again: only a draft is sent, unless the caller asks for a
 * resend, and all these sends share the hourly invoice send limit. The web app
 * calls `invoices.sendEmail` directly and can resend as before.
 */
import { TRPCError } from "@trpc/server";
import { db } from "@/lib/db";
import { withIdempotencyKey } from "@/lib/trpc/routers/ext/idempotency";
import type { appRouter } from "@/lib/trpc/routers/index";
import { rateLimiter, userRateLimitKey } from "@/lib/utils/rate-limiter";

type Caller = ReturnType<typeof appRouter.createCaller>;

function alreadySent(): TRPCError {
  return new TRPCError({
    code: "CONFLICT",
    message:
      "This invoice is not a draft, so it has probably been sent already. Pass resend: true to email it to the client again.",
  });
}

export async function sendInvoiceFromApi(input: {
  caller: Caller;
  userId: string;
  organizationId: string | null | undefined;
  id: string;
  resend?: boolean;
}) {
  const { caller, userId, organizationId, id, resend } = input;
  // Also checks that the caller may see the invoice
  const invoice = await caller.invoices.getById({ id });
  if (!resend && invoice.status !== "draft") throw alreadySent();

  const limit = await rateLimiter.check(
    organizationId
      ? `org:${organizationId}:invoiceSend`
      : userRateLimitKey(userId, "invoiceSend"),
    "invoiceSend",
  );
  if (!limit.allowed) {
    throw new TRPCError({
      code: "TOO_MANY_REQUESTS",
      message: "Too many invoices sent in the last hour. Try again later.",
    });
  }

  const send = () => caller.invoices.sendEmail({ id });
  if (resend) return send();
  // The draft status only changes after the mail has gone out, so a second call
  // arriving in the meantime is held back by a claim on the invoice id.
  return withIdempotencyKey(
    db,
    { userId, orgId: organizationId ?? null },
    "api.invoiceSend",
    id,
    {
      create: send,
      idOf: () => id,
      replay: () => {
        throw alreadySent();
      },
    },
  );
}
