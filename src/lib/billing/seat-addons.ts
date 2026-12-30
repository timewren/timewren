import { and, eq, inArray, isNotNull, ne, or } from "drizzle-orm";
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
  runsWithoutEnd,
} from "@/lib/billing/alunta-ending";
import { pickSeatsSubToExpand } from "@/lib/billing/auto-seats-rules";
import { automaticSeatStopsEnabled } from "@/lib/billing/automatic-seat-stops";
import { loadPaidSeats } from "@/lib/billing/paid-seats-on-free";
import {
  loadSeatInvoices,
  type SeatPayment,
  seatPayment,
} from "@/lib/billing/seat-payments";
import {
  confirmEmptySeatStop,
  finishAutoResume,
  isStillOurStop,
  leaveEmptySeatsStopped,
  loadPendingStops,
  loadSeatStops,
  type PendingStop,
  recordEmptySeatStop,
  recordKeepSeats,
  recordSeatStop,
  renewedSince,
  type SeatStop,
  type SeatStopDb,
  type SeatStops,
  settleAutoResume,
  stoppedByCustomer,
  UNSETTLED_MS,
  wantsToKeep,
} from "@/lib/billing/seat-stops";
import {
  ENDING_SEATS_KEY,
  isLiveAluntaStatus,
  parseReplacesUuids,
} from "@/lib/billing/seats";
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
  /** Kundens egne pladsabonnementer, uanset status. */
  own: AluntaSubscription[];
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
  /** Andre rækker har samme ejer eller samme kunde hos Alunta. */
  shared: boolean;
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

/**
 * Opsagte pladser, en opgradering har afløst (se createCheckoutSession). De kan
 * bruges til deres slutdato, så de tæller stadig med, men de må ikke løbe igen.
 */
function mustStayStopped(subs: AluntaSubscription[]): Set<string> {
  return new Set(
    subs.flatMap(
      (s) => parseReplacesUuids(s.metadata?.[ENDING_SEATS_KEY]) ?? [],
    ),
  );
}

/** Nævner `sub` udtrykkeligt pladserne som afløst? */
function names(sub: AluntaSubscription, seatUuid: string): boolean {
  return (
    sub.uuid !== seatUuid &&
    (!!replaces(sub)?.includes(seatUuid) ||
      mustStayStopped([sub]).has(seatUuid))
  );
}

/** Et betalt og løbende køb hos kunden, der har afløst pladserne. */
function purchaseReplacing(
  addOns: SeatAddOns,
  seatUuid: string,
): AluntaSubscription | undefined {
  return addOns.all.find(
    (s) => isLiveAluntaStatus(s.status) && names(s, seatUuid),
  );
}

/** Et køb, der aldrig blev betalt, har ikke erstattet noget. */
function isPending(sub: AluntaSubscription): boolean {
  return sub.status?.toLowerCase() === "pending";
}

/**
 * Hvad har afløst pladserne? Et nyere pladskøb gælder i stedet for dem. En plan
 * har kun fået dem med, hvis de var talt, da den blev købt.
 */
export function replacedBy(
  subs: AluntaSubscription[],
  uuid: string,
): "seats" | "plan" | null {
  const paid = subs.filter((s) => !isPending(s));
  if (replacedUuids(paid.filter(isSeats)).has(uuid)) return "seats";
  return replacedUuids(paid).has(uuid) ? "plan" : null;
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
 * Betalte ekstra pladser, mens et køb gøres færdigt: pladser, et nyere pladskøb
 * har afløst, kan endnu løbe, fordi de først opsiges bagefter. De tælles ikke.
 * Med `beforePlan` tælles også dem, en ny plan har afløst.
 */
export function paidSeatTotal(
  subs: AluntaSubscription[],
  { beforePlan = false }: { beforePlan?: boolean } = {},
): number {
  const current = subs.filter((s) => replacedBy(subs, s.uuid) !== "seats");
  return paidExtraSeats(beforePlan ? current.filter(isSeats) : current);
}

/**
 * Andre konti med samme ejer eller samme Alunta-kunde: deres abonnementer må
 * ikke røres herfra. Med `found` også dem, der er koblet til et af de fundne
 * abonnementer, selv om kunden mangler på deres række.
 */
function loadOtherAccounts(
  db: Db,
  owner: SeatAddOnOwner,
  found: AluntaSubscription[] = [],
) {
  return db.query.subscriptions.findMany({
    where: and(
      ne(subscriptions.id, owner.id),
      isNotNull(subscriptions.aluntaSubscriptionId),
      or(
        eq(subscriptions.userId, owner.userId),
        owner.aluntaCustomerId
          ? eq(subscriptions.aluntaCustomerId, owner.aluntaCustomerId)
          : undefined,
        found.length > 0
          ? inArray(
              subscriptions.aluntaSubscriptionId,
              found.map((s) => s.uuid),
            )
          : undefined,
      ),
    ),
    columns: {
      aluntaSubscriptionId: true,
      aluntaCustomerId: true,
      organizationId: true,
    },
  });
}

type OtherAccounts = Awaited<ReturnType<typeof loadOtherAccounts>>;

/**
 * Hvem abonnementet er oprettet til. Kundens id hos Alunta peger på én
 * organisation, men kunden kan være delt. Så siger det intet om, hvis det er.
 */
function externalIdOf(
  sub: AluntaSubscription,
  others: OtherAccounts,
): string | null {
  const customerShared = others.some(
    (o) => !o.aluntaCustomerId || o.aluntaCustomerId === sub.customer?.uuid,
  );
  return (
    sub.external_customer_id ||
    (customerShared ? null : sub.customer?.external_customer_id) ||
    null
  );
}

/**
 * Kundens egne abonnementer, også planer, som et nyt køb må afløse. Samme
 * ejerregel som loadSeatAddOns: deles Alunta-kunden med en anden konto, er kun
 * organisationens eget id og vores egne koblinger bevis. Rækker i samme
 * organisation er samme konto. `unsure` er dem, vi ikke kan placere. De må
 * aldrig afløses, og kalderen afviser ikke købet for deres skyld.
 */
export async function loadOwnSubscriptions(
  db: Db,
  owner: SeatAddOnOwner,
): Promise<{ own: AluntaSubscription[]; unsure: AluntaSubscription[] }> {
  const all = await alunta.subscriptions.listAllForCustomer(
    [owner.organizationId, owner.userId],
    owner.aluntaCustomerId,
  );
  const accounts = await loadOtherAccounts(db, owner, all);
  const sameAccount = (o: OtherAccounts[number]) =>
    o.organizationId !== null && o.organizationId === owner.organizationId;
  const others = accounts.filter((o) => !sameAccount(o));
  const linked = (list: OtherAccounts, uuid: string) =>
    list.some((o) => o.aluntaSubscriptionId === uuid);
  const own: AluntaSubscription[] = [];
  const unsure: AluntaSubscription[] = [];
  for (const sub of all) {
    if (
      sub.uuid === owner.aluntaSubscriptionId ||
      linked(accounts.filter(sameAccount), sub.uuid)
    ) {
      own.push(sub);
      continue;
    }
    if (linked(others, sub.uuid)) continue;
    const externalId = externalIdOf(sub, others);
    const isOwnAccount = externalId === (owner.organizationId ?? owner.userId);
    // En anden kendt organisations.
    if (
      !isOwnAccount &&
      externalId &&
      others.some((o) => o.organizationId === externalId)
    ) {
      continue;
    }
    const isOwn =
      isOwnAccount ||
      (others.length === 0 &&
        (externalId === null || externalId === owner.userId));
    (isOwn ? own : unsure).push(sub);
  }
  return { own, unsure };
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
  const others = await loadOtherAccounts(db, owner);
  const linkedElsewhere = new Set(others.map((o) => o.aluntaSubscriptionId));
  const otherOrgs = new Set(others.map((o) => o.organizationId));

  const result: SeatAddOns = {
    own: [],
    renewing: [],
    ending: [],
    ended: [],
    unclear: [],
    unclearEnding: [],
    plan: all.find((s) => s.uuid === owner.aluntaSubscriptionId) ?? null,
    all,
    shared: others.length > 0,
  };
  for (const sub of all) {
    if (sub.uuid === owner.aluntaSubscriptionId) {
      if (isSeats(sub)) result.own.push(sub);
      continue;
    }
    if (linkedElsewhere.has(sub.uuid)) continue;
    const externalId = externalIdOf(sub, others);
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
      result.own.push(sub);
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

/**
 * Løber pladser igen, efter at et betalt køb har afløst dem, betaler kunden for
 * begge dele. Det kan ske, når en genoptagelse lander sent, eller når webhooken
 * for købet ikke kunne opsige dem. Kun købets egen udtrykkelige henvisning
 * tæller, og kun når begge abonnementer uden tvivl er denne kundes. Ellers får
 * admin besked, og intet røres. Hører det ene til en anden kendt organisation,
 * kan begge løbe med rette, og så er der intet at melde. Kaster, hvis opslaget
 * fejler. `report` får det, der også meldes næste gang, hvis intet er ændret.
 */
export async function stopReplacedSeats(
  db: Db,
  owner: SeatAddOnOwner,
  report: (
    ...alarm: Parameters<typeof alarmSeatAddOns>
  ) => unknown = alarmSeatAddOns,
): Promise<string[]> {
  const addOns = await loadSeatAddOns(db, owner);
  const stopped: string[] = [];
  const running = addOns.all.filter(
    (s) => isSeats(s) && isLiveAluntaStatus(s.status),
  );
  for (const seat of running) {
    const purchase = purchaseReplacing(addOns, seat.uuid);
    if (!purchase) continue;
    const ownOrUnclear = [...addOns.renewing, ...addOns.unclear, addOns.plan];
    if ([seat, purchase].some((s) => !ownOrUnclear.includes(s))) continue;
    const own = (s: AluntaSubscription) =>
      s.uuid === addOns.plan?.uuid ||
      addOns.renewing.some((r) => r.uuid === s.uuid);
    const sure =
      !addOns.shared &&
      // En prøveperiode er ikke betalt endnu, og et køb med slutdato løber ud.
      runsWithoutEnd(purchase) &&
      !purchase.trial?.is_active &&
      seat.uuid !== addOns.plan?.uuid &&
      own(seat) &&
      own(purchase) &&
      !names(seat, purchase.uuid);
    if (!sure) {
      await report(
        owner,
        "To abonnementer løber, selv om det ene nævner det andet som erstattet. Det er ikke entydigt, hvis de er, så intet er opsagt. Tjek, at kunden ikke betaler for begge dele.",
        [seat.uuid, purchase.uuid],
      );
      continue;
    }
    if (!automaticSeatStopsEnabled()) {
      await report(
        owner,
        "Ekstra pladser løber, selv om et betalt køb har erstattet dem. Automatisk stop er slukket, så intet er opsagt. Tjek, at kunden ikke betaler for begge dele.",
        [seat.uuid, purchase.uuid],
      );
      continue;
    }
    try {
      await cancelUnlessEnding(seat.uuid);
    } catch (err) {
      await report(
        owner,
        "Ekstra pladser løber, selv om et betalt køb har erstattet dem, og de kunne ikke opsiges. Den daglige afstemning prøver igen.",
        [seat.uuid, purchase.uuid],
        err,
      );
      continue;
    }
    stopped.push(seat.uuid);
    await alarmSeatAddOns(
      owner,
      "Ekstra pladser løb, selv om et betalt køb har erstattet dem. De er opsagt nu. Vurdér, om kunden har betalt for begge dele og skal have penge tilbage.",
      [seat.uuid, purchase.uuid],
    );
  }
  return stopped;
}

/**
 * Alarm uden persondata: kun id'er og hvad der er sket. Falsk, når beskeden til
 * admin ikke kunne sendes.
 */
export async function alarmSeatAddOns(
  owner: Pick<SeatAddOnOwner, "id">,
  message: string,
  subUuids: string[],
  error?: unknown,
): Promise<boolean> {
  const ids = subUuids.length > 0 ? ` Alunta: ${subUuids.join(", ")}.` : "";
  const reason = `${message} Række: ${owner.id}.${ids}`;
  console.error(`[Seat add-ons] ${reason}`);
  captureRouteError(error ?? new Error(message), {
    route: "billing/seat-addons",
    extra: { subscriptionRowId: owner.id, subUuids, message },
  });
  try {
    return await notifyAdmin("subscription_mismatch", { reason });
  } catch {
    console.error("[Seat add-ons] Admin-beskeden kunne ikke sendes");
    return false;
  }
}

/**
 * Pladserne, hvis antal følger brugen: dem med det højeste antal blandt alt på
 * Alunta-kunden, også når ejeren er uklar. Et andet valg ville hæve antallet på
 * ét abonnement, mens kunden betaler for tomme pladser på et andet. Hører de til
 * en anden kendt organisation, ændres intet.
 */
export function seatsToAdjust(addOns: SeatAddOns): AluntaSubscription | null {
  const seats = pickSeatsSubToExpand(addOns.all);
  const known = [...addOns.renewing, ...addOns.unclear, addOns.plan];
  return seats && known.some((s) => s?.uuid === seats.uuid) ? seats : null;
}

/**
 * Har købet erstattet andre pladser? Kan listen ikke læses, siges ja: så hæves
 * antallet ikke af sig selv, før det vides.
 */
function replacedOthers(sub: AluntaSubscription): boolean {
  const list = replaces(sub);
  return list ? list.length > 0 : !!sub.metadata?.seats_replacement;
}

export interface BoughtSeats {
  /** Alt, kunden betaler for, uden pladser, et løbende køb har erstattet. */
  paid: number;
  /** Et løbende køb har erstattet `seats`, så de hæves aldrig. */
  replaced: boolean;
}

/**
 * Har kunden selv valgt antallet i et køb, der erstattede andre pladser? Så
 * hæves `seats` kun af et nyt køb eller en invitation, hvor prisen er vist,
 * aldrig af sig selv. Det gælder alle kundens pladser, også hvis der løber
 * andre ved siden af. Null, når antallet følger brugen.
 */
export function boughtSeats(
  addOns: SeatAddOns,
  seats: AluntaSubscription,
): BoughtSeats | null {
  const running = [
    ...addOns.renewing,
    ...addOns.unclear,
    ...(addOns.plan ? [addOns.plan] : []),
  ].filter(
    (s) => s.uuid !== seats.uuid && isSeats(s) && isLiveAluntaStatus(s.status),
  );
  const paid = [seats, ...running].filter(
    (s) => !purchaseReplacing(addOns, s.uuid),
  );
  const replaced = !paid.includes(seats);
  if (!replaced && !paid.some(replacedOthers)) return null;
  return { paid: sumQuantity(paid), replaced };
}

/**
 * Fornyes der allerede præcis `quantity` pladser på samme pladsplan? Så ville et
 * nyt køb betale den samme periode én gang til. Er købet betalt, men Aluntas
 * besked ikke behandlet endnu, løber de gamle pladser stadig; de tælles ikke med.
 * Har kunden stoppet pladserne, og mangler stoppet at lande, fortsætter de ikke,
 * og så er svaret nej. `own` er de abonnementer, købet må afløse, så det, der
 * afløses, og det, der tælles, altid er det samme. Kaster, hvis opslaget fejler.
 */
export async function alreadyRenews(
  db: Db,
  own: AluntaSubscription[],
  wanted: { planId: string; quantity: number },
): Promise<boolean> {
  const live = own.filter((s) => isLiveAluntaStatus(s.status));
  const current = live.filter(
    (s) => isSeats(s) && !live.some((p) => names(p, s.uuid)),
  );
  if (
    current.some((s) => s.plan?.uuid !== wanted.planId) ||
    sumQuantity(current) !== wanted.quantity
  ) {
    return false;
  }
  const stops = await loadPendingStops(
    db,
    current.map((s) => s.uuid),
  );
  return stops.length === 0;
}

export type CancelPlanResult =
  | { ok: false; failed: "lookup" | "seats" | "plan"; seatsStopped: number }
  | {
      ok: true;
      needsReview: boolean;
      /** Pladserne kunne ikke kontrolleres efter opsigelsen af planen. */
      seatsUnconfirmed: boolean;
      /** Pladserne er ikke stoppet endnu. Valget er gemt, og vi gør det færdigt. */
      seatsStopping: boolean;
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
  auto = false,
): Promise<void> {
  const planUuid = owner.aluntaSubscriptionId;
  if (!planUuid) return;
  try {
    if (auto && seat.end_date) {
      const endsAt = new Date(seat.end_date);
      await recordEmptySeatStop(db, owner, planUuid, seat.uuid, endsAt, true);
      return;
    }
    if (await recordSeatStop(db, owner, planUuid, seat, withPlan)) {
      await alarmLateStop(seat.uuid);
    }
  } catch (err) {
    captureRouteError(err, {
      route: "billing/seat-addons",
      extra: { subscriptionRowId: owner.id, seatUuid: seat.uuid },
    });
  }
}

/**
 * Kunden har selv stoppet. Tomme pladser, vi nåede at stoppe først, må så heller
 * ikke fortsætte af sig selv. En fejl må ikke vælte opsigelsen, så admin får
 * besked i stedet. Falsk, når valget ikke blev gemt.
 */
async function keepAllStopped(
  db: WriteDb,
  owner: SeatAddOnOwner,
): Promise<boolean> {
  if (!owner.aluntaSubscriptionId) return true;
  try {
    await leaveEmptySeatsStopped(db, owner.aluntaSubscriptionId);
    return true;
  } catch (err) {
    await alarmSeatAddOns(
      owner,
      "Kunden har opsagt, men det kunne ikke gemmes, at tomme pladser, vi selv har stoppet, ikke må fortsætte. Bruges de igen, kan de blive fornyet.",
      [owner.aluntaSubscriptionId],
      err,
    );
    return false;
  }
}

/**
 * Er der pladser, vi var ved at genoptage, da kunden stoppede dem? Så viser et
 * opslag hos Alunta ikke, hvordan det ender: genoptagelsen kan lande bagefter.
 */
async function resumeUnderway(
  db: WriteDb,
  owner: SeatAddOnOwner,
): Promise<boolean> {
  const now = Date.now();
  const stops = await loadSeatStops(db, owner.aluntaSubscriptionId);
  return [...stops.values()].some(
    (s) => s.resuming && now - s.savedAt.getTime() < UNSETTLED_MS,
  );
}

/**
 * Gør kundens stop færdigt, når pladserne blev stoppet, mens vi genoptog dem.
 * resumeSeats gør det selv, men svaret kan gå tabt, eller stoppet kan fejle. Så
 * gør beskeden om genoptagelsen eller den daglige afstemning det her. `seat` er
 * et frisk opslag. Falsk, når genoptagelsen stadig kan lande. Kaster, hvis
 * pladserne ikke kunne stoppes; så prøves der igen.
 */
export async function finishPendingStop(
  db: WriteDb,
  stop: PendingStop,
  seat: AluntaSubscription,
): Promise<boolean> {
  if (isUnderCancellation(seat) || hasEnded(seat)) {
    if (Date.now() - stop.since.getTime() < UNSETTLED_MS) return false;
    await settleStop(db, stop.seatUuid, seat.end_date);
    return true;
  }
  const stopped = await cancelUnlessEnding(stop.seatUuid);
  await settleStop(db, stop.seatUuid, stopped.end_date);
  // Trykkede kunden "Behold pladserne" imens, løber de videre.
  if (await wantsToKeep(db, stop.seatUuid)) {
    await resumeUnlessLive(stop.seatUuid);
  }
  return true;
}

async function settleStop(
  db: WriteDb,
  seatUuid: string,
  endDate: string | null,
): Promise<void> {
  if (await settleAutoResume(db, seatUuid, endDate)) {
    await alarmLateStop(seatUuid);
  }
}

/** Kunden er opkrævet for en periode, som et rettidigt stop havde undgået. */
async function alarmLateStop(seatUuid: string): Promise<void> {
  await alarmSeatAddOns(
    { id: "se Alunta" },
    "Kundens ekstra pladser er stoppet, men de blev fornyet én gang, efter at kunden havde stoppet dem. Vurdér, om perioden skal betales tilbage. Kunden kan se det på abonnementssiden.",
    [seatUuid],
  );
}

export async function alarmPendingStop(
  stop: PendingStop,
  error: unknown,
): Promise<void> {
  await alarmSeatAddOns(
    { id: "se Alunta" },
    'Kunden har stoppet eller erstattet sine ekstra pladser, men de kunne ikke stoppes hos Alunta endnu og kan blive fornyet. Den daglige afstemning prøver igen, indtil det lykkes. Genoptag dem ikke direkte hos Alunta imens, for så bliver de stoppet igen. Vil kunden beholde dem, så vent, til stoppet er gennemført. Derefter kan kunden vælge "Behold pladserne" på abonnementssiden.',
    [stop.seatUuid],
    error,
  );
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
 * Kunden opsiger planen og dens ekstra pladser. Valget gemmes først, så tomme
 * pladser, vi selv har stoppet, ikke fortsætter. Det gentages til sidst, for vi
 * kan have stoppet dem imens. Opsigelsen bekræftes ikke, når valget ikke er
 * gemt. Er pladserne ved at blive genoptaget, gør vi selv stoppet færdigt, og
 * kunden får at vide, at det er i gang (`seatsStopping`).
 */
export async function cancelPlanAndSeats(
  db: WriteDb,
  owner: SeatAddOnOwner,
  /** Null, når kun pladserne skal stoppes. */
  planUuid: string | null,
): Promise<CancelPlanResult> {
  await keepAllStopped(db, owner);
  const result = await cancelAtAlunta(db, owner, planUuid);
  const saved = await keepAllStopped(db, owner);
  if (!result.ok) return result;
  if (saved) {
    const underway = await resumeUnderway(db, owner).catch(() => true);
    return { ...result, seatsStopping: result.seatsStopping || underway };
  }
  return planUuid
    ? { ...result, seatsUnconfirmed: true }
    : { ok: false, failed: "seats", seatsStopped: 0 };
}

/**
 * Opsig planen og dens ekstra pladser. Pladserne først: fejler de, er planen
 * urørt, og kunden kan prøve igen med samme knap. Omvendt ville pladserne
 * blive trukket videre bag en plan, der ser opsagt ud. Det, der allerede er
 * opsagt, springes over, så et nyt forsøg kun gør resten færdigt.
 */
async function cancelAtAlunta(
  db: WriteDb,
  owner: SeatAddOnOwner,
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
  let seatsStopping = false;
  for (const sub of addOns.renewing) {
    try {
      await cancelUnlessEnding(sub.uuid, (stopped) =>
        rememberStop(db, owner, stopped, withPlan),
      );
    } catch (err) {
      // Er stoppet allerede gemt som ventende, prøver vi selv igen. Planen
      // opsiges stadig først, når pladserne er stoppet.
      const [pending] = planUuid
        ? []
        : await loadPendingStops(db, [sub.uuid]).catch(() => []);
      if (pending) {
        seatsStopping = true;
        await alarmPendingStop(pending, err);
        continue;
      }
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
    seatsStopping,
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
 *   følge planen, er det desuden opsagt sammen med den. Med `auto` gælder det
 *   omvendt kun pladser, vi selv stoppede, fordi de var tomme, og hvor Alunta
 *   har bekræftet det over for os.
 *
 * Med `auto` tæller et påbegyndt, ubetalt køb ikke: bliver det betalt, stopper
 * webhooken de pladser, det erstatter.
 */
export function resumableSeats(
  addOns: SeatAddOns,
  stops: SeatStops,
  { withPlan, auto = false }: { withPlan: boolean; auto?: boolean },
): AluntaSubscription | null {
  const counts = (s: AluntaSubscription) => !(auto && isPending(s));
  if (
    addOns.renewing.length > 0 ||
    addOns.unclear.some((s) => isSeats(s) && counts(s))
  ) {
    return null;
  }
  const replaced = replacedUuids(addOns.all.filter(counts));
  const [seat, ...rest] = addOns.ending.filter((s) => !replaced.has(s.uuid));
  if (!seat || rest.length > 0) return null;
  if (seat.end_reason === "customer_cancellation") return null;
  const paid = addOns.all.filter((s) => !isPending(s));
  if (mustStayStopped(paid).has(seat.uuid)) return null;
  if (
    !addOns.plan ||
    resolveAluntaPlanTier(seat.plan?.uuid) !==
      resolveAluntaPlanTier(addOns.plan.plan?.uuid)
  ) {
    return null;
  }
  const stop = stops.get(seat.uuid);
  if (!stop?.confirmed || stop.auto !== auto || (withPlan && !stop.withPlan)) {
    return null;
  }
  const drift = Math.abs(
    stop.endsAt.getTime() - (toDate(seat.end_date)?.getTime() ?? 0),
  );
  return drift < 24 * 60 * 60 * 1000 ? seat : null;
}

/** Sporene læses først: et samtidigt klik må ikke nå at rydde dem imellem. */
export async function loadWithStops(db: Db, owner: SeatAddOnOwner) {
  const stops = await loadSeatStops(db, owner.aluntaSubscriptionId);
  return { stops, addOns: await loadSeatAddOns(db, owner) };
}

export async function resumeUnlessLive(uuid: string): Promise<void> {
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
  /** Kunden har opsagt planen eller pladserne imens. De er stoppet igen. */
  | "ended"
  /** Planen kunne ikke læses. Pladserne er stoppet igen. */
  | "plan_unknown"
  /** Pladserne kunne ikke stoppes igen. */
  | "may_renew";

/**
 * Genoptag ét tilkøb, og ryd sporet, når det løber igen. Planen læses altid
 * bagefter, også når genoptagelsen fejler: er den opsagt imens, stoppes
 * pladserne igen (se stopSeatsAfterPlan). `stop` er det spor, de så får igen.
 *
 * Med `auto` er det os, der genoptager, og kundens eget stop vinder: sporet
 * læses igen bagefter. Kalderen har sagt til med claimAutoResume. Ellers er det
 * kunden, der har valgt at beholde pladserne, og det gemmes.
 */
export async function resumeSeats(
  db: WriteDb,
  owner: SeatAddOnOwner,
  seat: AluntaSubscription,
  planUuid: string,
  stop: Pick<SeatStop, "withPlan" | "auto">,
  /** Lige før pladserne og sporene blev slået op. */
  before: Date,
): Promise<ResumeSeatsResult> {
  let resumeError: unknown;
  try {
    await resumeUnlessLive(seat.uuid);
  } catch (err) {
    resumeError = err ?? new Error("Genoptagelsen fejlede");
  }
  // Uden et klart svar kan genoptagelsen stadig lande. Så bliver mærket stående.
  const settle = async (endDate: string | null) => {
    const refused =
      resumeError instanceof AluntaApiError && resumeError.status < 500;
    if (!stop.auto || (resumeError && !refused)) return;
    await settleStop(db, seat.uuid, endDate).catch((err) =>
      captureRouteError(err, {
        route: "billing/seat-addons",
        extra: { subscriptionRowId: owner.id, seatUuid: seat.uuid },
      }),
    );
  };
  let planRuns = false;
  let readError: unknown;
  try {
    const { data } = await alunta.subscriptions.get(planUuid);
    planRuns = isLiveAluntaStatus(data.status);
  } catch (err) {
    readError = err ?? new Error("Planen kunne ikke læses");
  }
  if (!planRuns) {
    let stopped: AluntaSubscription;
    try {
      stopped = await cancelUnlessEnding(seat.uuid, (after) =>
        rememberStop(db, owner, after, stop.withPlan, stop.auto),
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
    await settle(stopped.end_date);
    if (!readError) return "ended";
    await alarmSeatAddOns(
      owner,
      "Planen kunne ikke læses, efter at dens ekstra pladser blev genoptaget. Pladserne er stoppet igen.",
      [seat.uuid],
      readError,
    );
    return "plan_unknown";
  }
  if (stop.auto) {
    let customer = true;
    try {
      customer = resumeError
        ? await stoppedByCustomer(db, planUuid, seat.uuid)
        : await finishAutoResume(db, planUuid, seat.uuid);
    } catch (err) {
      // Uden sporet ved vi ikke, om kunden har stoppet dem. Er sporet vores,
      // prøver den daglige afstemning igen.
      captureRouteError(err, {
        route: "billing/seat-addons",
        extra: { subscriptionRowId: owner.id, seatUuid: seat.uuid },
      });
    }
    if (customer) {
      let stopped: AluntaSubscription;
      try {
        // Er sporet stadig vores, hører det nu til den nye opsigelse.
        stopped = await cancelUnlessEnding(seat.uuid, async (after) => {
          await confirmEmptySeatStop(db, seat.uuid, after.end_date).catch(
            (err) =>
              captureRouteError(err, {
                route: "billing/seat-addons",
                extra: { subscriptionRowId: owner.id, seatUuid: seat.uuid },
              }),
          );
        });
      } catch (err) {
        await alarmSeatAddOns(
          owner,
          "Kunden har stoppet eller erstattet sine ekstra pladser, mens vi genoptog dem, og de kunne ikke stoppes igen. Den daglige afstemning prøver igen. Genoptag dem ikke direkte hos Alunta imens, for så bliver de stoppet igen.",
          [seat.uuid],
          err,
        );
        return "may_renew";
      }
      await settle(stopped.end_date);
      return "ended";
    }
  }
  if (resumeError) {
    await settle(seat.end_date);
    await alarmSeatAddOns(
      owner,
      "Planen løber, men det er ikke bekræftet, at dens ekstra pladser er genoptaget.",
      [seat.uuid],
      resumeError,
    );
    return "failed";
  }
  if (stop.auto) return "resumed";
  if (!(await rememberKeep(db, owner, seat.uuid, before))) return "failed";
  // Et nyere stop, eller et køb, der har erstattet pladserne, vinder. Betales
  // der efter opslaget her, ser købets webhook selv, at pladserne løber.
  try {
    if (
      !(await stoppedByCustomer(db, planUuid, seat.uuid)) &&
      !purchaseReplacing(await loadSeatAddOns(db, owner), seat.uuid)
    ) {
      return "resumed";
    }
    await cancelUnlessEnding(seat.uuid);
    return "ended";
  } catch (err) {
    await alarmSeatAddOns(
      owner,
      "Kunden har genoptaget sine ekstra pladser, og det er ikke bekræftet, om de er stoppet eller erstattet imens. Tjek, at kunden ikke betaler for begge dele.",
      [seat.uuid],
      err,
    );
    return "may_renew";
  }
}

/**
 * Gem, at kunden vil beholde pladserne, så de ikke stoppes, fordi de er tomme.
 * Falsk, når det ikke kunne gemmes.
 */
async function rememberKeep(
  db: WriteDb,
  owner: SeatAddOnOwner,
  seatUuid: string,
  before: Date,
): Promise<boolean> {
  if (!owner.aluntaSubscriptionId) return true;
  try {
    await recordKeepSeats(
      db,
      owner,
      owner.aluntaSubscriptionId,
      seatUuid,
      before,
    );
    return true;
  } catch (err) {
    await alarmSeatAddOns(
      owner,
      `Kundens ekstra pladser fortsætter, men det kunne ikke gemmes, at kunden vil beholde dem.${
        automaticSeatStopsEnabled()
          ? " Er de tomme, bliver fornyelsen stoppet igen."
          : ""
      }`,
      [seatUuid],
      err,
    );
    return false;
  }
}

export type ReactivatePlanResult =
  | {
      ok: false;
      /** Pladserne kan blive fornyet, selv om planen ikke løber. */
      seatsMayRenew: boolean;
      /** Valget om pladserne blev ikke gemt, så intet er ændret hos Alunta. */
      notSaved?: true;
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
  // Først, og uafhængigt af Alunta: ellers kunne den daglige afstemning forny
  // pladser, kunden har fået at vide ikke følger med.
  try {
    await leaveEmptySeatsStopped(db, planUuid);
  } catch (err) {
    await alarmSeatAddOns(
      owner,
      "Planen er ikke genoptaget, fordi det ikke kunne gemmes, at dens tomme pladser ikke følger med. Intet er ændret.",
      [planUuid],
      err,
    );
    return { ok: false, seatsMayRenew: false, notSaved: true };
  }
  let loaded: Awaited<ReturnType<typeof loadWithStops>> | null = null;
  const before = new Date();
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
    ? await resumeSeats(
        db,
        owner,
        seat,
        planUuid,
        { withPlan: true, auto: false },
        before,
      )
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
  const before = new Date();
  const { addOns, stops } = await loadWithStops(db, owner);
  const { plan } = addOns;
  if (!plan || !isLiveAluntaStatus(plan.status)) return "not_allowed";
  // Et dobbeltklik, eller et nyt forsøg, fordi valget ikke blev gemt. Pladser,
  // et køb har erstattet, er kun ikke stoppet endnu.
  if (addOns.renewing.length > 0 && endingSeats(addOns).length === 0) {
    const kept = addOns.renewing.filter(
      (s) => !purchaseReplacing(addOns, s.uuid),
    );
    const saved = await Promise.all(
      kept.map((s) => rememberKeep(db, owner, s.uuid, before)),
    );
    if (kept.length === 0) return "ended";
    return saved.every(Boolean) ? "resumed" : "failed";
  }
  const seat = resumableSeats(addOns, stops, { withPlan: false });
  if (!seat) return "not_allowed";
  const withPlan = stops.get(seat.uuid)?.withPlan ?? false;
  return resumeSeats(
    db,
    owner,
    seat,
    plan.uuid,
    { withPlan, auto: false },
    before,
  );
}

/**
 * Kunden valgte at beholde pladserne, mens vi stoppede dem, så de løber videre,
 * medmindre et betalt køb har erstattet dem. Betales der efter det sidste
 * opslag, ser købets webhook selv, at de løber. Fejler det første opslag,
 * genoptages de alligevel: har et køb erstattet dem, stopper den daglige
 * afstemning dem, men ingen ville genoptage dem senere.
 */
export async function resumeKeptSeats(
  db: WriteDb,
  owner: SeatAddOnOwner,
  seatUuid: string,
): Promise<void> {
  const replaced = async () =>
    !!purchaseReplacing(await loadSeatAddOns(db, owner), seatUuid);
  if (await replaced().catch(() => false)) return;
  try {
    await resumeUnlessLive(seatUuid);
  } catch (err) {
    await alarmSeatAddOns(
      owner,
      "Kunden vil beholde sine ekstra pladser, men det er ikke bekræftet, at de er genoptaget. Det prøves ikke igen af sig selv. Tjek dem hos Alunta.",
      [seatUuid],
      err,
    );
    return;
  }
  if (await replaced()) await cancelUnlessEnding(seatUuid);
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
  /**
   * Kunden har stoppet pladserne, og vi gør det færdigt: `underway`, mens det
   * sker, og `delayed`, når de stadig fornyes. Null, når der intet venter.
   */
  stopping: "underway" | "delayed" | null;
  /** Pladserne blev fornyet, efter at kunden stoppede dem. */
  stoppedLate: boolean;
  ending: EndingSeats[];
  /** Pladser, "Behold pladserne" kan genoptage, mens planen løber. */
  resumable: number;
  /** Vi stoppede dem, fordi de var tomme. De fortsætter selv, når de bruges. */
  stoppedEmpty: boolean;
  /**
   * Antallet, kunden har købt, når det ikke hæves af sig selv (se
   * boughtSeats). Null, når antallet følger brugen.
   */
  boughtQuantity: number | null;
  /** Hvad der sker med pladserne, hvis planen genaktiveres nu. */
  onReactivate: { continuing: SeatEnd | null; leftOut: SeatEnd[] };
}

/** Så længe får et stop, før siden siger, at det ikke er lykkedes endnu. */
const STOP_DELAYED_MS = 2 * 60 * 1000;

function pendingStopState(
  addOns: SeatAddOns,
  pending: PendingStop[],
): SeatAddOnStatus["stopping"] {
  const now = Date.now();
  const states = pending.flatMap((stop): ("underway" | "delayed")[] => {
    const age = now - stop.since.getTime();
    const seat = addOns.all.find((s) => s.uuid === stop.seatUuid);
    if (seat && (isUnderCancellation(seat) || hasEnded(seat)))
      return age < UNSETTLED_MS ? ["underway"] : [];
    return [age < STOP_DELAYED_MS ? "underway" : "delayed"];
  });
  return states.includes("delayed") ? "delayed" : (states[0] ?? null);
}

/** Pladsernes tilstand til abonnementssiden. */
export async function seatAddOnStatus(
  db: Db,
  owner: SeatAddOnOwner,
  canceledAt: Date | null,
): Promise<SeatAddOnStatus> {
  const { addOns, stops } = await loadWithStops(db, owner);
  const pending = await loadPendingStops(
    db,
    addOns.all.map((s) => s.uuid),
  );
  const stopping = pendingStopState(addOns, pending);
  const keep = isLiveAluntaStatus(addOns.plan?.status)
    ? resumableSeats(addOns, stops, { withPlan: false })
    : null;
  const withPlan = resumableSeats(addOns, stops, { withPlan: true });
  const empty = resumableSeats(addOns, stops, { withPlan: false, auto: true });
  const emptyStop = empty && stops.get(empty.uuid);
  // Kan loggen ikke læses, loves der ikke, at de fortsætter.
  const stoppedEmpty =
    !!emptyStop &&
    (await isStillOurStop(empty.uuid, emptyStop).catch(() => false));
  const adjusted = stopping ? null : seatsToAdjust(addOns);
  const ending = endingSeats(addOns);
  const { given, usable } =
    ending.length > 0
      ? await paidSeatsNow(db, owner, addOns)
      : { given: [], usable: null };
  return {
    renewing: sumQuantity(addOns.renewing),
    stopping,
    stoppedLate:
      ending.some((s) => stops.get(s.uuid)?.late) ||
      pending.some((p) =>
        addOns.renewing.some(
          (s) =>
            s.uuid === p.seatUuid &&
            renewedSince(p.endsAt, s.current_period_end as string | null),
        ),
      ),
    ending: ending.map((sub) => ({
      ...toSeatEnd(sub),
      paid:
        (usable ?? given).find((u) => u.uuid === sub.uuid)?.quantity ?? null,
    })),
    resumable: keep && !stopping ? sumQuantity([keep]) : 0,
    stoppedEmpty,
    boughtQuantity: adjusted && (boughtSeats(addOns, adjusted)?.paid ?? null),
    onReactivate: {
      continuing: withPlan ? toSeatEnd(withPlan) : null,
      leftOut: seatsLeftOut(addOns, withPlan, canceledAt).map(toSeatEnd),
    },
  };
}
