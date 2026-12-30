import { and, eq } from "drizzle-orm";
import { type AluntaSubscription, alunta } from "@/lib/alunta";
import {
  canAutoExpandTier,
  seatsAfterExpand,
  seatsSyncPlan,
} from "@/lib/billing/auto-seats-rules";
import {
  hasAutomaticSeats,
  resumeStoppedSeats,
  stopLastSeat,
} from "@/lib/billing/empty-seats";
import {
  type BoughtSeats,
  boughtSeats,
  loadSeatAddOns,
  seatsToAdjust,
} from "@/lib/billing/seat-addons";
import {
  clearAutoStop,
  endKeepSeats,
  loadPendingStops,
  loadSeatStops,
  UNSETTLED_MS,
} from "@/lib/billing/seat-stops";
import { countSeatUsage } from "@/lib/billing/seat-usage";
import { includedSeatsForTier } from "@/lib/config";
import { db } from "@/lib/db";
import { subscriptions } from "@/lib/db/schema";
import { notifyAdmin } from "@/lib/notifications/admin";
import { isStoreManaged } from "@/lib/store-billing/state";
import { captureRouteError } from "@/lib/utils/sentry";

/**
 * Pladser følger FAKTISK brug (Mads 8/9-2026): en Team-/Business-kunde
 * betaler i Alunta kun for de ekstra pladser der er i brug (medlemmer +
 * afventende invitationer ud over de inkluderede) — aldrig for tomme
 * pladser. TimeTrack er sandheden for forbruget; Alunta følger med op ved
 * invitation og ned ved medlemsfjernelse/daglig afstemning. Alunta kan ikke
 * have 0 på et pladsabonnement, så bruges ingen ekstra pladser, sættes det til 1,
 * og fornyelsen stoppes, når det er entydigt og AUTOMATIC_SEAT_STOPS er tændt
 * (empty-seats.ts).
 *
 * Undtagelsen er pladser fra et køb, der har erstattet andre pladser. Der har
 * kunden selv valgt antallet, så det hæves kun af et nyt køb eller af en
 * invitation, der lægger præcis én plads til (boughtSeats).
 */

export type SeatsSyncResult =
  | {
      ok: true;
      seatsUsed: number;
      quantity: number;
      maxSeats: number;
      changed: boolean;
      /** Flere er i brug, end kunden har købt, og antallet er ikke hævet. */
      short?: boolean;
      /** En tom plads fornyes stadig, fordi AUTOMATIC_SEAT_STOPS er slukket. */
      held?: boolean;
    }
  /** `error`: vi kunne ikke få svar, så det er uvist, om antallet passer. */
  | { ok: false; reason: string; error?: unknown };

/**
 * Sæt Aluntas seats-add-on til det faktiske forbrug (+ `reserve` pladser der
 * er ved at blive taget, fx en invitation under oprettelse) og opdatér
 * orgens maxSeats/seatCount til inkluderede + quantity. Fejler blødt.
 */
export async function syncSeatsToUsage(
  orgId: string,
  opts: { reserve?: number; reason: string },
): Promise<SeatsSyncResult> {
  return syncSeats(orgId, opts, true);
}

function loadSeatsRow(orgId: string) {
  return db.query.subscriptions.findFirst({
    where: eq(subscriptions.organizationId, orgId),
    columns: {
      id: true,
      userId: true,
      organizationId: true,
      planTier: true,
      status: true,
      cancelAtPeriodEnd: true,
      maxSeats: true,
      aluntaSubscriptionId: true,
      aluntaCustomerId: true,
      storeProvider: true,
      storeStatus: true,
    },
  });
}

/** Så længe må siden vente på Alunta. */
const LOOKUP_MS = 4000;

/**
 * Får den næste invitation selv en plads? Kun når der er et pladsabonnement at
 * hæve eller genoptage; ellers skal pladsen købes. Svarer Alunta ikke, siges ja
 * som hidtil: invitationen prøver under alle omstændigheder selv.
 */
export async function nextSeatIsAutomatic(orgId: string): Promise<boolean> {
  const sub = await loadSeatsRow(orgId);
  if (!sub || isStoreManaged(sub) || !canAutoExpandTier(sub)) return false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const slow = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(true), LOOKUP_MS);
  });
  const lookup = async () => {
    const usage = await countSeatUsage(db, orgId);
    const included = includedSeatsForTier(sub.planTier ?? "team");
    return hasAutomaticSeats(db, sub, usage.total - included);
  };
  try {
    return await Promise.race([lookup().catch(() => true), slow]);
  } finally {
    clearTimeout(timer);
  }
}

async function syncSeats(
  orgId: string,
  opts: { reserve?: number; reason: string },
  recheck: boolean,
): Promise<SeatsSyncResult> {
  const sub = await loadSeatsRow(orgId);
  if (!sub) return { ok: false, reason: "intet org-abonnement" };
  // Købt i appen: et gammelt Alunta-link siger intet om de pladser.
  if (isStoreManaged(sub)) return { ok: false, reason: "købt i appen" };
  if (!canAutoExpandTier(sub)) {
    return {
      ok: false,
      reason: `tier/status tillader ikke (${sub.planTier}/${sub.status})`,
    };
  }

  const tier = sub.planTier ?? "team";
  const included = includedSeatsForTier(tier);
  const usage = await countSeatUsage(db, orgId);
  const seatsUsed = usage.total + (opts.reserve ?? 0);

  const before = new Date();
  let seatsSub: AluntaSubscription | null;
  let bought: BoughtSeats | null = null;
  try {
    const addOns = await loadSeatAddOns(db, sub);
    seatsSub = seatsToAdjust(addOns);
    // Vi stoppede fornyelsen, da pladsen var tom. Nu bruges den igen.
    if (!seatsSub && seatsUsed > included) {
      seatsSub = await resumeStoppedSeats(db, sub);
    }
    bought = seatsSub && boughtSeats(addOns, seatsSub);
  } catch (err) {
    return {
      ok: false,
      reason: `Alunta-opslag fejlede: ${err instanceof Error ? err.message : String(err)}`,
      error: err,
    };
  }
  if (usage.total > included && sub.aluntaSubscriptionId) {
    // Kunden valgte at beholde tomme pladser. Nu er de i brug, og så følger de
    // brugen igen. En fejl må ikke stoppe afstemningen.
    await endKeepSeats(db, sub.aluntaSubscriptionId).catch((err) =>
      captureRouteError(err, {
        route: "billing/auto-seats",
        extra: { subscriptionRowId: sub.id },
      }),
    );
  }
  if (!seatsSub) return { ok: false, reason: "intet pladsabonnement i Alunta" };
  if (usage.total > included) {
    // Pladserne løber og er i brug, så et gammelt spor af vores stop gælder ikke
    // længere. Et nyt kan stadig være ved at lande.
    await clearAutoStop(
      db,
      seatsSub.uuid,
      new Date(before.getTime() - UNSETTLED_MS),
    ).catch((err) =>
      captureRouteError(err, {
        route: "billing/auto-seats",
        extra: { subscriptionRowId: sub.id },
      }),
    );
  }

  const currentQuantity = seatsSub.quantity ?? 0;
  const plan = seatsSyncPlan({
    tier,
    seatsUsed,
    currentQuantity,
    currentMaxSeats: sub.maxSeats ?? 0,
  });
  let quantity = plan.targetQuantity;
  let maxSeats = plan.targetMaxSeats;
  if (bought) {
    const missing = seatsUsed - included - bought.paid;
    if (opts.reserve) {
      // Kun den nye plads må lægges til, og aldrig på erstattede pladser.
      if (missing > (bought.replaced ? 0 : opts.reserve)) {
        return { ok: false, reason: "flere pladser i brug, end der er købt" };
      }
    } else if (missing > 0 && quantity > currentQuantity) {
      // Alle beholder adgangen. Den daglige afstemning retter selv maxSeats, og
      // siden viser administratoren, hvor mange pladser der mangler at blive købt.
      return {
        ok: true,
        seatsUsed,
        quantity: currentQuantity,
        maxSeats: sub.maxSeats ?? 0,
        changed: false,
        short: true,
      };
    }
    if (quantity > currentQuantity) {
      quantity = currentQuantity + Math.max(0, missing);
      maxSeats = seatsAfterExpand(tier, bought.paid + Math.max(0, missing));
    }
  }
  const changeQuantity = quantity !== currentQuantity;
  const changeMaxSeats = maxSeats !== (sub.maxSeats ?? 0);
  if (changeQuantity && quantity > currentQuantity) {
    // Kunden har stoppet pladserne, og stoppet venter. Nye pladser skal købes
    // som et nyt abonnement, som stoppet ikke rører.
    if ((await loadPendingStops(db, [seatsSub.uuid])).length > 0) {
      return { ok: false, reason: "kunden har stoppet pladserne" };
    }
  }
  if (changeQuantity) {
    try {
      await alunta.subscriptions.updateQuantity(seatsSub.uuid, quantity);
    } catch (err) {
      return {
        ok: false,
        reason: `Alunta afviste quantity-ændring: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
  if (changeQuantity || changeMaxSeats) {
    await storeMaxSeats(sub.id, orgId, maxSeats);
  }
  if (changeQuantity) {
    await notifyAdmin("seat_drift", {
      reason: `Pladser fulgte forbrug — org ${orgId}: Alunta quantity ${currentQuantity} → ${quantity}, maxSeats ${sub.maxSeats} → ${maxSeats} (${seatsUsed} i brug). Årsag: ${opts.reason}.`,
    });
  }

  let stopped = false;
  let held = false;
  if (seatsUsed <= included) {
    const result = await stopLastSeat(db, sub);
    held = result.state === "held";
    if (result.state === "unknown") return { ok: false, reason: result.reason };
    stopped = result.state === "stopped";
    if (result.state === "stopped") {
      await notifyAdmin("seat_drift", {
        reason: `Ingen ekstra pladser i brug — org ${orgId}: fornyelsen er stoppet hos Alunta (${result.uuid}). Pladsen kan bruges til slutdatoen. Årsag: ${opts.reason}.`,
      });
    }
    // En invitation kan være kommet til, mens pladsen blev stoppet. Den ser
    // enten sporet (resumeSeatsInUse), eller også ser optællingen her den.
    const now = await countSeatUsage(db, orgId);
    if (recheck && now.total > included) return syncSeats(orgId, opts, false);
  }

  return {
    ok: true,
    seatsUsed,
    quantity,
    maxSeats,
    changed: changeQuantity || changeMaxSeats || stopped,
    ...(held && { held }),
  };
}

async function storeMaxSeats(
  id: string,
  orgId: string,
  maxSeats: number,
): Promise<void> {
  await db
    .update(subscriptions)
    .set({ maxSeats, seatCount: maxSeats })
    .where(
      and(eq(subscriptions.id, id), eq(subscriptions.organizationId, orgId)),
    );
}

/**
 * Kaldes, når nogen er inviteret eller kommet ind: har vi stoppet fornyelsen af
 * tomme pladser, så lad dem løbe videre, når de bruges igen. Uden et spor
 * spørges Alunta ikke.
 */
export async function resumeSeatsInUse(orgId: string): Promise<void> {
  const sub = await db.query.subscriptions.findFirst({
    where: eq(subscriptions.organizationId, orgId),
    columns: { aluntaSubscriptionId: true },
  });
  const stops = await loadSeatStops(db, sub?.aluntaSubscriptionId ?? null);
  if (![...stops.values()].some((s) => s.auto)) return;
  const result = await syncSeatsToUsage(orgId, {
    reason: "pladserne bruges igen",
  });
  // Den daglige afstemning prøver igen.
  if (!result.ok) {
    captureRouteError(new Error("Stoppede pladser blev ikke genoptaget"), {
      route: "billing/auto-seats",
      extra: { orgId, reason: result.reason },
    });
  }
}

/** Som resumeSeatsInUse, men ingen venter på den, og en fejl vælter intet. */
export function resumeSeatsInUseLater(orgId: string): void {
  void resumeSeatsInUse(orgId).catch((err) =>
    captureRouteError(err, { route: "billing/auto-seats", extra: { orgId } }),
  );
}

export type AutoExpandResult =
  | { expanded: true; newMaxSeats: number; newQuantity: number }
  | { expanded: false; reason: string };

/**
 * Bruges af invitations-hooket: reservér én plads til den nye invitation.
 * "expanded" = der er nu kapacitet til den.
 */
export async function tryAutoExpandSeats(
  orgId: string,
): Promise<AutoExpandResult> {
  const r = await syncSeatsToUsage(orgId, {
    reserve: 1,
    reason: "invitation",
  });
  if (!r.ok) return { expanded: false, reason: r.reason };
  if (r.maxSeats < r.seatsUsed) {
    return { expanded: false, reason: "tierens pladsloft er nået" };
  }
  return { expanded: true, newMaxSeats: r.maxSeats, newQuantity: r.quantity };
}
