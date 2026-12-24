import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { integrationSyncLogs } from "@/lib/db/schema";
import { captureRouteError } from "@/lib/utils/sentry";
import { claimAccountingDelivery } from "@/lib/webhooks/accounting-delivery";
import {
  findConnectedUserIds,
  findLinkedInvoices,
} from "@/lib/webhooks/accounting-invoices";
import { settlePaidInvoice } from "@/lib/webhooks/accounting-payment";

/**
 * Billy Webhook Handler
 *
 * Handles incoming webhooks from Billy's Billing API
 * Events: invoice.paid, invoice.approved, etc.
 *
 * To set up webhooks in Billy:
 * 1. Go to Settings > Integrations > Webhooks
 * 2. Add endpoint: https://your-domain.com/api/webhooks/billy
 * 3. Select events: invoice.paid, invoice.approved
 */

interface BillyWebhookPayload {
  event: string;
  data: {
    invoice?: {
      id: string;
      invoiceNo: number;
      state: "draft" | "approved" | "sent" | "paid" | "voided";
      contactId: string;
      grossAmount: number;
      currency: string;
      paymentDate?: string;
    };
    payment?: {
      id: string;
      invoiceId: string;
      amount: number;
      entryDate: string;
    };
  };
  organizationId: string;
  timestamp: string;
}

// Verify webhook signature from Billy
function verifyBillySignature(
  payload: string,
  signature: string,
  secret: string,
): boolean {
  const expectedSignature = crypto
    .createHmac("sha256", secret)
    .update(payload)
    .digest("hex");

  // Protect against timing attacks - buffers must be same length
  try {
    return crypto.timingSafeEqual(
      Buffer.from(signature),
      Buffer.from(expectedSignature),
    );
  } catch {
    // timingSafeEqual throws if buffers have different lengths
    return false;
  }
}

export async function POST(request: Request) {
  let finishDelivery: ((status: "success" | "error") => Promise<void>) | null =
    null;
  try {
    const contentType = request.headers.get("content-type") || "";
    if (!contentType.toLowerCase().includes("application/json")) {
      return NextResponse.json(
        { error: "Expected application/json" },
        { status: 415 },
      );
    }
    const payload = await request.text();
    const signature = request.headers.get("x-billy-signature") || "";

    // Get webhook secret from environment
    const webhookSecret = process.env.BILLY_WEBHOOK_SECRET;

    if (!webhookSecret) {
      console.error("[Billy Webhook] BILLY_WEBHOOK_SECRET not configured");
      return NextResponse.json(
        { error: "Webhook secret not configured" },
        { status: 500 },
      );
    }

    // Verify signature
    if (!signature) {
      console.error("[Billy Webhook] Missing signature header");
      return NextResponse.json({ error: "Missing signature" }, { status: 401 });
    }
    if (!verifyBillySignature(payload, signature, webhookSecret)) {
      console.error("[Billy Webhook] Invalid signature");
      return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
    }

    // Parse and validate payload
    let data: BillyWebhookPayload;
    try {
      data = JSON.parse(payload);
    } catch {
      console.error("[Billy Webhook] Invalid JSON payload");
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }

    console.warn(`[Billy Webhook] Received event: ${data.event}`);

    // Find the users connected to the Billy organization
    const connectedUserIds = data.organizationId
      ? await findConnectedUserIds("billy", data.organizationId)
      : [];

    if (connectedUserIds.length === 0) {
      console.warn(
        `[Billy Webhook] No user found for organization ${data.organizationId}. Event logged but not processed.`,
      );
      // Return success to Billy (we received it) but don't process further
      return NextResponse.json({ received: true, processed: false });
    }

    finishDelivery = await claimAccountingDelivery(
      "billy",
      data.event,
      payload,
    );
    if (!finishDelivery) {
      return NextResponse.json({ received: true, duplicate: true });
    }

    const multipleUsers = connectedUserIds.length > 1;
    if (multipleUsers) {
      console.warn(
        `[Billy Webhook] ${connectedUserIds.length} users are connected to organization ${data.organizationId}`,
      );
    }
    const logMetadata = {
      payload: data,
      ...(multipleUsers && { multipleConnectedUsers: true }),
    };

    // Log the webhook for debugging/auditing
    const [logEntry] = await db
      .insert(integrationSyncLogs)
      .values({
        userId: connectedUserIds[0],
        integrationType: "billy",
        operation: `webhook_${data.event}`,
        status: "pending",
        metadata: logMetadata,
      })
      .returning();

    // Handle specific events
    switch (data.event) {
      case "invoice.paid": {
        if (!data.data.invoice) break;

        const billyInvoice = data.data.invoice;

        const linkedInvoices = await findLinkedInvoices(
          "billy",
          billyInvoice.id,
          connectedUserIds,
        );

        if (linkedInvoices.length > 0) {
          if (linkedInvoices.length > 1) {
            console.warn(
              `[Billy Webhook] ${linkedInvoices.length} invoices are linked to Billy invoice ${billyInvoice.id}`,
            );
          }

          let settled = 0;
          for (const invoice of linkedInvoices) {
            const paid = await settlePaidInvoice(
              "billy",
              billyInvoice.id,
              invoice,
              billyInvoice.paymentDate
                ? new Date(billyInvoice.paymentDate)
                : new Date(),
            );
            if (paid) settled++;
            console.warn(
              `[Billy Webhook] Invoice ${invoice.invoiceNumber} ${paid ? "marked as paid" : "is not changed"} (Billy ID: ${billyInvoice.id})`,
            );
          }

          // The log belongs to one user, so it only names an invoice that
          // user has access to.
          const [logged] = linkedInvoices;

          // Update sync log
          await db
            .update(integrationSyncLogs)
            .set({
              userId: logged.connectedUserId,
              status: "success",
              itemsProcessed: settled,
              metadata: {
                ...logMetadata,
                invoiceId: logged.id,
                invoiceNumber: logged.invoiceNumber,
                ...(settled < linkedInvoices.length && {
                  warning: "Exported draft was not marked as paid",
                }),
              },
            })
            .where(eq(integrationSyncLogs.id, logEntry.id));
          if (settled < linkedInvoices.length) {
            // The same delivery may be tried again.
            await finishDelivery("error");
            return NextResponse.json({ received: true });
          }
        } else {
          console.warn(
            `[Billy Webhook] No matching invoice found for Billy invoice ${billyInvoice.id}`,
          );
          await db
            .update(integrationSyncLogs)
            .set({
              status: "success",
              itemsProcessed: 0,
              metadata: {
                ...logMetadata,
                warning: "No matching invoice found",
              },
            })
            .where(eq(integrationSyncLogs.id, logEntry.id));
          // Export may still be saving the external invoice ID.
          await finishDelivery("error");
          return NextResponse.json({ received: true });
        }
        break;
      }

      case "invoice.approved": {
        if (!data.data.invoice) break;

        // Update sync log
        await db
          .update(integrationSyncLogs)
          .set({
            status: "success",
            itemsProcessed: 1,
          })
          .where(eq(integrationSyncLogs.id, logEntry.id));

        console.warn(
          `[Billy Webhook] Invoice ${data.data.invoice.invoiceNo} approved`,
        );
        break;
      }

      case "payment.created": {
        if (!data.data.payment) break;

        // Update sync log
        await db
          .update(integrationSyncLogs)
          .set({
            status: "success",
            itemsProcessed: 1,
          })
          .where(eq(integrationSyncLogs.id, logEntry.id));

        console.warn(
          `[Billy Webhook] Payment created for invoice ${data.data.payment.invoiceId}`,
        );
        break;
      }

      default:
        console.warn(`[Billy Webhook] Unhandled event type: ${data.event}`);
        await db
          .update(integrationSyncLogs)
          .set({
            status: "success",
            itemsProcessed: 0,
          })
          .where(eq(integrationSyncLogs.id, logEntry.id));
    }

    await finishDelivery("success");
    return NextResponse.json({ received: true });
  } catch (error) {
    if (finishDelivery) {
      try {
        await finishDelivery("error");
      } catch (recordError) {
        console.error(
          "Failed to record accounting delivery failure",
          recordError,
        );
      }
    }
    console.error("[Billy Webhook] Error:", error);
    // Capture to Sentry so real infrastructure failures still surface,
    // even though we return 200 to prevent provider retry-storm.
    captureRouteError(error, {
      route: "/api/webhooks/billy",
      type: "webhook",
    });
    return NextResponse.json(
      { received: true, error: "handler_failed" },
      { status: 200 },
    );
  }
}
