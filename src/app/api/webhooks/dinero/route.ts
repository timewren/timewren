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
 * Dinero Webhook Handler
 *
 * Handles incoming webhooks from Dinero API
 * Events: invoice.booked, invoice.paid, etc.
 *
 * To set up webhooks in Dinero:
 * 1. Go to Settings > API > Webhooks
 * 2. Add endpoint: https://your-domain.com/api/webhooks/dinero
 * 3. Select events you want to receive
 */

interface DineroWebhookPayload {
  EventType: string;
  Timestamp: string;
  Data: {
    OrganizationId?: number;
    InvoiceId?: string;
    InvoiceNumber?: string;
    ContactId?: string;
    Amount?: number;
    Currency?: string;
    PaymentDate?: string;
    Status?: string;
  };
}

// Verify webhook signature from Dinero
function verifyDineroSignature(
  payload: string,
  signature: string,
  secret: string,
): boolean {
  // Dinero uses HMAC-SHA256 with base64 encoding
  const expectedSignature = crypto
    .createHmac("sha256", secret)
    .update(payload)
    .digest("base64");

  try {
    return crypto.timingSafeEqual(
      Buffer.from(signature),
      Buffer.from(expectedSignature),
    );
  } catch {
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
    const signature = request.headers.get("x-dinero-signature") || "";

    // Get webhook secret from environment
    const webhookSecret = process.env.DINERO_WEBHOOK_SECRET;

    if (!webhookSecret) {
      console.error("[Dinero Webhook] DINERO_WEBHOOK_SECRET not configured");
      return NextResponse.json(
        { error: "Webhook secret not configured" },
        { status: 500 },
      );
    }

    // Verify signature
    if (!signature) {
      console.error("[Dinero Webhook] Missing signature header");
      return NextResponse.json({ error: "Missing signature" }, { status: 401 });
    }
    if (!verifyDineroSignature(payload, signature, webhookSecret)) {
      console.error("[Dinero Webhook] Invalid signature");
      return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
    }

    // Parse and validate payload
    let data: DineroWebhookPayload;
    try {
      data = JSON.parse(payload);
    } catch {
      console.error("[Dinero Webhook] Invalid JSON payload");
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }

    console.warn(`[Dinero Webhook] Received event: ${data.EventType}`);

    // Find the users connected to the Dinero organization
    const organizationId = data.Data.OrganizationId?.toString();
    const connectedUserIds = organizationId
      ? await findConnectedUserIds("dinero", organizationId)
      : [];

    if (connectedUserIds.length === 0) {
      console.warn(
        `[Dinero Webhook] No user found for organization ${organizationId}. Event logged but not processed.`,
      );
      // Return success to Dinero (we received it) but don't process further
      return NextResponse.json({ received: true, processed: false });
    }

    finishDelivery = await claimAccountingDelivery(
      "dinero",
      data.EventType,
      payload,
    );
    if (!finishDelivery) {
      return NextResponse.json({ received: true, duplicate: true });
    }

    const multipleUsers = connectedUserIds.length > 1;
    if (multipleUsers) {
      console.warn(
        `[Dinero Webhook] ${connectedUserIds.length} users are connected to organization ${organizationId}`,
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
        integrationType: "dinero",
        operation: `webhook_${data.EventType.toLowerCase()}`,
        status: "pending",
        metadata: logMetadata,
      })
      .returning();

    // Handle specific events
    switch (data.EventType) {
      case "InvoicePaid": {
        if (!data.Data.InvoiceId) break;

        const linkedInvoices = await findLinkedInvoices(
          "dinero",
          data.Data.InvoiceId,
          connectedUserIds,
        );

        if (linkedInvoices.length > 0) {
          if (linkedInvoices.length > 1) {
            console.warn(
              `[Dinero Webhook] ${linkedInvoices.length} invoices are linked to Dinero invoice ${data.Data.InvoiceId}`,
            );
          }

          let settled = 0;
          for (const invoice of linkedInvoices) {
            const paid = await settlePaidInvoice(
              "dinero",
              data.Data.InvoiceId,
              invoice,
              data.Data.PaymentDate
                ? new Date(data.Data.PaymentDate)
                : new Date(),
            );
            if (paid) settled++;
            console.warn(
              `[Dinero Webhook] Invoice ${invoice.invoiceNumber} ${paid ? "marked as paid" : "is not changed"} (Dinero ID: ${data.Data.InvoiceId})`,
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
            `[Dinero Webhook] No matching invoice found for Dinero invoice ${data.Data.InvoiceId}`,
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

      case "InvoiceBooked": {
        if (!data.Data.InvoiceId) break;

        // Update sync log
        await db
          .update(integrationSyncLogs)
          .set({
            status: "success",
            itemsProcessed: 1,
          })
          .where(eq(integrationSyncLogs.id, logEntry.id));

        console.warn(
          `[Dinero Webhook] Invoice ${data.Data.InvoiceNumber} booked`,
        );
        break;
      }

      case "InvoiceSent": {
        if (!data.Data.InvoiceId) break;

        // Update sync log
        await db
          .update(integrationSyncLogs)
          .set({
            status: "success",
            itemsProcessed: 1,
          })
          .where(eq(integrationSyncLogs.id, logEntry.id));

        console.warn(
          `[Dinero Webhook] Invoice ${data.Data.InvoiceNumber} sent`,
        );
        break;
      }

      case "ContactCreated":
      case "ContactUpdated": {
        // Could be used to sync contact changes back to TimeTrack
        await db
          .update(integrationSyncLogs)
          .set({
            status: "success",
            itemsProcessed: 1,
          })
          .where(eq(integrationSyncLogs.id, logEntry.id));

        console.warn(`[Dinero Webhook] Contact event: ${data.EventType}`);
        break;
      }

      default:
        console.warn(
          `[Dinero Webhook] Unhandled event type: ${data.EventType}`,
        );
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
    console.error("[Dinero Webhook] Error:", error);
    // Capture to Sentry so real infrastructure failures still surface,
    // even though we return 200 to prevent provider retry-storm.
    captureRouteError(error, {
      route: "/api/webhooks/dinero",
      type: "webhook",
    });
    return NextResponse.json(
      { received: true, error: "handler_failed" },
      { status: 200 },
    );
  }
}
