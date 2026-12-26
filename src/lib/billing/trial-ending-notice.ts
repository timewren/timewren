import { createHash } from "node:crypto";
import { and, eq, inArray, lt, or } from "drizzle-orm";
import type { db as DbHandle } from "@/lib/db";
import { emailDeliveryLogs } from "@/lib/db/schema";
import { CLAIM_STALE_MS } from "./webhook-claim";

type Db = typeof DbHandle;

// Uden runtime-import af @/lib/db, som trial-expired-queue.ts.

/** templateType i email_delivery_logs for varslet før kortet trækkes (#1291). */
const TRIAL_ENDING_TEMPLATE = "trial_ending";

/**
 * Et krav ældre end dette tilhører en død handler (som webhook_events) og må
 * overtages. Nåede den at sende, fanger Resends idempotensnøgle gentagelsen.
 */
export const TRIAL_ENDING_STALE_MS = CLAIM_STALE_MS;

export interface TrialEndingNotice {
  /** Prøvens identitet (abonnement og prøvens start), ikke slutdatoen. */
  trialKey: string;
  subscriptionId: string;
  organizationId: string;
  userId: string;
  to: string;
}

export type TrialEndingClaim =
  | { outcome: "claimed"; id: string; claimedAt: Date }
  | { outcome: "already_sent" }
  /** En anden handler er ved at sende; udfaldet er ukendt. */
  | { outcome: "in_progress" };

export interface TrialEndingResult {
  /** `failed` og `skipped` (må ikke få mail) kan kræves igen af et nyt event. */
  status: "sent" | "skipped" | "failed";
  messageId?: string;
}

/**
 * Samme nøgle giver samme række-id i email_delivery_logs, så primærnøglen selv
 * udelukker dubletter.
 */
export function noticeId(template: string, key: string): string {
  const hex = createHash("sha256").update(`${template}/${key}`).digest("hex");
  // UUID version 8 (egen definition), variant 10.
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Tag varslet for en prøve i email_delivery_logs, før mailen sendes. Ét
 * statement afgør det, så to samtidige events ikke begge kan sende.
 */
export async function claimTrialEndingNotice(
  db: Db,
  { trialKey, subscriptionId, organizationId, userId, to }: TrialEndingNotice,
  now: Date,
): Promise<TrialEndingClaim> {
  const id = noticeId(TRIAL_ENDING_TEMPLATE, trialKey);
  const claim = {
    to,
    userId,
    status: "sending",
    sentAt: now,
    errorMessage: null,
  };
  const [claimed] = await db
    .insert(emailDeliveryLogs)
    .values({
      id,
      ...claim,
      // Emnet er på modtagerens sprog og står i sent_emails.
      subject: "",
      templateType: TRIAL_ENDING_TEMPLATE,
      metadata: { subscriptionId, organizationId, trialKey },
    })
    .onConflictDoUpdate({
      target: emailDeliveryLogs.id,
      set: claim,
      setWhere: or(
        inArray(emailDeliveryLogs.status, ["failed", "skipped"]),
        and(
          eq(emailDeliveryLogs.status, "sending"),
          lt(
            emailDeliveryLogs.sentAt,
            new Date(now.getTime() - TRIAL_ENDING_STALE_MS),
          ),
        ),
      ),
    })
    .returning({ id: emailDeliveryLogs.id });
  if (claimed) return { outcome: "claimed", id, claimedAt: now };

  const [row] = await db
    .select({ status: emailDeliveryLogs.status })
    .from(emailDeliveryLogs)
    .where(eq(emailDeliveryLogs.id, id));
  return { outcome: row?.status === "sent" ? "already_sent" : "in_progress" };
}

/** Skriv udfaldet, kun hvis kravet stadig er dette forsøgs. */
export async function finishTrialEndingNotice(
  db: Db,
  { id, claimedAt }: { id: string; claimedAt: Date },
  { status, messageId }: TrialEndingResult,
): Promise<void> {
  await db
    .update(emailDeliveryLogs)
    .set({
      status,
      messageId: messageId ?? null,
      errorMessage: status === "failed" ? "send failed, will retry" : null,
    })
    .where(
      and(
        eq(emailDeliveryLogs.id, id),
        eq(emailDeliveryLogs.status, "sending"),
        eq(emailDeliveryLogs.sentAt, claimedAt),
      ),
    );
}
