import { and, eq, isNotNull, ne, or } from "drizzle-orm";
import {
  AluntaApiError,
  type AluntaInvoice,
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
import { loadPaidSeats } from "@/lib/billing/paid-seats-on-free";
import {
  loadSeatInvoices,
  type SeatPayment,
  seatPayment,
} from "@/lib/billing/seat-payments";
import {
  clearSeatStop,
  loadSeatStops,
  recordSeatStop,
  type SeatStopDb,
  type SeatStops,
} from "@/lib/billing/seat-stops";
import { isLiveAluntaStatus, parseReplacesUuids } from "@/lib/billing/seats";
import { aluntaPlanIdGroups, isAluntaSeatsPlan } from "@/lib/config";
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
  /** Opsagte, betalte pladser, der ikke med sikkerhed er denne plans. */
  unclearEnding: AluntaSubscription[];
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
    unclearEnding: [],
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
    } else if (isSeats(sub) && isPaidEnding(sub, now)) {
      result.unclearEnding.push(sub);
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
      /** Pladserne kunne ikke kontrolleres efter opsigelsen af planen. */
      seatsUnconfirmed: boolean;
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
 * Stop pladser, en samtidig genoptagelse har sat i gang, mens planen blev
 * opsagt. Begge sider skriver først og læser bagefter:
 * - genoptagelsen genoptager pladserne og læser så planen (resumeSeats)
 * - opsigelsen opsiger planen og læser så pladserne (her)
 * Ser genoptagelsen planen løbe, er planens opsigelse endnu ikke skrevet, og så
 * ser læsningen her de løbende pladser. Mindst én af dem opdager det altså, når
 * Alunta svarer med det, der senest er skrevet. Uden lås, fordi der ikke må
 * holdes en databaseforbindelse under kald til Alunta.
 *
 * Løber planen selv igen, er den genoptaget efter opsigelsen. Så røres
 * pladserne ikke, og opsigelsen må ikke bekræftes. Det må den heller ikke, når
 * planen ikke kan læses.
 */
async function stopSeatsAfterPlan(
  db: WriteDb,
  owner: SeatAddOnOwner,
  planUuid: string,
  before: SeatAddOns,
  withPlan: boolean,
): Promise<{
  plan: "ended" | "runs" | "unknown";
  seatsConfirmed: boolean;
  /** Pladser, der løber med planen. Null, når listen ikke kunne læses. */
  renewing: string[] | null;
}> {
  // Kan listen ikke læses, opsiges de pladser, der var kendt før.
  let seats = [...before.renewing, ...before.ending];
  let renewing: string[] | null = null;
  let plan: "ended" | "runs" | "unknown" = "unknown";
  const failures: unknown[] = [];
  try {
    const after = await loadSeatAddOns(db, owner);
    seats = after.renewing;
    renewing = seats.map((s) => s.uuid);
    if (after.plan && !isLiveAluntaStatus(after.plan.status)) plan = "ended";
  } catch (err) {
    failures.push(err);
  }
  if (plan === "unknown") {
    try {
      const { data } = await alunta.subscriptions.get(planUuid);
      plan = isLiveAluntaStatus(data.status) ? "runs" : "ended";
    } catch (err) {
      failures.push(err);
    }
  }
  if (plan === "runs") return { plan, seatsConfirmed: true, renewing };

  // Solo og Privat kan ikke have pladser, så der er intet at advare om.
  const { soloBase, privatBase } = aluntaPlanIdGroups();
  if (
    seats.length === 0 &&
    [...soloBase, ...privatBase].includes(before.plan?.plan?.uuid ?? "")
  ) {
    return { plan, seatsConfirmed: true, renewing };
  }
  for (const seat of seats) {
    try {
      await cancelUnlessEnding(seat.uuid, (stopped) =>
        rememberStop(db, owner, stopped, withPlan),
      );
    } catch (err) {
      failures.push(err);
    }
  }
  if (failures.length > 0) {
    await alarmSeatAddOns(
      owner,
      "Det er ikke bekræftet, at alle ekstra pladser er stoppet, efter at planen blev opsagt. Tjek dem manuelt.",
      seats.map((s) => s.uuid),
      failures[0],
    );
  }
  return { plan, seatsConfirmed: failures.length === 0, renewing };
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
  let seatsUnconfirmed = false;
  if (planUuid) {
    let planError: unknown;
    try {
      plan = await cancelUnlessEnding(planUuid);
    } catch (err) {
      planError = err;
    }
    // Også efter en fejl: Alunta kan have opsagt planen, uden at svaret kom.
    const after = await stopSeatsAfterPlan(
      db,
      owner,
      planUuid,
      addOns,
      withPlan,
    );
    seatsUnconfirmed = !after.seatsConfirmed;
    if (!plan || after.plan !== "ended") {
      // Er planen genaktiveret imens, kan pladserne være på vej til at løbe. Sig
      // kun, at de er stoppet, når planens opsigelse ellers blot fejlede.
      const seatsStayStopped =
        after.plan === "ended"
          ? after.seatsConfirmed
          : !plan && withPlan && after.renewing?.length === 0;
      const stopped = seatsStayStopped ? seatsStopped : 0;
      await alarmSeatAddOns(
        owner,
        stopped > 0
          ? "Planen kunne ikke opsiges, men dens ekstra pladser er opsagt."
          : "Det er ikke bekræftet, at planen er opsagt. Den kan være genaktiveret imens. Tjek den og eventuelle ekstra pladser.",
        [planUuid, ...(after.renewing ?? [])],
        planError,
      );
      const failed = seatsUnconfirmed ? "seats" : "plan";
      return { ok: false, failed, seatsStopped: stopped };
    }
  }

  if (addOns.unclear.length > 0) {
    await alarmSeatAddOns(
      owner,
      "Kunden har opsagt, men et løbende abonnement hos Alunta kan ikke knyttes sikkert til planen. Det er ikke opsagt. Tjek det manuelt.",
      addOns.unclear.map((s) => s.uuid),
    );
  }
  return {
    ok: true,
    needsReview: addOns.unclear.length > 0,
    seatsUnconfirmed,
    plan,
  };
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

type ResumeSeatsResult =
  | "resumed"
  /** Planen løber, men pladserne er ikke bekræftet genoptaget. */
  | "failed"
  /** Planen er opsagt imens. Pladserne er stoppet igen. */
  | "plan_ended"
  /** Planen kunne ikke læses. Pladserne er stoppet igen. */
  | "plan_unknown"
  /** Pladserne kunne ikke stoppes igen. */
  | "may_renew";

/**
 * Genoptag ét tilkøb, og ryd sporet, når det løber igen. Planen læses altid
 * bagefter, også når genoptagelsen fejler: er den opsagt imens, stoppes
 * pladserne igen (se stopSeatsAfterPlan).
 */
async function resumeSeats(
  db: WriteDb,
  owner: SeatAddOnOwner,
  seat: AluntaSubscription,
  planUuid: string,
  withPlan: boolean,
): Promise<ResumeSeatsResult> {
  let resumeError: unknown;
  try {
    await resumeUnlessLive(seat.uuid);
  } catch (err) {
    resumeError = err ?? new Error("Genoptagelsen fejlede");
  }
  let planRuns = false;
  let readError: unknown;
  try {
    const { data } = await alunta.subscriptions.get(planUuid);
    planRuns = isLiveAluntaStatus(data.status);
  } catch (err) {
    readError = err ?? new Error("Planen kunne ikke læses");
  }
  if (!planRuns) {
    try {
      await cancelUnlessEnding(seat.uuid, (stopped) =>
        rememberStop(db, owner, stopped, withPlan),
      );
    } catch (err) {
      await alarmSeatAddOns(
        owner,
        "Ekstra pladser kan være genoptaget, uden at planen løber, og de kunne ikke stoppes igen. Tjek dem manuelt.",
        [seat.uuid],
        err,
      );
      return "may_renew";
    }
    if (!readError) return "plan_ended";
    await alarmSeatAddOns(
      owner,
      "Planen kunne ikke læses, efter at dens ekstra pladser blev genoptaget. Pladserne er stoppet igen.",
      [seat.uuid],
      readError,
    );
    return "plan_unknown";
  }
  if (resumeError) {
    await alarmSeatAddOns(
      owner,
      "Planen løber, men det er ikke bekræftet, at dens ekstra pladser er genoptaget.",
      [seat.uuid],
      resumeError,
    );
    return "failed";
  }
  try {
    await clearSeatStop(db, seat.uuid);
  } catch (err) {
    captureRouteError(err, {
      route: "billing/seat-addons",
      extra: { subscriptionRowId: owner.id, seatUuid: seat.uuid },
    });
  }
  return "resumed";
}

export type ReactivatePlanResult =
  | {
      ok: false;
      /** Pladserne kan blive fornyet, selv om planen ikke løber. */
      seatsMayRenew: boolean;
    }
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
    return { ok: false, seatsMayRenew: false };
  }
  if (!loaded) {
    return { ok: true, seatsUnknown: true, seatsFailed: 0, seatsGone: 0 };
  }

  const { addOns, stops } = loaded;
  const seat = includeSeats
    ? resumableSeats(addOns, stops, { withPlan: true })
    : null;
  const resumed = seat
    ? await resumeSeats(db, owner, seat, planUuid, true)
    : null;
  if (resumed && resumed !== "resumed" && resumed !== "failed") {
    return { ok: false, seatsMayRenew: resumed === "may_renew" };
  }
  return {
    ok: true,
    seatsUnknown: false,
    seatsFailed: seat && resumed === "failed" ? sumQuantity([seat]) : 0,
    seatsGone: sumQuantity(seatsLeftOut(addOns, seat, canceledAt)),
  };
}

export type KeepSeatsResult = ResumeSeatsResult | "not_allowed";

/**
 * "Behold pladserne": genoptag pladser, kunden selv stoppede, bag en plan, der
 * løber. Planen røres aldrig. Kaster, hvis opslaget fejler.
 */
export async function keepSeats(
  db: WriteDb,
  owner: SeatAddOnOwner,
): Promise<KeepSeatsResult> {
  const { addOns, stops } = await loadWithStops(db, owner);
  const { plan } = addOns;
  if (!plan || !isLiveAluntaStatus(plan.status)) return "not_allowed";
  // Et dobbeltklik: pladserne løber allerede igen.
  if (addOns.renewing.length > 0 && endingSeats(addOns).length === 0) {
    return "resumed";
  }
  const seat = resumableSeats(addOns, stops, { withPlan: false });
  if (!seat) return "not_allowed";
  const withPlan = stops.get(seat.uuid)?.withPlan ?? false;
  return resumeSeats(db, owner, seat, plan.uuid, withPlan);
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

/** Opsagte pladser, uden dem noget andet har erstattet. */
function endingSeats(addOns: SeatAddOns): AluntaSubscription[] {
  const replaced = replacedUuids(addOns.all.filter((s) => !isPending(s)));
  return addOns.ending.filter((s) => !replaced.has(s.uuid));
}

export interface UsableSeats {
  uuid: string;
  quantity: number;
  endsAt: Date;
}

/**
 * Antallet, der gælder, når der allerede er givet en ret til samme periode. Det
 * er regnet ud af Aluntas nuværende pris og rabat, som kan være ændret siden
 * fakturaen. En given ret falder derfor kun, når betaling er givet tilbage,
 * eller abonnementet selv har færre pladser.
 */
function withGivenRight(
  payment: { quantity: number; reduced: boolean },
  seat: { quantity: number; endsAt: Date },
  given: UsableSeats | undefined,
): number {
  const samePeriod = given && seat.endsAt <= given.endsAt;
  const paid =
    samePeriod && !payment.reduced
      ? Math.max(payment.quantity, given.quantity)
      : payment.quantity;
  return Math.min(seat.quantity, paid);
}

/**
 * Pladserne, der er betalt og ikke fornyes, og som derfor kan bruges til deres
 * egen slutdato, også når planen er slut. Null, når det ikke er entydigt: noget
 * fornyes stadig, pladserne kan høre til en anden plan eller være erstattet,
 * eller betalingen kan ikke ses. Reglen bruges både til det, dialogen lover, og
 * til det, der gemmes. `given` er den ret, der allerede er gemt. Kaster, hvis
 * fakturaerne ikke kan læses.
 */
export async function usableAfterPlan(
  owner: SeatAddOnOwner,
  addOns: SeatAddOns,
  given: readonly UsableSeats[],
  now: Date = new Date(),
): Promise<UsableSeats[] | null> {
  if (
    // Et tomt svar, eller et uden planen, er ikke bevis for, at intet er betalt.
    (owner.aluntaSubscriptionId && !addOns.plan) ||
    addOns.renewing.length > 0 ||
    addOns.unclearEnding.length > 0 ||
    addOns.unclear.some(isSeats)
  ) {
    return null;
  }
  const replaced = replacedUuids(addOns.all.filter((s) => !isPending(s)));
  const left = addOns.ending.filter((s) => !replaced.has(s.uuid));
  if (left.length === 0) return [];
  // Retten gemmes pr. organisation, og uden planen kan plantypen ikke ses.
  if (!owner.organizationId || !addOns.plan) return null;
  // Kan et andet tilkøb, også et sluttet, have erstattet et af dem? Et, der selv
  // er erstattet, er ældre end sin afløser og kan ikke.
  const mayBeReplaced = left.some((seat) =>
    [...addOns.ending, ...addOns.ended].some(
      (other) =>
        other.uuid !== seat.uuid &&
        !replaced.has(other.uuid) &&
        replaces(other) === null,
    ),
  );
  // Pladser fra en anden plantype kan være erstattet af en opgradering.
  const tier = resolveAluntaPlanTier(addOns.plan.plan?.uuid);
  const otherTier = left.some(
    (seat) => resolveAluntaPlanTier(seat.plan?.uuid) !== tier,
  );
  if (mayBeReplaced || otherTier) return null;

  const seats = left.flatMap((seat) => {
    const { quantity, endsAt } = toSeatEnd(seat);
    return quantity > 0 && endsAt ? [{ seat, quantity, endsAt }] : [];
  });
  const paymentOf = await seatPaymentCheck(
    owner,
    seats.map((s) => s.seat),
    now,
  );
  const usable: UsableSeats[] = [];
  for (const { seat, quantity, endsAt } of seats) {
    const payment = paymentOf(seat, endsAt);
    if (payment.state !== "paid") return null;
    usable.push({
      uuid: seat.uuid,
      quantity: withGivenRight(
        payment,
        { quantity, endsAt },
        given.find((g) => g.uuid === seat.uuid),
      ),
      endsAt,
    });
  }
  return usable;
}

/** Læs fakturaerne for pladserne én gang pr. Alunta-kunde. */
async function seatPaymentCheck(
  owner: SeatAddOnOwner,
  seats: AluntaSubscription[],
  now: Date,
): Promise<(seat: AluntaSubscription, endsAt: Date) => SeatPayment> {
  const customerOf = (seat: AluntaSubscription) =>
    seat.customer?.uuid ?? owner.aluntaCustomerId;
  const invoices = new Map<string | null, AluntaInvoice[] | null>();
  for (const customer of new Set(seats.map(customerOf))) {
    invoices.set(customer, await loadSeatInvoices(customer));
  }
  return (seat, endsAt) => {
    const found = invoices.get(customerOf(seat));
    return found ? seatPayment(seat, endsAt, found, now) : { state: "unclear" };
  };
}

/**
 * Det, der er tilbage af en ret, som tidligere er givet entydigt, når
 * tilstanden siden er blevet uklar. Pladserne er betalt, så retten falder kun
 * bort på et entydigt svar: sluttet, krediteret, refunderet eller færre pladser
 * på abonnementet. Datoen rykkes aldrig frem.
 */
export async function stillPaidFor(
  owner: SeatAddOnOwner,
  addOns: SeatAddOns,
  given: readonly UsableSeats[],
  now: Date = new Date(),
): Promise<UsableSeats[]> {
  type Left = { seat: AluntaSubscription | null; kept: UsableSeats };
  const left = given.flatMap((g): Left[] => {
    const seat = addOns.all.find((s) => s.uuid === g.uuid);
    if (g.endsAt <= now) return [];
    // Mangler de i svaret, siger det intet om betalingen.
    if (!seat) return [{ seat: null, kept: g }];
    if (hasEnded(seat, now) || seat.end_reason === "payment_failure") return [];
    const end = toDate(seat.end_date);
    const endsAt = end && end < g.endsAt ? end : g.endsAt;
    return [{ seat, kept: { ...g, endsAt } }];
  });
  const paymentOf = await seatPaymentCheck(
    owner,
    left.flatMap((l) => l.seat ?? []),
    now,
  );
  return left.flatMap(({ seat, kept }) => {
    const payment = seat ? paymentOf(seat, kept.endsAt) : null;
    if (payment?.state === "refunded") return [];
    if (!seat || payment?.state !== "paid") return [kept];
    const held = {
      quantity: Math.min(kept.quantity, seat.quantity ?? kept.quantity),
      endsAt: kept.endsAt,
    };
    return [{ ...kept, quantity: withGivenRight(payment, held, kept) }];
  });
}

/** Givne pladser, som svaret fra Alunta slet ikke nævner. */
export function missingFrom(
  addOns: SeatAddOns,
  given: readonly UsableSeats[],
  now: Date = new Date(),
): UsableSeats[] {
  const replaced = replacedUuids(addOns.all.filter((s) => !isPending(s)));
  return given.filter(
    (g) =>
      g.endsAt > now &&
      !replaced.has(g.uuid) &&
      !addOns.all.some((s) => s.uuid === g.uuid),
  );
}

export interface PreviewSeats extends SeatEnd {
  /** Kan med sikkerhed bruges til `endsAt`, også når planen er slut. */
  usableAfterPlan: boolean;
}

/** Den gemte ret, og hvad der gælder nu. Null, når det ikke er entydigt. */
async function paidSeatsNow(
  db: Db,
  owner: SeatAddOnOwner,
  addOns: SeatAddOns,
): Promise<{ given: UsableSeats[]; usable: UsableSeats[] | null }> {
  let given: UsableSeats[] = [];
  try {
    if (owner.organizationId) {
      given = await loadPaidSeats(db, owner.organizationId);
    }
    return { given, usable: await usableAfterPlan(owner, addOns, given) };
  } catch {
    return { given, usable: null };
  }
}

/** Hvad en opsigelse nu ville give hos Alunta. Skriver intet. */
export async function previewCancellation(
  db: Db,
  owner: SeatAddOnOwner,
  planUuid: string,
): Promise<{ planEndsAt: Date | null; seats: PreviewSeats[] }> {
  const addOns = await loadSeatAddOns(db, owner);
  const plan = await alunta.subscriptions.cancelPreview(planUuid);
  const stopped = new Map<string, AluntaSubscription>();
  for (const sub of addOns.renewing) {
    const { data } = await alunta.subscriptions.cancelPreview(sub.uuid);
    stopped.set(sub.uuid, {
      ...sub,
      status: "under_cancellation",
      end_date: data.end_date ?? null,
      end_reason: "cancellation",
    });
  }
  // Som kundens abonnementer ser ud, når alt er opsagt.
  const after: SeatAddOns = {
    ...addOns,
    renewing: [],
    ending: [...addOns.ending, ...stopped.values()],
    all: addOns.all.map((s) => stopped.get(s.uuid) ?? s),
  };
  // Kan betalingen ikke læses, loves der kun brug til planens slutdato.
  const { usable } = await paidSeatsNow(db, owner, after);
  const replaced = replacedUuids(addOns.all.filter((s) => !isPending(s)));
  return {
    planEndsAt: toDate(plan.data.end_date),
    seats: [
      ...addOns.ending.filter((s) => !replaced.has(s.uuid)),
      ...stopped.values(),
    ].map((sub) => {
      const paid = usable?.find((u) => u.uuid === sub.uuid);
      return {
        ...toSeatEnd(sub),
        // Kun de betalte: en ubetalt regulering tæller ikke med.
        ...(paid && { quantity: paid.quantity }),
        usableAfterPlan: !!paid,
      };
    }),
  };
}

export interface EndingSeats extends SeatEnd {
  /** Antal, der er betalt for hele perioden, eller null, når det er uklart. */
  paid: number | null;
}

export interface SeatAddOnStatus {
  renewing: number;
  ending: EndingSeats[];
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
  const ending = endingSeats(addOns);
  const { given, usable } =
    ending.length > 0
      ? await paidSeatsNow(db, owner, addOns)
      : { given: [], usable: null };
  return {
    renewing: sumQuantity(addOns.renewing),
    ending: ending.map((sub) => ({
      ...toSeatEnd(sub),
      paid:
        (usable ?? given).find((u) => u.uuid === sub.uuid)?.quantity ?? null,
    })),
    resumable: keep ? sumQuantity([keep]) : 0,
    onReactivate: {
      continuing: withPlan ? toSeatEnd(withPlan) : null,
      leftOut: seatsLeftOut(addOns, withPlan, canceledAt).map(toSeatEnd),
    },
  };
}
