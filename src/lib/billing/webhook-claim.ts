import { and, eq, lt, or } from "drizzle-orm";
import { WEBHOOK_STATUS_NEEDS_REVIEW } from "@/lib/billing/duplicate-subscriptions";
import type { db as DbHandle } from "@/lib/db";
import { webhookEvents } from "@/lib/db/schema";

type Db = typeof DbHandle;

/** En 'processing'-række ældre end dette regnes som en død handler. */
export const CLAIM_STALE_MS = 5 * 60 * 1000;

const isStaleClaim = (now: Date) =>
  and(
    eq(webhookEvents.status, "processing"),
    lt(webhookEvents.processedAt, new Date(now.getTime() - CLAIM_STALE_MS)),
  );

/** Et event, der ikke er behandlet færdigt: det fejlede eller er i gang. */
export const isUnfinished = (status: string | undefined) =>
  status === "error" || status === "processing";

/**
 * Et krav før behandling udelukker to samtidige leveringer af samme event. Kravet lykkes
 * for et nyt event, et event der fejlede, og et krav fra en handler, der er
 * død (en 'processing'-række ældre end CLAIM_STALE_MS). Bruges af Stripe,
 * Alunta og de signerede Billy/Dinero-leveringer.
 */
export async function claimWebhookEvent(
  db: Db,
  event: { id: string; type: string; source?: string },
  now: Date = new Date(),
): Promise<boolean> {
  const rows = await db
    .insert(webhookEvents)
    .values({
      eventId: event.id,
      source: event.source ?? "stripe",
      eventType: event.type,
      status: "processing",
      processedAt: now,
    })
    .onConflictDoUpdate({
      target: webhookEvents.eventId,
      set: {
        status: "processing",
        errorMessage: null,
        processedAt: now,
      },
      setWhere: or(eq(webhookEvents.status, "error"), isStaleClaim(now)),
    })
    .returning({ id: webhookEvents.id });
  return rows.length > 0;
}

/**
 * Når kravet ikke lykkes: er eventet behandlet færdigt? Ellers er udfaldet
 * ukendt. Den anden handler kan dø, så afsenderen skal prøve igen og må ikke få
 * en kvittering.
 */
export async function isWebhookEventFinished(
  db: Db,
  eventId: string,
): Promise<boolean> {
  const row = await db.query.webhookEvents.findFirst({
    where: eq(webhookEvents.eventId, eventId),
    columns: { status: true },
  });
  return !!row && !isUnfinished(row.status);
}

/**
 * Et event, der ikke kan prøves igen uden risiko for at gøre arbejdet to gange:
 * er handleren død, venter det på et menneske. Sand, når det blev parkeret nu.
 */
export async function parkStaleClaim(
  db: Db,
  eventId: string,
  note: string,
  now: Date,
): Promise<boolean> {
  const rows = await db
    .update(webhookEvents)
    .set({
      status: WEBHOOK_STATUS_NEEDS_REVIEW,
      errorMessage: note,
      processedAt: now,
    })
    .where(and(eq(webhookEvents.eventId, eventId), isStaleClaim(now)))
    .returning({ id: webhookEvents.id });
  return rows.length > 0;
}

/**
 * `webhook_events.source` for en kundes egen Alunta-webhook. Kolonnen er 50
 * tegn, og et uuid fylder 36, så præfikset skal være kort.
 */
export function aluntaKlippekortSource(tokenId: string): string {
  return `alunta-kk:${tokenId}`;
}
