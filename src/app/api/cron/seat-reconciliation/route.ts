import { and, count, eq, isNotNull } from "drizzle-orm";
import {
  type AluntaSubscription,
  alunta,
  resolveAluntaPlanTier,
} from "@/lib/alunta";
import { syncSeatsToUsage } from "@/lib/billing/auto-seats";
import { canAutoExpandTier } from "@/lib/billing/auto-seats-rules";
import { isBillingEnabled } from "@/lib/billing/billing-enabled";
import { syncPaidSeatsOnFree } from "@/lib/billing/paid-seats-sync";
import {
  alarmPendingStop,
  finishPendingStop,
  paidExtraSeats,
  stopReplacedSeats,
} from "@/lib/billing/seat-addons";
import { loadPendingStops } from "@/lib/billing/seat-stops";
import { expectedSeatsForSubscription } from "@/lib/billing/seats";
import { isAluntaSeatsPlan } from "@/lib/config";
import { withCronLogging } from "@/lib/cron/log-cron-run";
import { db } from "@/lib/db";
import { members, subscriptions } from "@/lib/db/schema";
import { grantEnterpriseForTierSafe } from "@/lib/modules/plan-grants";
import { notifyAdmin } from "@/lib/notifications/admin";
import { isStoreManaged } from "@/lib/store-billing/state";
import {
  type CronFailure,
  captureCronErrors,
  cronFailure,
} from "@/lib/utils/sentry";

// Seat-reconciliation (#149): maxSeats opdateres kun af Alunta-webhooks —
// fejler en webhook, divergerer seats stille (gratis over-seats eller
// uretmæssig blokering). Dagligt cron afstemmer mod Alunta (sandhedskilde,
// auto-korrigerer) og mod faktisk medlemstal (alarm ved over-seat).
// Schedule: dagligt 07:20 (cron-sidecar).

/** Længste betalte periode er et år; lidt luft til opsigelse og slutdato. */
const PAID_SEATS_LOOKBACK_MS = 400 * 24 * 60 * 60 * 1000;

export const GET = withCronLogging("seat-reconciliation", async (_request) => {
  // Uden betalingsudbyder (selvhost) findes ingen planer eller prøveperioder
  if (!isBillingEnabled()) {
    return {
      itemsProcessed: 0,
      itemsSucceeded: 0,
      metadata: { skipped: "billing-disabled" },
    };
  }

  // Kun org-koblede Alunta-abonnementer — manuelle subs (admin-tildelte,
  // founding members) har intet aluntaSubscriptionId og afstemmes ikke.
  const subs = await db.query.subscriptions.findMany({
    where: isNotNull(subscriptions.aluntaSubscriptionId),
    columns: {
      id: true,
      organizationId: true,
      userId: true,
      aluntaSubscriptionId: true,
      aluntaCustomerId: true,
      status: true,
      cancelAtPeriodEnd: true,
      planTier: true,
      canceledAt: true,
      maxSeats: true,
      seatCount: true,
      storeProvider: true,
      storeStatus: true,
    },
  });

  // Rækker købt i appen springes over: deres (gamle) Alunta-link må aldrig
  // overskrive den tier og de pladser butikken har betalt for.
  const active = subs.filter(
    (s) =>
      s.organizationId &&
      (s.status === "active" || s.status === "trialing") &&
      !isStoreManaged(s),
  );

  let checked = 0;
  let corrected = 0;
  let overSeat = 0;
  /** Kun antallet: så mange tomme pladser ville være stoppet. */
  let emptySeatsHeld = 0;
  let failed = 0;

  const errors: CronFailure[] = [];

  // Pladser, kunden stoppede, mens vi genoptog dem. Først, så resten ser dem
  // som stoppet, og uanset om planen løber.
  const pendingStops = { finished: 0, waiting: 0, failed: 0 };
  const pending = await loadPendingStops(db).catch((err) => {
    pendingStops.failed++;
    failed++;
    errors.push(cronFailure(undefined, err, "ventende stop"));
    return [];
  });
  for (const stop of pending) {
    try {
      const { data } = await alunta.subscriptions.get(stop.seatUuid);
      const finished = await finishPendingStop(db, stop, data);
      pendingStops[finished ? "finished" : "waiting"]++;
      checked++;
    } catch (err) {
      pendingStops.failed++;
      failed++;
      errors.push(cronFailure(stop.seatUuid, err));
      await alarmPendingStop(stop, err);
    }
  }

  for (const sub of active) {
    // En fejl her må ikke stoppe resten af rækkens afstemning.
    const partFailed = (err: unknown, part: string) => {
      failed++;
      errors.push(cronFailure(sub.id, err, part));
    };
    try {
      // Før pladserne tælles: ellers kan antallet blive sat på det abonnement,
      // et betalt køb har erstattet.
      try {
        corrected += (await stopReplacedSeats(db, sub)).length;
      } catch (err) {
        partFailed(err, "erstattede pladser");
      }

      // Pladser følger forbrug (8/9-2026): for Team/Business med seats-add-on
      // sættes Aluntas quantity til faktisk brugte ekstra pladser (skruer også
      // NED når medlemmer er fjernet eller invitationer udløbet), før
      // Alunta-sandheds-tjekket nedenfor — så de to er enige. Pladser fra et
      // køb, der har erstattet andre, hæves ikke.
      let short = false;
      if (sub.organizationId && canAutoExpandTier(sub)) {
        const synced = await syncSeatsToUsage(sub.organizationId, {
          reason: "daglig afstemning",
        });
        if (synced.ok && synced.changed) corrected++;
        if (synced.ok && synced.held) emptySeatsHeld++;
        short = synced.ok && !!synced.short;
        if (!synced.ok && synced.error) partFailed(synced.error, "pladsantal");
      }

      // Læst igen: afstemningen ovenfor kan have sat antallet efter ét af flere
      // tilkøb, og en webhook kan have ændret rækken, siden kørslen begyndte.
      // Før opslaget hos Alunta, så et køb imens ikke overskrives med det gamle.
      const saved = await db.query.subscriptions.findFirst({
        where: eq(subscriptions.id, sub.id),
        columns: { maxSeats: true, planTier: true, aluntaSubscriptionId: true },
      });
      // Er planen skiftet imens, gælder opslaget nedenfor den gamle.
      if (saved?.aluntaSubscriptionId !== sub.aluntaSubscriptionId) continue;

      const { data: aluntaSub } = await alunta.subscriptions.get(
        sub.aluntaSubscriptionId as string,
      );
      checked++;

      const planTier = resolveAluntaPlanTier(aluntaSub.plan?.uuid);

      // Forventede pladser = inkluderede + SUM af betalte seats-add-on-subs'
      // quantity, med basens metadata.seat_count som kapacitets-gulv (#424
      // fund 3). Vigtigt: IKKE basens frosne metadata alene — den kender ikke
      // senere add-on-køb; og IKKE base-`quantity` (altid 1 på flat_rate).
      // Fuldt pagineret union af org- og user-nøglede kunder (fund 4) — en
      // enkelt side ville tavst kunne overse add-on-subs.
      // Union af external_customer_id OG customer_uuid: kunde As seats-add-on
      // (oprettet manuelt i Alunta) har external_customer_id=null på selve
      // subscriptionen, så det tidligere opslag gav [] og cronen "rettede"
      // 5 pladser ned til 2 (8/9-2026).
      const allSubs: AluntaSubscription[] =
        await alunta.subscriptions.listAllForCustomer(
          [sub.organizationId, sub.userId],
          sub.aluntaCustomerId,
        );
      // Opsagte pladser tæller med til deres betalte slutdato (#1679).
      const extraSeats = paidExtraSeats(allSubs);

      const metaSeatCountRaw = aluntaSub.metadata?.seat_count;
      const metaSeatCount =
        typeof metaSeatCountRaw === "string"
          ? Number.parseInt(metaSeatCountRaw, 10)
          : metaSeatCountRaw;

      const expectedSeats = expectedSeatsForSubscription({
        tier: planTier,
        // Basens metadata gælder kun som gulv når den linkede sub faktisk er
        // en base-plan — for legacy-rækker linket til en seats-sub tæller
        // dens quantity allerede med i extraSeats.
        baseMetaSeatCount: isAluntaSeatsPlan(aluntaSub.plan?.uuid)
          ? null
          : typeof metaSeatCount === "number"
            ? metaSeatCount
            : null,
        liveSeatsQuantities: [extraSeats],
      });

      const [{ value: memberCount }] = await db
        .select({ value: count() })
        .from(members)
        .where(eq(members.organizationId, sub.organizationId as string));

      // 1) maxSeats afviger fra Alunta → auto-korrigér (Alunta = sandhed)
      if (saved.maxSeats !== expectedSeats || saved.planTier !== planTier) {
        const written = await db
          .update(subscriptions)
          .set({ maxSeats: expectedSeats, seatCount: expectedSeats, planTier })
          .where(
            and(
              eq(subscriptions.id, sub.id),
              eq(
                subscriptions.aluntaSubscriptionId,
                sub.aluntaSubscriptionId as string,
              ),
              eq(subscriptions.maxSeats, saved.maxSeats),
              eq(subscriptions.planTier, saved.planTier),
            ),
          )
          .returning({ id: subscriptions.id });
        // En webhook har ændret rækken imens. Den ved bedst.
        if (written.length === 0) continue;
        // Tier rettet til Virksomhed → enterprise-modulet (best-effort).
        if (saved.planTier !== planTier) {
          await grantEnterpriseForTierSafe(
            db,
            sub.organizationId,
            planTier,
            "cron.seat-reconciliation",
          );
        }
        corrected++;
        await notifyAdmin("seat_drift", {
          reason: `Auto-korrigeret for org ${sub.organizationId}: maxSeats ${saved.maxSeats} → ${expectedSeats}, tier ${saved.planTier} → ${planTier} (Alunta ${sub.aluntaSubscriptionId}). Sandsynligvis en mistet webhook. Tjek admin/webhooks.`,
        });
      }

      // 2) Flere medlemmer end (korrigerede) pladser → alarm, ingen auto-
      //    handling (medlemsfjernelse er en menneskebeslutning)
      if (memberCount > expectedSeats) {
        overSeat++;
        // Mangler kunden selv at købe pladserne, står det på siden hos kunden.
        if (!short) {
          await notifyAdmin("seat_drift", {
            reason: `Over-seat for org ${sub.organizationId}: ${memberCount} medlemmer > ${expectedSeats} pladser (${planTier}). Nye accepts blokeres allerede; eksisterende medlemmer er over grænsen.`,
          });
        }
      }

      // 3) Statusdivergens: Alunta siger cancelled/expired, lokalt aktiv
      const aluntaInactive = ["cancelled", "canceled", "expired"].includes(
        aluntaSub.status?.toLowerCase?.() ?? "",
      );
      if (aluntaInactive && sub.status === "active") {
        await notifyAdmin("seat_drift", {
          reason: `Status-divergens for org ${sub.organizationId}: Alunta-status "${aluntaSub.status}" men lokalt "active" (${sub.aluntaSubscriptionId}). Webhook mistet? Brug finance.replayWebhookDelivery.`,
        });
      }
    } catch (err) {
      failed++;
      errors.push(cronFailure(sub.id, err));
      console.error(
        `[Seat Reconciliation] ${sub.id} fejlede:`,
        err instanceof Error ? err.message : err,
      );
    }
  }

  // Er planen slut, kan ekstra pladser være betalt længere (#1683). Retten
  // gemmes, når planen slutter; her fanges mistede webhooks og ældre
  // opsigelser. Alunta læses kun. Er retten ikke entydig, ændres intet, og
  // tilfældet tælles.
  const oldest = new Date(Date.now() - PAID_SEATS_LOOKBACK_MS);
  const planOver = subs.filter(
    (s) =>
      s.status === "canceled" &&
      (s.planTier === "team" || s.planTier === "business") &&
      (!s.canceledAt || s.canceledAt >= oldest) &&
      !isStoreManaged(s),
  );
  const paidSeats = { granted: 0, none: 0, unclear: 0 };
  for (const sub of planOver) {
    try {
      paidSeats[await syncPaidSeatsOnFree(db, sub)]++;
      checked++;
    } catch (err) {
      failed++;
      errors.push(cronFailure(sub.id, err));
      console.error(`[Seat Reconciliation] ${sub.id}: betalte pladser fejlede`);
    }
  }

  captureCronErrors(errors, "/api/cron/seat-reconciliation");

  return {
    itemsProcessed: checked + failed,
    itemsSucceeded: checked,
    itemsFailed: failed,
    metadata: {
      corrected,
      overSeat,
      emptySeatsHeld,
      skippedInactive: subs.length - active.length - planOver.length,
      paidSeatsAfterPlan: paidSeats,
      pendingStops,
      ...(errors.length > 0 && { errors }),
    },
  };
});
