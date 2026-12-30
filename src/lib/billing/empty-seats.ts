import { type AluntaSubscription, alunta } from "@/lib/alunta";
import {
  cancelUnlessEnding,
  isUnderCancellation,
} from "@/lib/billing/alunta-ending";
import { automaticSeatStopsEnabled } from "@/lib/billing/automatic-seat-stops";
import {
  alarmSeatAddOns,
  boughtSeats,
  loadSeatAddOns,
  loadWithStops,
  resumableSeats,
  resumeKeptSeats,
  resumeSeats,
  type SeatAddOnOwner,
  type SeatAddOns,
  seatsToAdjust,
} from "@/lib/billing/seat-addons";
import {
  claimAutoResume,
  clearAutoStop,
  clearSeatStop,
  confirmEmptySeatStop,
  isStillOurStop,
  loadPendingStops,
  loadSeatStops,
  recordEmptySeatStop,
  type SeatStopDb,
  type SeatStops,
  UNSETTLED_MS,
} from "@/lib/billing/seat-stops";
import { isLiveAluntaStatus } from "@/lib/billing/seats";
import type { db as DbHandle } from "@/lib/db";
import { captureRouteError } from "@/lib/utils/sentry";

/**
 * Alunta kræver mindst 1 på et pladsabonnement. Bruger kunden ingen ekstra
 * pladser, stoppes fornyelsen af den sidste derfor i stedet, så ingen betaler
 * videre for en tom plads. Den kan bruges til slutdatoen, og bruges den igen
 * inden da, fortsætter abonnementet uden et nyt køb.
 *
 * Fornyelsen stoppes kun, når det er entydigt, hvad der skal stoppes. Ellers
 * røres den ikke, og grunden meldes med id'er. Et uklart svar fra Alunta er "ved
 * ikke". Er pladsen så opsagt, kan det være en anden, der gjorde det, og den
 * fortsætter ikke af sig selv.
 */

type Db = Pick<typeof DbHandle, "query"> & SeatStopDb;

/** Så længe får et samtidigt kald til at gemme, at Alunta bekræftede stoppet. */
const OTHER_CALL_MS = 1_000;

export type StopEmptyResult =
  | { state: "stopped"; uuid: string }
  /** Pladsen ville være stoppet, men AUTOMATIC_SEAT_STOPS er slukket. */
  | { state: "held" }
  /** Der var intet at gøre, eller det er ikke entydigt og er meldt. */
  | { state: "left" }
  | { state: "unknown"; reason: string };

/** Den ene plads, der må stoppes, eller grunden til at lade være. */
function seatToStop(
  addOns: SeatAddOns,
): { seat: AluntaSubscription } | { unclear: string } {
  const [seat, ...rest] = addOns.renewing;
  if (addOns.shared) return { unclear: "flere rækker deler ejer eller kunde" };
  if (!isLiveAluntaStatus(addOns.plan?.status))
    return { unclear: "planen løber ikke" };
  if (addOns.unclear.length > 0 || addOns.unclearEnding.length > 0)
    return { unclear: "et andet abonnement eller et ubetalt køb er uafklaret" };
  if (!seat || rest.length > 0 || addOns.ending.length > 0)
    return { unclear: "der er ikke præcis ét pladsabonnement" };
  if (seat.quantity !== 1) return { unclear: "antallet er ikke 1" };
  return { seat };
}

/** Stop fornyelsen af den sidste ekstra plads. Planen røres aldrig. */
export async function stopLastSeat(
  db: Db,
  owner: SeatAddOnOwner,
): Promise<StopEmptyResult> {
  const planUuid = owner.aluntaSubscriptionId;
  let seatUuid: string | null = null;
  try {
    const { addOns, stops } = await loadWithStops(db, owner);
    // Et andet kald har stoppet den imens.
    if (addOns.renewing.length === 0 && addOns.ending.length > 0)
      return { state: "left" };
    const found = seatToStop(addOns);
    if (!planUuid || "unclear" in found) {
      const why = "unclear" in found ? found.unclear : "ingen plan";
      // Hver dag, til det er afklaret. Fejlloggen samler gentagelser.
      captureRouteError(new Error("Tom ekstra plads fornyes stadig"), {
        route: "billing/empty-seats",
        extra: {
          subscriptionRowId: owner.id,
          seatUuids: addOns.renewing.map((s) => s.uuid),
          why,
        },
      });
      return { state: "left" };
    }
    seatUuid = found.seat.uuid;
    const last = stops.get(seatUuid);
    // Kunden vil beholde pladsen, også når den er tom. Det er denne regel, der
    // gælder; at clearSeatStop og recordEmptySeatStop lader valget stå, er kun
    // værn mod kald på samme tid.
    if (last?.keep) return { state: "left" };
    // Kunden har selv stoppet den, og det gøres færdigt for sig.
    if (last?.resuming && !last.auto) return { state: "left" };
    // Løber pladsen en time efter et stop, gælder sporet af det ikke længere.
    const settled = new Date(Date.now() - UNSETTLED_MS);
    if (last && last.savedAt >= settled) return { state: "left" };
    if (!automaticSeatStopsEnabled()) return { state: "held" };
    if (last) await clearSeatStop(db, seatUuid, settled);
    return (await stopSeat(db, owner, planUuid, seatUuid))
      ? { state: "stopped", uuid: seatUuid }
      : { state: "left" };
  } catch (err) {
    const reason =
      "Det vides ikke, om fornyelsen af en tom ekstra plads er stoppet. Den daglige afstemning prøver igen.";
    await alarmSeatAddOns(owner, reason, seatUuid ? [seatUuid] : [], err);
    return { state: "unknown", reason };
  }
}

/**
 * Sporet skrives før opsigelsen, så kundens eget valg imens kan ses. Det gælder
 * først som vores, når Alunta har bekræftet, at det var os, der opsagde pladsen.
 * Falsk, når det ikke er bekræftet, eller når kunden selv har valgt imens.
 */
async function stopSeat(
  db: Db,
  owner: SeatAddOnOwner,
  planUuid: string,
  uuid: string,
): Promise<boolean> {
  // Sat, når Alunta bekræfter vores opsigelse: er sporet så stadig vores?
  const answer: { ours?: boolean } = {};
  let failure: unknown;
  try {
    const { data } = await alunta.subscriptions.cancelPreview(uuid);
    if (!data.end_date) throw new Error("Alunta gav ingen slutdato");
    const endsAt = new Date(data.end_date);
    if (!(await recordEmptySeatStop(db, owner, planUuid, uuid, endsAt, false)))
      return false;
    await cancelUnlessEnding(uuid, async (stopped) => {
      answer.ours = await confirmEmptySeatStop(db, uuid, stopped.end_date);
    });
  } catch (err) {
    // En anden kan have stoppet den, eller svaret kan være gået tabt.
    const { data } = await alunta.subscriptions.get(uuid);
    if (!isUnderCancellation(data)) throw err;
    failure = err;
  }
  if (answer.ours) return true;
  // Var det et samtidigt kald fra os selv, gemmer det sit svar lige om lidt.
  if (answer.ours === undefined)
    await new Promise((done) => setTimeout(done, OTHER_CALL_MS));
  const stop = (await loadSeatStops(db, planUuid)).get(uuid);
  // Trykkede kunden "Behold pladserne", mens vi stoppede den, løber den videre.
  if (answer.ours === false && stop?.keep)
    await resumeKeptSeats(db, owner, uuid);
  if (answer.ours === undefined && stop && !stop.confirmed) {
    await alarmSeatAddOns(
      owner,
      "En tom ekstra plads er opsagt hos Alunta, men Alunta har ikke bekræftet endnu, at det var os. Kommer bekræftelsen ikke, fortsætter pladsen ikke af sig selv, når den bruges igen, og en ny plads skal købes.",
      [uuid],
      failure,
    );
  }
  return false;
}

/**
 * Kan en ny bruger få en plads uden et køb: hævet antal eller genoptaget.
 * `extraInUse` er de ekstra pladser, der allerede er i brug. Er der flere, end
 * kunden har købt, skal de købes først.
 */
export async function hasAutomaticSeats(
  db: Db,
  owner: SeatAddOnOwner,
  extraInUse: number,
): Promise<boolean> {
  const { addOns, stops } = await loadWithStops(db, owner);
  const seats = seatsToAdjust(addOns);
  // Pladser, kunden har stoppet, hæves ikke, heller ikke mens stoppet venter.
  const pending =
    seats && (await loadPendingStops(db, [seats.uuid])).length > 0;
  const covers = (s: AluntaSubscription) => {
    const bought = boughtSeats(addOns, s);
    return !bought || (!bought.replaced && extraInUse <= bought.paid);
  };
  if (seats && !pending) return covers(seats);
  const stopped = await stoppedByUs(db, addOns, stops);
  return stopped !== null && covers(stopped);
}

/**
 * Pladserne, der må fortsætte af sig selv. Sporet gælder kun den opsigelse,
 * Alunta har bekræftet over for os. Er de opsagt igen siden, fx af support,
 * gælder den opsigelse, og sporet slettes. Kaster, når Alunta ikke kan sige det:
 * så ved vi det ikke, og pladserne røres ikke.
 */
async function stoppedByUs(
  db: Db,
  addOns: SeatAddOns,
  stops: SeatStops,
): Promise<AluntaSubscription | null> {
  const seat = resumableSeats(addOns, stops, { withPlan: false, auto: true });
  const stop = seat && stops.get(seat.uuid);
  if (!stop) return null;
  const before = new Date();
  if (await isStillOurStop(seat.uuid, stop)) return seat;
  await clearAutoStop(db, seat.uuid, before);
  return null;
}

/**
 * Lad en plads, vi selv stoppede, løbe videre. Null, når der ingen er, når det
 * ikke er entydigt, eller når kunden selv har stoppet den imens. Kaster, hvis
 * opslaget fejler.
 */
export async function resumeStoppedSeats(
  db: Db,
  owner: SeatAddOnOwner,
): Promise<AluntaSubscription | null> {
  const before = new Date();
  const { addOns, stops } = await loadWithStops(db, owner);
  const seat = await stoppedByUs(db, addOns, stops);
  if (!seat || !addOns.plan) {
    const ours = addOns.ending.filter((s) => stops.get(s.uuid)?.auto);
    if (ours.length > 0) {
      captureRouteError(new Error("Stoppet plads i brug fortsætter ikke"), {
        route: "billing/empty-seats",
        extra: {
          subscriptionRowId: owner.id,
          seatUuids: ours.map((s) => s.uuid),
        },
      });
    }
    return null;
  }
  if (!(await claimAutoResume(db, seat.uuid))) {
    // Kunden har stoppet den, eller et andet kald har genoptaget den.
    return seatsToAdjust(await loadSeatAddOns(db, owner));
  }
  const result = await resumeSeats(
    db,
    owner,
    seat,
    addOns.plan.uuid,
    { withPlan: false, auto: true },
    before,
  );
  return result === "resumed"
    ? { ...seat, status: "active", end_date: null, end_reason: null }
    : null;
}
