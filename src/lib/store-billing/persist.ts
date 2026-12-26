import {
  and,
  eq,
  exists,
  inArray,
  isNull,
  lt,
  lte,
  not,
  notInArray,
  or,
  type SQL,
} from "drizzle-orm";
import { TIMEWREN_STRIPE_BRAND } from "@/lib/billing/timewren-stripe";
import { maxSeatsForTier } from "@/lib/config";
import type { db as DbHandle } from "@/lib/db";
import {
  organizations,
  storeBillingEvents,
  subscriptions,
  users,
} from "@/lib/db/schema";
import {
  comparePeriods,
  hasWebPeriod,
  periodToBeat,
  rowStatusForStoreState,
  SAME_PERIOD_MS,
  type StoreSnapshot,
} from "./state";

type Db = typeof DbHandle;
export type SubscriptionRow = typeof subscriptions.$inferSelect;

/**
 * SQL-modstykket til isStoreManaged: sand for rækker der IKKE ejes af en
 * butik (aldrig købt i appen, eller butiksabonnementet er udløbet/refunderet).
 * Bruges af crons og web-flows, så de aldrig nedgraderer, opkræver eller
 * mailer om et abonnement App Store/Google Play fakturerer.
 */
export function notStoreManaged(): SQL {
  return or(
    isNull(subscriptions.storeProvider),
    inArray(subscriptions.storeStatus, ["expired", "revoked"]),
  ) as SQL;
}

/**
 * Er rækkens Stripe-id et abonnement, Stripe fakturerer nu? Kun TimeWren
 * Cloud bruger Stripe. TimeTrack skiftede til Alunta, så et gammelt Stripe-id
 * dér må ikke blokere køb i appen (#1497).
 */
export async function isStripeBilled(
  db: Db,
  row: {
    stripeSubscriptionId: string | null;
    organizationId: string | null;
    userId: string;
  },
): Promise<boolean> {
  if (!row.stripeSubscriptionId) return false;
  if (row.organizationId) {
    const org = await db.query.organizations.findFirst({
      where: eq(organizations.id, row.organizationId),
      columns: { brand: true },
    });
    if (org?.brand === TIMEWREN_STRIPE_BRAND) return true;
  }
  const user = await db.query.users.findFirst({
    where: eq(users.id, row.userId),
    columns: { brand: true },
  });
  return user?.brand === TIMEWREN_STRIPE_BRAND;
}

/** SQL-modstykket til isStripeBilled (uden tjekket af selve id'et). */
function timewrenAccount(db: Db): SQL {
  return or(
    exists(
      db
        .select({ id: organizations.id })
        .from(organizations)
        .where(
          and(
            eq(organizations.id, subscriptions.organizationId),
            eq(organizations.brand, TIMEWREN_STRIPE_BRAND),
          ),
        ),
    ),
    exists(
      db
        .select({ id: users.id })
        .from(users)
        .where(
          and(
            eq(users.id, subscriptions.userId),
            eq(users.brand, TIMEWREN_STRIPE_BRAND),
          ),
        ),
    ),
  ) as SQL;
}

export async function findRowByAppleOriginalTransactionId(
  db: Db,
  originalTransactionId: string,
) {
  return (
    (await db.query.subscriptions.findFirst({
      where: eq(
        subscriptions.storeOriginalTransactionId,
        originalTransactionId,
      ),
    })) ?? null
  );
}

export async function findRowByGooglePurchaseToken(
  db: Db,
  purchaseToken: string,
) {
  return (
    (await db.query.subscriptions.findFirst({
      where: eq(subscriptions.storePurchaseToken, purchaseToken),
    })) ?? null
  );
}

export type ApplyOutcome = "applied" | "stale" | "past_period";

const ENDED_STATES: string[] = ["expired", "revoked"];
const WEB_LIVE_STATUSES = ["active", "trialing", "past_due"];

/** Null-sikker lighed: rækkens købs-id skal stadig være det, vi læste. */
function unchanged(
  column:
    | typeof subscriptions.storeOriginalTransactionId
    | typeof subscriptions.storePurchaseToken,
  value: string | null,
): SQL {
  return value === null ? isNull(column) : eq(column, value);
}

/**
 * Er butikkens periode på rækken tom, ældre end `period` eller (`orSame`) den
 * samme? SQL-modstykket til comparePeriods.
 */
function storePeriodBefore(period: Date, orSame: boolean) {
  const column = subscriptions.storePeriodStart;
  const ms = period.getTime();
  return or(
    isNull(column),
    orSame
      ? lt(column, new Date(ms + SAME_PERIOD_MS))
      : lte(column, new Date(ms - SAME_PERIOD_MS)),
  );
}

/**
 * Er Apples besked nyere end det, rækken har nu: en nyere periode, eller den
 * samme meldt senere (eller samtidig)?
 */
export function isNewerThanRow(row: SubscriptionRow, snap: StoreSnapshot) {
  if (
    snap.provider !== "apple" ||
    !snap.periodStart ||
    row.storeOriginalTransactionId !== snap.originalTransactionId
  )
    return false;
  const held = periodToBeat(
    row,
    rowStatusForStoreState(snap.storeState) === "active",
  );
  const ahead = held ? comparePeriods(snap.periodStart, held) : 0;
  return (
    ahead > 0 ||
    (ahead === 0 &&
      (!row.storeLastEventAt || row.storeLastEventAt <= snap.eventAt))
  );
}

/**
 * Skriv en butikssnapshot på rækken.
 *
 * - Atomisk mod forsinkede events: en snapshot ældre end rækkens
 *   storeLastEventAt skrives ikke, medmindre det er et andet køb end det
 *   rækken kender (`force`), eller en nyere periode af det samme Apple-køb.
 * - Optimistisk samtidighed: skrivningen kræver, at rækkens købs-id stadig er
 *   det, der blev læst — ellers har en samtidig notifikation (fx Googles nye
 *   token ved et plan-skift) allerede overtaget rækken, og den vinder.
 * - En Apple-transaktion for en tidligere periode (fx refundering af sidste
 *   års fornyelse) ændrer ikke den aktuelle periode.
 * - `storeColumnsOnly`: rækken ejes ikke længere af butikken (web/admin har
 *   overtaget den) — kun butikkens egne kolonner opdateres, aldrig status,
 *   plan eller pladser. Har ingen webplan afløst butikkens periode, er rækkens
 *   periode stadig butikkens og følger med.
 */
export async function applyStoreSnapshot(
  db: Db,
  row: SubscriptionRow,
  snap: StoreSnapshot,
  opts: {
    force?: boolean;
    now?: Date;
    /** Knyt rækken til organisationen, hvis den ikke har nogen. */
    organizationId?: string | null;
    storeColumnsOnly?: boolean;
    /**
     * Skriv kun, hvis rækken stadig ikke har et løbende web-abonnement
     * (Alunta kan have overtaget den, siden den blev læst).
     */
    requireNoActiveWeb?: boolean;
  } = {},
): Promise<{ row: SubscriptionRow; applied: boolean; outcome: ApplyOutcome }> {
  const now = opts.now ?? new Date();
  const isApple = snap.provider === "apple";

  const webPeriod = hasWebPeriod(row);
  const status = rowStatusForStoreState(snap.storeState);
  const live = status === "active";
  const held = periodToBeat(row, live);
  // Kun Apples egen besked nævner perioden og kommer uden om `force`.
  const period =
    !opts.force &&
    isApple &&
    row.storeOriginalTransactionId === snap.originalTransactionId
      ? snap.periodStart
      : undefined;
  const ahead = period && held ? comparePeriods(period, held) : 0;
  if (ahead < 0) return { row, applied: false, outcome: "past_period" };
  // En nyere periode afgøres ikke af tidsstemplet: den gamle periodes udløb
  // eller refundering kan være meldt senere.
  const force = opts.force || ahead > 0;
  // Rækkens periode er butikkens egen og skal følge den.
  const movesPeriod =
    !!opts.storeColumnsOnly && !webPeriod && !!snap.periodStart;

  const cancelAtPeriodEnd =
    snap.autoRenew === null ? undefined : live && !snap.autoRenew;
  const willCancel = !live || (cancelAtPeriodEnd ?? row.cancelAtPeriodEnd);

  // Et snapshot uden kendt app (RevenueCat) må ikke slette pakken for det
  // samme køb; et andet køb må aldrig arve den.
  const storePackageName = isApple
    ? null
    : (snap.packageName ??
      (row.storePurchaseToken === snap.purchaseToken ? undefined : null));

  const storeColumns = {
    storeProductId: snap.productId,
    storePackageName,
    storeEnvironment: snap.environment,
    storeStatus: snap.storeState,
    storeLastEventAt: snap.eventAt,
    storePeriodStart: snap.periodStart,
    updatedAt: now,
  };
  const values = opts.storeColumnsOnly
    ? {
        ...storeColumns,
        // Tomt, når butikkens periode er ukendt: rækkens periode er
        // webplanens, også når den er opsagt (hasWebPeriod). Et nyt
        // butikskøb på rækken sætter det igen.
        storeProductId:
          webPeriod && !(snap.periodStart ?? row.storePeriodStart)
            ? null
            : snap.productId,
        // Kun en ophørt tilstand: en "billing_retry"/"paused" ville gøre en
        // web-ejet række butiksejet igen (isStoreManaged).
        storeStatus: ENDED_STATES.includes(snap.storeState)
          ? snap.storeState
          : undefined,
        ...(movesPeriod
          ? {
              currentPeriodStart: snap.periodStart,
              currentPeriodEnd: snap.periodEnd,
            }
          : {}),
      }
    : {
        ...storeColumns,
        // Googles egne beskeder nævner ikke perioden: så er den ukendt.
        storePeriodStart: snap.periodStart ?? null,
        storeProvider: snap.provider,
        // Ét købs-id ad gangen: skifter brugeren butik, slippes det gamle
        // id, så den gamle butiks notifikationer ikke længere rammer rækken.
        storeOriginalTransactionId: snap.originalTransactionId ?? null,
        // RevenueCat har intet token: null, så et erstattet købs token ryger.
        storePurchaseToken: isApple ? null : (snap.purchaseToken ?? null),
        ...(opts.organizationId && !row.organizationId
          ? { organizationId: opts.organizationId }
          : {}),
        status,
        planTier: snap.planTier,
        billingCycle: snap.cycle,
        seatCount: 1,
        maxSeats: maxSeatsForTier(snap.planTier),
        isTrial: false,
        currentPeriodStart: snap.periodStart,
        currentPeriodEnd: snap.periodEnd,
        cancelAtPeriodEnd: live ? cancelAtPeriodEnd : false,
        canceledAt: willCancel ? (row.canceledAt ?? now) : null,
        pastDueSince: null,
      };

  const [updated] = await db
    .update(subscriptions)
    .set(values)
    .where(
      and(
        eq(subscriptions.id, row.id),
        unchanged(
          subscriptions.storeOriginalTransactionId,
          row.storeOriginalTransactionId,
        ),
        unchanged(subscriptions.storePurchaseToken, row.storePurchaseToken),
        opts.requireNoActiveWeb
          ? or(
              and(
                isNull(subscriptions.aluntaSubscriptionId),
                or(
                  isNull(subscriptions.stripeSubscriptionId),
                  not(timewrenAccount(db)),
                ),
              ),
              and(
                eq(subscriptions.storeProvider, snap.provider),
                notInArray(subscriptions.storeStatus, ENDED_STATES),
              ),
              notInArray(subscriptions.status, WEB_LIVE_STATUSES),
            )
          : undefined,
        // En webplan kan have overtaget rækken, siden den blev læst.
        movesPeriod ? eq(subscriptions.status, "canceled") : undefined,
        // Rækkefølgen skal stadig passe: en samtidig besked (fx fornyelsen
        // eller refunderingen af perioden) kan være gemt, siden rækken blev
        // læst.
        period ? storePeriodBefore(period, ahead === 0) : undefined,
        // Rækkens periode var butikkens egen. Er butikkens nu slut, og har
        // rækken en løbende plan, har en webplan overtaget den.
        period && !webPeriod
          ? or(
              eq(subscriptions.status, "canceled"),
              notInArray(subscriptions.storeStatus, ENDED_STATES),
            )
          : undefined,
        force
          ? undefined
          : or(
              isNull(subscriptions.storeLastEventAt),
              lte(subscriptions.storeLastEventAt, snap.eventAt),
            ),
      ),
    )
    .returning();

  if (updated) return { row: updated, applied: true, outcome: "applied" };
  const current = await db.query.subscriptions.findFirst({
    where: eq(subscriptions.id, row.id),
  });
  return { row: current ?? row, applied: false, outcome: "stale" };
}

/** Er notifikationen allerede behandlet? (gen-levering fra Apple/Pub/Sub) */
export async function storeEventSeen(
  db: Db,
  provider: "apple" | "google",
  eventId: string,
): Promise<boolean> {
  const existing = await db.query.storeBillingEvents.findFirst({
    where: and(
      eq(storeBillingEvents.provider, provider),
      eq(storeBillingEvents.eventId, eventId),
    ),
    columns: { id: true },
  });
  return !!existing;
}

/**
 * Registrér en behandlet notifikation. Skrives EFTER behandlingen, så en
 * fejl midtvejs ikke blokerer gen-leveringen; samtidige dubletter er ufarlige,
 * fordi selve skrivningen er idempotent (seneste tilstand vinder).
 */
export async function recordStoreEvent(
  db: Db,
  values: {
    /** `revenuecat`: en overførsel, der ikke nævner butikken. */
    provider: "apple" | "google" | "revenuecat";
    eventId: string;
    notificationType: string | null;
    subscriptionId: string | null;
    outcome: string;
  },
) {
  await db
    .insert(storeBillingEvents)
    .values(values)
    .onConflictDoNothing({
      target: [storeBillingEvents.provider, storeBillingEvents.eventId],
    });
}
