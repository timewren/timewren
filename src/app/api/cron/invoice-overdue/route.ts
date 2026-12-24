import { and, eq, isNotNull, lt } from "drizzle-orm";
import { withCronLogging } from "@/lib/cron/log-cron-run";
import { db } from "@/lib/db";
import { invoices } from "@/lib/db/schema";
import { notHeldBack } from "@/lib/invoices/follow-export";
import { sendNotification } from "@/lib/notifications";
import { channelFailures } from "@/lib/notifications/failures";
import { copenhagenDayStart, copenhagenToday } from "@/lib/time/copenhagen";
import {
  type CronFailure,
  captureCronErrors,
  cronFailure,
} from "@/lib/utils/sentry";
import { emitWebhookEvent } from "@/lib/webhooks/events";

// Automatisk overdue-status (#201): sendte fakturaer med overskredet
// forfaldsdato markeres som forfaldne. Uden dette står de som "sent" for
// evigt, og hverken rykker-flowet (#92), Revenue-at-risk (#153) eller
// invoice.overdue-webhooken har noget at arbejde med.
// Schedule: dagligt kl. 06:15 (cron-sidecar).

export const GET = withCronLogging("invoice-overdue", async (_request) => {
  const now = new Date();
  // Forfalden = dagen EFTER forfaldsdatoen (dansk konvention, og matcher
  // OpenInvoicesWidget der viser "Forfalder i dag" ved diffDays === 0).
  // Sammenlign derfor mod midnat i dag: kun dueDate FØR i dag rammes.
  // Dansk midnat uanset processens TZ (#649).
  const today = copenhagenToday(now);
  const startOfToday = copenhagenDayStart(today);

  const marked = await db
    .update(invoices)
    .set({ status: "overdue", updatedAt: now })
    .where(
      and(
        eq(invoices.status, "sent"),
        eq(invoices.kind, "invoice"),
        isNotNull(invoices.dueDate),
        lt(invoices.dueDate, startOfToday),
        // En faktura, som en eksport lige har markeret som sendt, venter
        notHeldBack(today),
      ),
    )
    .returning({
      id: invoices.id,
      userId: invoices.userId,
      organizationId: invoices.organizationId,
      clientId: invoices.clientId,
      invoiceNumber: invoices.invoiceNumber,
      amount: invoices.amount,
      dueDate: invoices.dueDate,
    });

  const errors: CronFailure[] = [];
  // Webhooks pr. faktura + én notifikation pr. bruger (ikke pr. faktura)
  const byUser = new Map<string, typeof marked>();
  for (const inv of marked) {
    emitWebhookEvent({
      userId: inv.userId,
      orgId: inv.organizationId,
      eventType: "invoice.overdue",
      eventId: inv.id,
      data: { invoice: inv },
      clientId: inv.clientId,
    });
    const list = byUser.get(inv.userId) ?? [];
    list.push(inv);
    byUser.set(inv.userId, list);
  }

  // Fakturaer, hvis ejer ikke fik (hele) beskeden.
  let unnotified = 0;
  for (const [userId, list] of byUser) {
    try {
      const numbers = list.map((i) => i.invoiceNumber).join(", ");
      const results = await sendNotification({
        type: "overdue_alert",
        userId,
        i18n: {
          key: list.length === 1 ? "invoiceOverdueOne" : "invoiceOverdueMany",
          values: { count: list.length, numbers },
        },
        url: "/dashboard/invoices?status=overdue",
      });
      const lost = channelFailures(userId, results, "Notifikation om forfald");
      if (lost.length > 0) unnotified += list.length;
      errors.push(...lost);
    } catch (err) {
      console.error("[Invoice Overdue] Notifikation fejlede:", err);
      unnotified += list.length;
      errors.push(cronFailure(userId, err, "Notifikation om forfald"));
    }
  }

  if (marked.length > 0) {
    console.warn(
      `[Invoice Overdue] Markerede ${marked.length} faktura(er) som forfaldne`,
    );
  }

  captureCronErrors(errors, "/api/cron/invoice-overdue");

  return {
    itemsProcessed: marked.length,
    itemsSucceeded: marked.length - unnotified,
    itemsFailed: unnotified,
    metadata: {
      usersNotified: byUser.size,
      ...(errors.length > 0 && { errors }),
    },
  };
});
