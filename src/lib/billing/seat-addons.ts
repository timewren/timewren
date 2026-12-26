import { and, eq, isNotNull, ne, or } from "drizzle-orm";
import {
  AluntaApiError,
  type AluntaSubscription,
  alunta,
  resolveAluntaPlanTier,
} from "@/lib/alunta";
import {
  cancelUnlessEnding,
  hasEnded,
  isUnderCancellation,
  runsUntil,
} from "@/lib/billing/alunta-ending";
import {
  clearSeatStop,
  loadSeatStops,
  recordSeatStop,
  type SeatStopDb,
  type SeatStops,
} from "@/lib/billing/seat-stops";
import { isLiveAluntaStatus, parseReplacesUuids } from "@/lib/billing/seats";
import { isAluntaSeatsPlan } from "@/lib/config";
import type { db as DbHandle } from "@/lib/db";
import { subscriptions } from "@/lib/db/schema";
import { notifyAdmin } from "@/lib/notifications/admin";
import { captureRouteError } from "@/lib/utils/sentry";

/**
 * Ekstra pladser er et særskilt abonnement hos Alunta ved siden af planen
 * (#1683). Rækken hos os er kun linket til planen, så pladserne slås op frisk
 * hver gang. En opsigelse stopper kun fornyelsen: pladserne løber til
 * udgangen af deres egen betalte periode, som kan slutte før eller efter
 * planens. Der opsiges derfor aldrig med en dato eller med det samme.
 */

type Db = Pick<typeof DbHandle, "query">;
type WriteDb = Db & SeatStopDb;

export interface SeatAddOnOwner {
  id: string;
  userId: string;
  organizationId: string | null;
  aluntaSubscriptionId: string | null;
  aluntaCustomerId: string | null;
}

export interface SeatAddOns {
  /** Kundens egne pladsabonnementer, der fornyes. */
  renewing: AluntaSubscription[];
  /** Kundens egne, opsagte, som er betalt og stadig løber. */
  ending: AluntaSubscription[];
  /** Kundens egne, der er sluttet. */
  ended: AluntaSubscription[];
  /**
   * Fornyes hos samme Alunta-kunde, men er ikke med sikkerhed denne plans
   * pladser. Røres aldrig, kun meldt til admin.
   */
  unclear: AluntaSubscription[];
  /** Planen, rækken er knyttet til, som den står hos Alunta. */
  plan: AluntaSubscription | null;
  /** Alle kundens abonnementer, også planer og sluttede. */
  all: AluntaSubscription[];
}

function isSeats(sub: AluntaSubscription): boolean {
  return isAluntaSeatsPlan(sub.plan?.uuid);
}

/** Opsagt, men betalt til og med slutdatoen. */
function isPaidEnding(sub: AluntaSubscription, now: Date): boolean {
  return runsUntil(sub, now) !== null && sub.end_reason !== "payment_failure";
}

function replaces(sub: AluntaSubscription): string[] | null {
  return parseReplacesUuids(sub.metadata?.replaces_subscription_uuids);
}

/**
 * Abonnementer, som et andet på listen har erstattet. Listen skal have alle
 * kundens abonnementer: ved en opgradering står de gamle pladser kun på den nye
 * plan, og et erstattet årligt tilkøb kan være betalt længere end det
 * månedlige, der afløste det.
 */
function replacedUuids(subs: AluntaSubscription[]): Set<string> {
  return new Set(subs.flatMap((s) => replaces(s) ?? []));
}

/** Et køb, der aldrig blev betalt, har ikke erstattet noget. */
function isPending(sub: AluntaSubscription): boolean {
  return sub.status?.toLowerCase() === "pending";
}

function sumQuantity(subs: AluntaSubscription[]): number {
  return subs.reduce((sum, s) => sum + Math.max(0, s.quantity ?? 0), 0);
}

/**
 * Antal betalte ekstra pladser: dem, der fornyes, plus opsagte frem til
 * slutdatoen (#1679). Et erstattet tilkøb tælles aldrig oven i det nye. Kan
 * det ikke ses, om et løbende tilkøb erstatter de opsagte (metadata mangler),
 * gælder det største af tallene i stedet for summen. `subs` skal være alle
 * kundens abonnementer, også planer.
 */
export function paidExtraSeats(
  subs: AluntaSubscription[],
  now: Date = new Date(),
): number {
  const seats = subs.filter(isSeats);
  const live = seats.filter((s) => isLiveAluntaStatus(s.status));
  const allEnding = seats.filter((s) => isPaidEnding(s, now));
  const replaced = replacedUuids(subs.filter((s) => !isPending(s)));
  const renewing = sumQuantity(live);
  const ending = sumQuantity(allEnding.filter((s) => !replaced.has(s.uuid)));
  return live.some((s) => replaces(s) === null)
    ? Math.max(renewing, ending)
    : renewing + ending;
}

/**
 * Slå kundens pladsabonnementer op hos Alunta. Kaster, hvis opslaget fejler:
 * kalderen må aldrig gå ud fra, at der ingen er.
 */
export async function loadSeatAddOns(
  db: Db,
  owner: SeatAddOnOwner,
  now: Date = new Date(),
): Promise<SeatAddOns> {
  const all = await alunta.subscriptions.listAllForCustomer(
    [owner.organizationId, owner.userId],
    owner.aluntaCustomerId,
  );
  // Andre konti med samme ejer eller samme Alunta-kunde: deres abonnementer
  // må ikke røres herfra.
  const others = await db.query.subscriptions.findMany({
    where: and(
      ne(subscriptions.id, owner.id),
      isNotNull(subscriptions.aluntaSubscriptionId),
      or(
        eq(subscriptions.userId, owner.userId),
        owner.aluntaCustomerId
          ? eq(subscriptions.aluntaCustomerId, owner.aluntaCustomerId)
          : undefined,
      ),
    ),
    columns: {
      aluntaSubscriptionId: true,
      aluntaCustomerId: true,
      organizationId: true,
    },
  });
  const linkedElsewhere = new Set(others.map((o) => o.aluntaSubscriptionId));
  const otherOrgs = new Set(others.map((o) => o.organizationId));

  const result: SeatAddOns = {
    renewing: [],
    ending: [],
    ended: [],
    unclear: [],
    plan: all.find((s) => s.uuid === owner.aluntaSubscriptionId) ?? null,
    all,
  };
  for (const sub of all) {
    if (sub.uuid === owner.aluntaSubscriptionId) continue;
    if (linkedElsewhere.has(sub.uuid)) continue;
    // Kundens id hos Alunta peger på én organisation, men kunden kan være delt.
    // Så siger det intet om, hvis pladserne er.
    const customerShared = others.some(
      (o) => !o.aluntaCustomerId || o.aluntaCustomerId === sub.customer?.uuid,
    );
    const externalId =
      sub.external_customer_id ||
      (customerShared ? null : sub.customer?.external_customer_id) ||
      null;
    const isOwnOrg = externalId === (owner.organizationId ?? owner.userId);
    if (!isOwnOrg && externalId && otherOrgs.has(externalId)) continue;
    // Bruger-id'et og Alunta-kunden kan dække flere organisationer. Så er kun
    // organisationens eget id entydigt.
    const own =
      isOwnOrg ||
      ((externalId === null || externalId === owner.userId) &&
        others.length === 0);
    const live = isLiveAluntaStatus(sub.status);
    if (own && isSeats(sub)) {
      if (live) result.renewing.push(sub);
      else if (isPaidEnding(sub, now)) result.ending.push(sub);
      else if (hasEnded(sub, now)) result.ended.push(sub);
      else if (!isUnderCancellation(sub)) result.unclear.push(sub);
    } else if (live || isPending(sub)) {
      result.unclear.push(sub);
    }
  }
  return result;
}

/** Alarm uden persondata: kun id'er og hvad der er sket. */
export async function alarmSeatAddOns(
  owner: Pick<SeatAddOnOwner, "id">,
  message: string,
  subUuids: string[],
  error?: unknown,
): Promise<void> {
  const ids = subUuids.length > 0 ? ` Alunta: ${subUuids.join(", ")}.` : "";
  const reason = `${message} Række: ${owner.id}.${ids}`;
  console.error(`[Seat add-ons] ${reason}`);
  captureRouteError(error ?? new Error(message), {
    route: "billing/seat-addons",
    extra: { subscriptionRowId: owner.id, subUuids, message },
  });
  try {
    await notifyAdmin("subscription_mismatch", { reason });
  } catch {
    console.error("[Seat add-ons] Admin-beskeden kunne ikke sendes");
  }
}

export type CancelPlanResult =
  | { ok: false; failed: "lookup" | "seats" | "plan"; seatsStopped: number }
  | {
      ok: true;
      needsReview: boolean;
      /** Planen, som Alunta har den efter opsigelsen. */
      plan: AluntaSubscription | null;
    };

/**
 * Husk, at kunden selv stoppede pladserne her. Uden sporet kan de ikke
 * genoptages, så en fejl må ikke vælte opsigelsen.
 */
async function rememberStop(
  db: WriteDb,
  owner: SeatAddOnOwner,
  seat: AluntaSubscription,
  withPlan: boolean,
): Promise<void> {
  if (!owner.aluntaSubscriptionId) return;
  try {
    await recordSeatStop(db, owner, owner.aluntaSubscriptionId, seat, withPlan);
  } catch (err) {
    captureRouteError(err, {
      route: "billing/seat-addons",
      extra: { subscriptionRowId: owner.id, seatUuid: seat.uuid },
    });
  }
}

/**
 * Opsig planen og dens ekstra pladser. Pladserne først: fejler de, er planen
 * urørt, og kunden kan prøve igen med samme knap. Omvendt ville pladserne
 * blive trukket videre bag en plan, der ser opsagt ud. Det, der allerede er
 * opsagt, springes over, så et nyt forsøg kun gør resten færdigt.
 */
export async function cancelPlanAndSeats(
  db: WriteDb,
  owner: SeatAddOnOwner,
  /** Null, når kun pladserne skal stoppes. */
  planUuid: string | null,
): Promise<CancelPlanResult> {
  let addOns: SeatAddOns;
  try {
    addOns = await loadSeatAddOns(db, owner);
  } catch (err) {
    await alarmSeatAddOns(
      owner,
      "Opsigelse stoppet: opslaget af ekstra pladser hos Alunta fejlede. Intet er opsagt.",
      [],
      err,
    );
    return { ok: false, failed: "lookup", seatsStopped: 0 };
  }

  const withPlan = planUuid !== null && isLiveAluntaStatus(addOns.plan?.status);
  const failed: string[] = [];
  let failure: unknown;
  for (const sub of addOns.renewing) {
    try {
      await cancelUnlessEnding(sub.uuid, (stopped) =>
        rememberStop(db, owner, stopped, withPlan),
      );
    } catch (err) {
      failed.push(sub.uuid);
      failure = err;
    }
  }
  const seatsStopped = sumQuantity([
    ...addOns.ending,
    ...addOns.renewing.filter((s) => !failed.includes(s.uuid)),
  ]);
  if (failed.length > 0) {
    await alarmSeatAddOns(
      owner,
      "Opsigelse ikke gennemført: ekstra pladser kunne ikke opsiges, og planen er ikke opsagt i dette forsøg.",
      failed,
      failure,
    );
    return { ok: false, failed: "seats", seatsStopped };
  }

  let plan: AluntaSubscription | null = null;
  if (planUuid) {
    try {
      plan = await cancelUnlessEnding(planUuid);
    } catch (err) {
      await alarmSeatAddOns(
        owner,
        seatsStopped > 0
          ? "Planen kunne ikke opsiges, men dens ekstra pladser er opsagt."
          : "Planen kunne ikke opsiges.",
        [planUuid],
        err,
      );
      return { ok: false, failed: "plan", seatsStopped };
    }
  }

  if (addOns.unclear.length > 0) {
    await alarmSeatAddOns(
      owner,
      "Kunden har opsagt, men et løbende abonnement hos Alunta kan ikke knyttes sikkert til planen. Det er ikke opsagt. Tjek det manuelt.",
      addOns.unclear.map((s) => s.uuid),
    );
  }
  return { ok: true, needsReview: addOns.unclear.length > 0, plan };
}

/**
 * Pladserne, der må genoptages, eller null. Et uventet træk er værre end at
 * skulle købe pladser igen, så der skal være bevis for det hele (#1683):
 * - præcis ét opsagt tilkøb og ingen andre pladser, der løber eller er uklare
 * - det er ikke erstattet ifølge noget af kundens abonnementer
 * - det hører til samme plantype som planen
 * - kunden stoppede det selv her i appen, og slutdatoen er den samme. Skal det
 *   følge planen, er det desuden opsagt sammen med den.
 */
export function resumableSeats(
  addOns: SeatAddOns,
  stops: SeatStops,
  { withPlan }: { withPlan: boolean },
): AluntaSubscription | null {
  if (addOns.renewing.length > 0 || addOns.unclear.some(isSeats)) return null;
  const replaced = replacedUuids(addOns.all);
  const [seat, ...rest] = addOns.ending.filter((s) => !replaced.has(s.uuid));
  if (!seat || rest.length > 0) return null;
  if (seat.end_reason === "customer_cancellation") return null;
  if (
    !addOns.plan ||
    resolveAluntaPlanTier(seat.plan?.uuid) !==
      resolveAluntaPlanTier(addOns.plan.plan?.uuid)
  ) {
    return null;
  }
  const stop = stops.get(seat.uuid);
  if (!stop || (withPlan && !stop.withPlan)) return null;
  const drift = Math.abs(
    stop.endsAt.getTime() - (toDate(seat.end_date)?.getTime() ?? 0),
  );
  return drift < 24 * 60 * 60 * 1000 ? seat : null;
}

/** Sporene læses først: et samtidigt klik må ikke nå at rydde dem imellem. */
async function loadWithStops(db: Db, owner: SeatAddOnOwner) {
  const stops = await loadSeatStops(db, owner.aluntaSubscriptionId);
  return { stops, addOns: await loadSeatAddOns(db, owner) };
}

async function resumeUnlessLive(uuid: string): Promise<void> {
  try {
    await alunta.subscriptions.resume(uuid);
  } catch (err) {
    if (!(err instanceof AluntaApiError) || err.status !== 422) throw err;
    const { data } = await alunta.subscriptions.get(uuid);
    if (!isLiveAluntaStatus(data.status)) throw err;
  }
}

/** Genoptag ét tilkøb, og ryd sporet, når det løber igen. */
async function resumeSeats(
  db: WriteDb,
  owner: SeatAddOnOwner,
  seat: AluntaSubscription,
): Promise<boolean> {
  try {
    await resumeUnlessLive(seat.uuid);
  } catch (err) {
    await alarmSeatAddOns(
      owner,
      "Planen løber, men det er ikke bekræftet, at dens ekstra pladser er genoptaget.",
      [seat.uuid],
      err,
    );
    return false;
  }
  try {
    await clearSeatStop(db, seat.uuid);
  } catch (err) {
    captureRouteError(err, {
      route: "billing/seat-addons",
      extra: { subscriptionRowId: owner.id, seatUuid: seat.uuid },
    });
  }
  return true;
}

export type ReactivatePlanResult =
  | { ok: false }
  | {
      ok: true;
      /** Pladsernes tilstand kunne ikke læses, så de er ikke rørt. */
      seatsUnknown: boolean;
      /** Pladser, der ikke kunne genoptages på grund af en fejl. */
      seatsFailed: number;
      /** Pladser, der ikke fortsætter. */
      seatsGone: number;
    };

/**
 * Genoptag planen og derefter dens ekstra pladser. Planen først, så kunden
 * aldrig betaler for pladser uden en plan. Pladserne kun, når der er bevis for
 * dem, og kunden fik at vide, at de følger med.
 */
export async function reactivatePlanAndSeats(
  db: WriteDb,
  owner: SeatAddOnOwner,
  planUuid: string,
  canceledAt: Date | null,
  { includeSeats }: { includeSeats: boolean },
): Promise<ReactivatePlanResult> {
  let loaded: Awaited<ReturnType<typeof loadWithStops>> | null = null;
  try {
    loaded = await loadWithStops(db, owner);
  } catch (err) {
    await alarmSeatAddOns(
      owner,
      "Planen genoptages, men opslaget af dens ekstra pladser fejlede. Pladserne er ikke rørt.",
      [],
      err,
    );
  }
  try {
    await resumeUnlessLive(planUuid);
  } catch (err) {
    await alarmSeatAddOns(
      owner,
      "Det er ikke bekræftet, at planen er genoptaget. Pladserne er ikke rørt.",
      [planUuid],
      err,
    );
    return { ok: false };
  }
  if (!loaded) {
    return { ok: true, seatsUnknown: true, seatsFailed: 0, seatsGone: 0 };
  }

  const { addOns, stops } = loaded;
  const seat = includeSeats
    ? resumableSeats(addOns, stops, { withPlan: true })
    : null;
  const resumed = seat ? await resumeSeats(db, owner, seat) : false;
  return {
    ok: true,
    seatsUnknown: false,
    seatsFailed: seat && !resumed ? sumQuantity([seat]) : 0,
    seatsGone: sumQuantity(seatsLeftOut(addOns, seat, canceledAt)),
  };
}

export type KeepSeatsResult = "resumed" | "failed" | "not_allowed";

/**
 * "Behold pladserne": genoptag pladser, kunden selv stoppede, bag en plan, der
 * løber. Planen røres aldrig. Kaster, hvis opslaget fejler.
 */
export async function keepSeats(
  db: WriteDb,
  owner: SeatAddOnOwner,
): Promise<KeepSeatsResult> {
  const { addOns, stops } = await loadWithStops(db, owner);
  if (!isLiveAluntaStatus(addOns.plan?.status)) return "not_allowed";
  // Et dobbeltklik: pladserne løber allerede igen.
  if (addOns.renewing.length > 0 && endingSeats(addOns).length === 0) {
    return "resumed";
  }
  const seat = resumableSeats(addOns, stops, { withPlan: false });
  if (!seat) return "not_allowed";
  return (await resumeSeats(db, owner, seat)) ? "resumed" : "failed";
}

/** Pladser, der ikke følger med, når planen genoptages. */
function seatsLeftOut(
  addOns: SeatAddOns,
  resumed: AluntaSubscription | null,
  canceledAt: Date | null,
): AluntaSubscription[] {
  // Et nyt forsøg, efter at kun planen blev genoptaget: opsigelsens dato er
  // ryddet, så se en måned tilbage.
  const since = canceledAt ?? new Date(Date.now() - 31 * 24 * 60 * 60 * 1000);
  const replaced = replacedUuids(addOns.all.filter((s) => !isPending(s)));
  return [
    ...addOns.ending.filter((s) => s.uuid !== resumed?.uuid),
    // Sluttet efter opsigelsen: pladser, kunden havde, da planen blev opsagt.
    ...(addOns.renewing.length > 0 ? [] : addOns.ended).filter(
      (s) => s.end_date && new Date(s.end_date) >= since,
    ),
  ].filter((s) => !replaced.has(s.uuid));
}

export interface SeatEnd {
  quantity: number;
  endsAt: Date | null;
}

function toDate(raw: string | null | undefined): Date | null {
  return raw ? new Date(raw) : null;
}

function toSeatEnd(sub: AluntaSubscription): SeatEnd {
  return { quantity: sub.quantity ?? 0, endsAt: toDate(sub.end_date) };
}

/** Opsagte pladser med slutdato, uden dem noget andet har erstattet. */
function endingSeats(addOns: SeatAddOns): SeatEnd[] {
  const replaced = replacedUuids(addOns.all.filter((s) => !isPending(s)));
  return addOns.ending.filter((s) => !replaced.has(s.uuid)).map(toSeatEnd);
}

/** Slutdatoerne, som en opsigelse nu ville give hos Alunta. Skriver intet. */
export async function previewCancellation(
  db: Db,
  owner: SeatAddOnOwner,
  planUuid: string,
): Promise<{ planEndsAt: Date | null; seats: SeatEnd[] }> {
  const addOns = await loadSeatAddOns(db, owner);
  const plan = await alunta.subscriptions.cancelPreview(planUuid);
  const seats = endingSeats(addOns);
  for (const sub of addOns.renewing) {
    const { data } = await alunta.subscriptions.cancelPreview(sub.uuid);
    seats.push({ quantity: sub.quantity ?? 0, endsAt: toDate(data.end_date) });
  }
  return { planEndsAt: toDate(plan.data.end_date), seats };
}

export interface SeatAddOnStatus {
  renewing: number;
  ending: SeatEnd[];
  /** Pladser, "Behold pladserne" kan genoptage, mens planen løber. */
  resumable: number;
  /** Hvad der sker med pladserne, hvis planen genaktiveres nu. */
  onReactivate: { continuing: SeatEnd | null; leftOut: SeatEnd[] };
}

/** Pladsernes tilstand til abonnementssiden. */
export async function seatAddOnStatus(
  db: Db,
  owner: SeatAddOnOwner,
  canceledAt: Date | null,
): Promise<SeatAddOnStatus> {
  const { addOns, stops } = await loadWithStops(db, owner);
  const keep = isLiveAluntaStatus(addOns.plan?.status)
    ? resumableSeats(addOns, stops, { withPlan: false })
    : null;
  const withPlan = resumableSeats(addOns, stops, { withPlan: true });
  return {
    renewing: sumQuantity(addOns.renewing),
    ending: endingSeats(addOns),
    resumable: keep ? sumQuantity([keep]) : 0,
    onReactivate: {
      continuing: withPlan ? toSeatEnd(withPlan) : null,
      leftOut: seatsLeftOut(addOns, withPlan, canceledAt).map(toSeatEnd),
    },
  };
}
