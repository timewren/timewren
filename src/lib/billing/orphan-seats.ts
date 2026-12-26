import type { AluntaSubscription } from "@/lib/alunta";
import { aluntaPlanIdGroups, isAluntaSeatsPlan } from "@/lib/config";
import { isStoreManaged } from "@/lib/store-billing/state";

/**
 * Pladsabonnementer, der stadig opkræves hos Alunta uden en plan eller en
 * konto bag (#1683). Rene funktioner, og kun tal ud: ingen id'er eller navne.
 */

/** Der kunne ikke måles pålideligt. Står i stedet for et misvisende 0. */
export const NOT_MEASURED = "ikke målt";

const RUNNING = new Set(["active", "trialing", "past_due"]);
const statusOf = (s: AluntaSubscription) => (s.status ?? "").toLowerCase();

/** Organisationens eller (ældre køb) brugerens id hos os. */
function externalIdOf(s: AluntaSubscription): string | null {
  return s.external_customer_id || s.customer?.external_customer_id || null;
}

/**
 * Manuelt oprettede pladser kan mangle external_customer_id, så begge nøgler
 * sammenlignes (som i seat-reconciliation).
 */
function customerKeys(s: AluntaSubscription): string[] {
  return [s.customer?.uuid, externalIdOf(s)].filter(
    (key): key is string => !!key,
  );
}

function runningSeats(aluntaSubs: AluntaSubscription[]) {
  return aluntaSubs.filter(
    (s) => isAluntaSeatsPlan(s.plan?.uuid) && RUNNING.has(statusOf(s)),
  );
}

/** De id'er, der skal slås op hos os, før pladserne kan fordeles. */
export function seatOwnerIds(aluntaSubs: AluntaSubscription[]): string[] {
  return [
    ...new Set(runningSeats(aluntaSubs).flatMap((s) => externalIdOf(s) ?? [])),
  ];
}

function summarize(subs: AluntaSubscription[]) {
  // Aluntas pris for hele intervallet efter rabat, i mindste enhed og uden
  // moms. En årspris tæller 1/12. Mangler prisen, tælles den i `unpriced`.
  const monthly: Record<string, number> = {};
  let unpriced = 0;
  for (const s of subs) {
    const price = s.effective_price;
    if (
      typeof price !== "number" ||
      typeof s.currency !== "string" ||
      !(s.interval > 0)
    ) {
      unpriced++;
      continue;
    }
    monthly[s.currency] = (monthly[s.currency] ?? 0) + price / s.interval;
  }
  return {
    customers: new Set(subs.map((s) => customerKeys(s)[0] ?? s.uuid)).size,
    subscriptions: subs.length,
    monthlyMinorByCurrency: Object.fromEntries(
      Object.entries(monthly).map(([currency, sum]) => [
        currency,
        Math.round(sum),
      ]),
    ),
    unpriced,
  };
}

type SeatSummary = ReturnType<typeof summarize>;

export interface OrphanSeats {
  /** Kontoen findes, men planen er opsagt, under opsigelse eller sluttet. */
  seatsWithoutPlan: SeatSummary | typeof NOT_MEASURED;
  /** Kontoen eller organisationen findes ikke længere hos os. */
  seatsOfDeletedAccounts: SeatSummary | typeof NOT_MEASURED;
  /**
   * Særaftaler: vores løbende række er koblet direkte til pladserne, så de er
   * selv planen. Kun et tal, ingen besked.
   */
  seatsLinkedToLiveRow: number | typeof NOT_MEASURED;
  /** Pladser uden vores id og med en kunde, vi ikke kender. */
  seatsWithUnknownOwner: number | typeof NOT_MEASURED;
}

export const ORPHAN_SEATS_NOT_MEASURED: OrphanSeats = {
  seatsWithoutPlan: NOT_MEASURED,
  seatsOfDeletedAccounts: NOT_MEASURED,
  seatsLinkedToLiveRow: NOT_MEASURED,
  seatsWithUnknownOwner: NOT_MEASURED,
};

export function countOrphanSeats(
  listed: AluntaSubscription[],
  local: {
    /** Rækkerne med en Alunta-kunde eller et Alunta-abonnement. */
    rows: {
      aluntaCustomerId: string | null;
      aluntaSubscriptionId: string | null;
      status: string;
      storeProvider: string | null;
      storeStatus: string | null;
    }[];
    /** De id'er fra seatOwnerIds, der stadig findes. */
    existingOwnerIds: Set<string>;
  },
): OrphanSeats {
  const groups = aluntaPlanIdGroups();
  // Uden pladsplanernes id'er kan intet genkendes, og 0 ville være et gæt.
  if (groups.teamSeats.length + groups.businessSeats.length === 0) {
    return ORPHAN_SEATS_NOT_MEASURED;
  }
  // Listen hentes side for side, så samme abonnement kan stå på to sider.
  const aluntaSubs = [...new Map(listed.map((s) => [s.uuid, s])).values()];
  const basePlans = new Set([
    ...groups.soloBase,
    ...groups.privatBase,
    ...groups.teamBase,
    ...groups.businessBase,
  ]);
  const linked = new Set(local.rows.map((r) => r.aluntaSubscriptionId));
  // Betaler en butik for rækken, er pladserne ikke dens plan.
  const linkedLive = new Set(
    local.rows
      .filter((r) => RUNNING.has(r.status) && !isStoreManaged(r))
      .map((r) => r.aluntaSubscriptionId),
  );
  const knownCustomers = new Set(local.rows.map((r) => r.aluntaCustomerId));
  const withPlan = new Set(
    aluntaSubs
      .filter(
        (s) =>
          !isAluntaSeatsPlan(s.plan?.uuid) &&
          (basePlans.has(s.plan?.uuid ?? "") || linked.has(s.uuid)) &&
          // Et abonnement, der starter senere, er ikke opsagt.
          (RUNNING.has(statusOf(s)) || statusOf(s) === "pending"),
      )
      .flatMap(customerKeys),
  );

  const deleted: AluntaSubscription[] = [];
  const withoutPlan: AluntaSubscription[] = [];
  let linkedToLiveRow = 0;
  let unknownOwner = 0;
  for (const s of runningSeats(aluntaSubs)) {
    if (linkedLive.has(s.uuid)) {
      linkedToLiveRow++;
      continue;
    }
    const externalId = externalIdOf(s);
    const known =
      (externalId !== null && local.existingOwnerIds.has(externalId)) ||
      knownCustomers.has(s.customer?.uuid ?? "");
    // Vores checkout sætter altid external_customer_id. Mangler det, kan en
    // slettet konto ikke skelnes fra et abonnement, der er oprettet i hånden.
    if (!known && externalId) {
      deleted.push(s);
      continue;
    }
    if (!known) unknownOwner++;
    if (!customerKeys(s).some((key) => withPlan.has(key))) withoutPlan.push(s);
  }
  return {
    seatsWithoutPlan: summarize(withoutPlan),
    seatsOfDeletedAccounts:
      deleted.length === 0 && unknownOwner > 0
        ? NOT_MEASURED
        : summarize(deleted),
    seatsLinkedToLiveRow: linkedToLiveRow,
    seatsWithUnknownOwner: unknownOwner,
  };
}
