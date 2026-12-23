import { and, eq, gte } from "drizzle-orm";
import { sendChurnPlaybookMail } from "@/lib/admin/churn-playbook-mail";
import { CHURN_PLAYBOOKS } from "@/lib/admin/churn-playbooks";
import { calculateChurnRisk } from "@/lib/admin/churn-risk";
import { isBillingEnabled } from "@/lib/billing/billing-enabled";
import { withCronLogging } from "@/lib/cron/log-cron-run";
import { db } from "@/lib/db";
import { churnPlaybookRuns } from "@/lib/db/schema";
import { notifyAdmin } from "@/lib/notifications/admin";
import {
  type CronFailure,
  captureCronErrors,
  cronFailure,
} from "@/lib/utils/sentry";

// Churn-playbooks (#152): dagligt cron der evaluerer risiko-scoren mod
// playbook-reglerne og udløser Discord-aktioner (og evt. mail til kunden)
// m. cooldown pr. bruger pr. playbook. Kill-switch: CHURN_PLAYBOOKS_DISABLED=1.
// Schedule: dagligt 08:30 (cron-sidecar).

export const GET = withCronLogging("churn-playbooks", async () => {
  if (process.env.CHURN_PLAYBOOKS_DISABLED === "1") {
    return {
      itemsProcessed: 0,
      itemsSucceeded: 0,
      itemsFailed: 0,
      metadata: { disabled: true },
    };
  }

  // Risiko-scoren og playbooks bygger på prøveperiode og abonnement. Uden
  // betalingsudbyder (selvhost) findes de ikke.
  if (!isBillingEnabled()) {
    return {
      itemsProcessed: 0,
      itemsSucceeded: 0,
      itemsFailed: 0,
      metadata: { skipped: "billing-disabled" },
    };
  }

  const now = new Date();
  const atRisk = await calculateChurnRisk(db, {
    limit: 200,
    minLevel: "medium",
  });

  let triggered = 0;
  let failed = 0;
  let skippedCooldown = 0;
  let mailed = 0;
  let mailFailed = 0;

  const errors: CronFailure[] = [];
  for (const user of atRisk) {
    for (const playbook of CHURN_PLAYBOOKS) {
      try {
        if (!playbook.matches(user)) continue;

        // Cooldown: én aktion pr. bruger pr. playbook pr. vindue
        const windowStart = new Date(now);
        windowStart.setDate(windowStart.getDate() - playbook.cooldownDays);
        const recent = await db.query.churnPlaybookRuns.findFirst({
          where: and(
            eq(churnPlaybookRuns.userId, user.userId),
            eq(churnPlaybookRuns.playbookKey, playbook.key),
            gte(churnPlaybookRuns.triggeredAt, windowStart),
          ),
          columns: { id: true },
        });
        if (recent) {
          skippedCooldown++;
        } else {
          // Log FØRST (cooldown-vinduet skal holde selv hvis Discord
          // fejler — hellere én mistet ping end daglig spam)
          await db.insert(churnPlaybookRuns).values({
            userId: user.userId,
            playbookKey: playbook.key,
            riskScore: user.riskScore,
            reasons: user.reasons,
          });
        }

        // Mailen prøves ved hver kørsel, også i cooldown: en udsat eller
        // fejlet mail må ikke vente, til prøven er udløbet. Den har sine egne
        // værn mod gentagelser. En fejlet kundemail må aldrig koste pinget.
        let mailNote = "";
        let mailSent = false;
        try {
          mailSent = await sendChurnPlaybookMail(playbook, user, now);
          if (mailSent) {
            mailed++;
            mailNote = " Mail er sendt til kunden.";
          }
        } catch (err) {
          mailFailed++;
          mailNote = " Mailen til kunden fejlede.";
          console.error(
            `[Churn Playbooks] mail ${playbook.key}/${user.userId} fejlede:`,
            err instanceof Error ? err.message : err,
          );
        }

        // I cooldown pinges kun, når den udsatte mail nu er sendt
        if (recent && !mailSent) continue;

        await notifyAdmin("churn_risk", {
          userName: user.name,
          userEmail: user.email,
          userId: user.userId,
          reason: `[${playbook.label}] ${playbook.message(user)}${mailNote}`,
        });
        if (!recent) triggered++;
      } catch (err) {
        failed++;
        errors.push(cronFailure(user.userId, err));
        console.error(
          `[Churn Playbooks] ${playbook.key}/${user.userId} fejlede:`,
          err instanceof Error ? err.message : err,
        );
      }
    }
  }

  captureCronErrors(errors, "/api/cron/churn-playbooks");

  return {
    itemsProcessed: triggered + failed,
    itemsSucceeded: triggered,
    itemsFailed: failed,
    metadata: {
      atRiskUsers: atRisk.length,
      skippedCooldown,
      mailed,
      mailFailed,
      ...(errors.length > 0 && { errors }),
    },
  };
});
