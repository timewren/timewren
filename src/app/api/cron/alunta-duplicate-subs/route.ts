import {
  and,
  count,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
} from "drizzle-orm";
import { deletedUserEmail } from "@/lib/account-deletion";
import { AluntaApiError, alunta, isAluntaUpstreamError } from "@/lib/alunta";
import {
  hasEnded,
  runsUntil,
  runsWithoutEnd,
} from "@/lib/billing/alunta-ending";
import { isAluntaEnabled } from "@/lib/billing/billing-enabled";
import {
  findDuplicateSubscriptions,
  formatDuplicateReason,
} from "@/lib/billing/duplicate-subscriptions";
import {
  countOrphanSeats,
  NOT_MEASURED,
  ORPHAN_SEATS_NOT_MEASURED,
  seatOwnerIds,
} from "@/lib/billing/orphan-seats";
import { TIMEWREN_STRIPE_BRAND } from "@/lib/billing/timewren-stripe";
import { withCronLogging } from "@/lib/cron/log-cron-run";
import { db } from "@/lib/db";
import {
  cronJobLogs,
  organizations,
  subscriptions,
  users,
} from "@/lib/db/schema";
import { notifyAdmin } from "@/lib/notifications/admin";
import { notStoreManaged } from "@/lib/store-billing/persist";
import { storeProviderLabel } from "@/lib/store-billing/products";
import { isStoreManaged } from "@/lib/store-billing/state";
import { captureRouteError } from "@/lib/utils/sentry";

// Dobbelt-abonnement-reconciliation (kunde B-incident 1/9-2026): en
// kunde havde to løbende Alunta-abonnementer på samme customer.uuid — vores
// linkede og et fremmed uden external_customer_id — og blev faktureret
// dobbelt i to måneder uden at nogen opdagede det. Webhook-fallbacken fanger
// nye tilfælde; denne cron er sikkerhedsnettet der dagligt afstemmer ALLE
// live rækker mod Alunta. Kun alarm — aldrig auto-annullering.
// Schedule: dagligt 06:40 (cron-sidecar).

const JOB_NAME = "alunta-duplicate-subs";

/**
 * Fejlede forrige afsluttede kørsel også, fordi Alunta svarede 5xx/429 eller
 * ikke svarede? Én dags
 * udfald hos Alunta er ikke en fejl hos os (fejlspor 53); to i træk er det
 * værd at se på, så så sendes fejlen videre til Sentry.
 */
async function previousRunHadUpstreamError(): Promise<boolean> {
  const prev = await db.query.cronJobLogs.findFirst({
    where: and(
      eq(cronJobLogs.jobName, JOB_NAME),
      ne(cronJobLogs.status, "running"),
    ),
    orderBy: desc(cronJobLogs.startedAt),
    columns: { metadata: true, errorMessage: true },
  });
  if (!prev) return false;
  const meta = prev.metadata as { upstreamError?: unknown } | null;
  return (
    typeof meta?.upstreamError === "number" ||
    typeof meta?.upstreamError === "string" ||
    UPSTREAM_ERROR_MESSAGE.test(prev.errorMessage ?? "")
  );
}

// Fejlbeskeder fra en eskaleret upstream-kørsel (withCronLogging gemmer kun
// beskeden, ikke metadata).
const UPSTREAM_ERROR_MESSAGE = /^Alunta (API (5\d\d|429)|svarede ikke)/;

/** Lokale statusser der betyder at kunden forventes at have præcis ét live abo. */
const LOCAL_LIVE_STATUSES = ["active", "trialing", "past_due"];

/**
 * Tæller rækker, hvis adgang ikke følger Aluntas slutdato for et opsagt
 * abonnement. Kun tal: hverken rækker eller kunder røres.
 */
function countCancellationDrift(
  rows: {
    aluntaSubscriptionId: string | null;
    status: string;
    cancelAtPeriodEnd: boolean | null;
    currentPeriodEnd: Date | null;
  }[],
  aluntaSubs: Awaited<ReturnType<typeof alunta.subscriptions.listAll>>,
) {
  const byUuid = new Map(aluntaSubs.map((s) => [s.uuid, s]));
  const drift = {
    closedEarly: 0,
    pastDueWhileEnding: 0,
    endedStillOpen: 0,
    staleCancelFlag: 0,
  };
  for (const row of rows) {
    const remote = byUuid.get(row.aluntaSubscriptionId ?? "");
    if (!remote) {
      // Slettet hos Alunta efter periodens udløb
      if (
        row.cancelAtPeriodEnd &&
        LOCAL_LIVE_STATUSES.includes(row.status) &&
        row.currentPeriodEnd &&
        row.currentPeriodEnd < new Date()
      ) {
        drift.endedStillOpen++;
      }
      continue;
    }
    if (row.cancelAtPeriodEnd && runsWithoutEnd(remote)) {
      drift.staleCancelFlag++;
    }
    if (runsUntil(remote)) {
      if (row.status === "canceled") drift.closedEarly++;
      if (row.status === "past_due") drift.pastDueWhileEnding++;
    } else if (
      row.cancelAtPeriodEnd &&
      LOCAL_LIVE_STATUSES.includes(row.status) &&
      hasEnded(remote)
    ) {
      drift.endedStillOpen++;
    }
  }
  return drift;
}

/**
 * Hvilke af id'erne findes stadig hos os? Organisationen slettes altid helt,
 * men en slettet bruger kan blive stående anonymiseret.
 */
async function existingOwners(ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const [orgRows, userRows] = await Promise.all([
    db.query.organizations.findMany({
      where: inArray(organizations.id, ids),
      columns: { id: true },
    }),
    db.query.users.findMany({
      where: inArray(users.id, ids),
      columns: { id: true, email: true },
    }),
  ]);
  return new Set([
    ...orgRows.map((o) => o.id),
    ...userRows
      .filter((u) => u.email !== deletedUserEmail(u.id))
      .map((u) => u.id),
  ]);
}

/**
 * TimeTrack-rækker med et Stripe-id og uden Alunta-abonnement eller butik, der
 * står som løbende. TimeTrack faktureres hos Alunta, så Stripe kan stadig
 * opkræve et glemt abonnement her. Forventet: 0. Kun et tal.
 */
async function countStripeOnlyTimetrackRows(): Promise<number> {
  const [row] = await db
    .select({ total: count() })
    .from(subscriptions)
    .innerJoin(users, eq(users.id, subscriptions.userId))
    .leftJoin(organizations, eq(organizations.id, subscriptions.organizationId))
    .where(
      and(
        isNotNull(subscriptions.stripeSubscriptionId),
        isNull(subscriptions.aluntaSubscriptionId),
        inArray(subscriptions.status, LOCAL_LIVE_STATUSES),
        notStoreManaged(),
        // Samme regel som isStripeBilled: TimeWren faktureres af Stripe.
        ne(users.brand, TIMEWREN_STRIPE_BRAND),
        or(
          isNull(organizations.id),
          ne(organizations.brand, TIMEWREN_STRIPE_BRAND),
        ),
      ),
    );
  return row?.total ?? 0;
}

export const GET = withCronLogging(JOB_NAME, async (_request) => {
  // Uden Alunta-nøgle (selvhost, Stripe- eller butiksbetaling) kaldes Alunta
  // aldrig.
  if (!isAluntaEnabled()) {
    return {
      itemsProcessed: 0,
      itemsSucceeded: 0,
      itemsFailed: 0,
      metadata: { skipped: "alunta-disabled", duplicates: [] },
    };
  }

  const stripeOnlyTimetrackRows = await countStripeOnlyTimetrackRows();
  const aluntaRows = await db.query.subscriptions.findMany({
    where: or(
      isNotNull(subscriptions.aluntaCustomerId),
      isNotNull(subscriptions.aluntaSubscriptionId),
    ),
    columns: {
      id: true,
      userId: true,
      organizationId: true,
      aluntaCustomerId: true,
      aluntaSubscriptionId: true,
      status: true,
      cancelAtPeriodEnd: true,
      currentPeriodEnd: true,
      storeProvider: true,
      storeStatus: true,
    },
  });
  const rows = aluntaRows.filter((r) => r.aluntaCustomerId);
  // Butiksrækker tæller også i billing retry (status canceled): butikken
  // forsøger stadig at trække betalingen.
  const live = rows.filter(
    (r) => LOCAL_LIVE_STATUSES.includes(r.status) || isStoreManaged(r),
  );

  const linked = rows.filter(
    (r) => r.aluntaSubscriptionId && !isStoreManaged(r),
  );

  // ÉT samlet, fuldt pagineret kald: Alunta ignorerer tilsyneladende
  // `?customer_id=` og returnerer alle abonnementer alligevel, så N kald pr.
  // kunde ville bare være N kopier af samme liste. Filtreres klient-side.
  let aluntaSubs: Awaited<ReturnType<typeof alunta.subscriptions.listAll>>;
  try {
    aluntaSubs = await alunta.subscriptions.listAll();
  } catch (err) {
    // aluntaFetch har allerede prøvet igen. Står Alunta stadig af, springes
    // dagens afstemning over som "partial" (synlig i cron-monitoringen);
    // næste kørsel er i morgen.
    if (!isAluntaUpstreamError(err)) throw err;
    if (await previousRunHadUpstreamError()) {
      // En netværksfejl har ingen "Alunta API"-besked; markér den, så næste
      // kørsel også genkender udfaldet.
      if (err instanceof AluntaApiError) throw err;
      throw new Error(`Alunta svarede ikke: ${err.name}: ${err.message}`, {
        cause: err,
      });
    }
    // HTTP-status, eller fejlnavnet (fx TimeoutError) når Alunta ikke svarede.
    const upstreamError = err instanceof AluntaApiError ? err.status : err.name;
    console.warn(
      `[Alunta Duplicate Subs] Alunta svarede ${upstreamError}; afstemningen springes over til næste kørsel`,
    );
    return {
      itemsProcessed: live.length,
      itemsSucceeded: 0,
      itemsFailed: live.length,
      metadata: {
        upstreamError,
        ...ORPHAN_SEATS_NOT_MEASURED,
        stripeOnlyTimetrackRows,
        duplicates: [],
      },
    };
  }

  const cancellationDrift = countCancellationDrift(linked, aluntaSubs);
  if (cancellationDrift.endedStillOpen > 0) {
    // subscription.ended nåede ikke frem, så adgangen står åben.
    await notifyAdmin("seat_drift", {
      reason: `${cancellationDrift.endedStillOpen} opsagte abonnementer er sluttet hos Alunta, men har stadig adgang. Tjek subscription.ended i admin/webhooks.`,
    });
  }

  const orphanSeats = countOrphanSeats(aluntaSubs, {
    rows: aluntaRows,
    existingOwnerIds: await existingOwners(seatOwnerIds(aluntaSubs)),
  });
  const { seatsWithoutPlan, seatsOfDeletedAccounts } = orphanSeats;
  if (
    seatsOfDeletedAccounts !== NOT_MEASURED &&
    seatsOfDeletedAccounts.subscriptions > 0
  ) {
    await notifyAdmin("seat_drift", {
      reason: `${seatsOfDeletedAccounts.subscriptions} pladsabonnementer løber stadig hos Alunta for ${seatsOfDeletedAccounts.customers} kunder, hvis konto ikke længere findes hos os. Intet er ændret. Tjek dem i Alunta.`,
    });
  }
  if (seatsWithoutPlan !== NOT_MEASURED && seatsWithoutPlan.subscriptions > 0) {
    await notifyAdmin("seat_drift", {
      reason: `${seatsWithoutPlan.subscriptions} pladsabonnementer hos ${seatsWithoutPlan.customers} kunder løber stadig hos Alunta, selv om kundens hovedabonnement er opsagt eller sluttet. Intet er ændret. Tjek dem i Alunta.`,
    });
  }

  const findings = findDuplicateSubscriptions(
    live.map((r) => ({
      id: r.id,
      userId: r.userId,
      organizationId: r.organizationId,
      aluntaCustomerId: r.aluntaCustomerId as string,
      aluntaSubscriptionId: r.aluntaSubscriptionId,
      storeManaged: isStoreManaged(r),
    })),
    aluntaSubs,
  );

  const userIds = [...new Set(findings.map((f) => f.row.userId))];
  const userRows =
    userIds.length > 0
      ? await db.query.users.findMany({
          where: inArray(users.id, userIds),
          columns: { id: true, name: true, email: true },
        })
      : [];
  const userById = new Map(userRows.map((u) => [u.id, u]));

  for (const finding of findings) {
    const user = userById.get(finding.row.userId);
    const reason = formatDuplicateReason({
      source: "Cron alunta-duplicate-subs",
      customerUuid: finding.customerUuid,
      linkedSubUuid: finding.linkedSubUuid,
      foreignSubUuids: finding.foreignSubUuids,
      storeLabel: finding.row.storeManaged
        ? storeProviderLabel(
            live.find((r) => r.id === finding.row.id)?.storeProvider,
          )
        : undefined,
    });
    console.error(`[Alunta Duplicate Subs] ${reason}`);
    captureRouteError(new Error(reason), {
      route: "/api/cron/alunta-duplicate-subs",
      type: "cron",
      extra: {
        subscriptionRowId: finding.row.id,
        organizationId: finding.row.organizationId,
        liveSubUuids: finding.liveSubUuids,
      },
    });
    await notifyAdmin("subscription_duplicate", {
      userName: user?.name ?? undefined,
      userEmail: user?.email,
      userId: finding.row.userId,
      reason,
    });
  }

  return {
    itemsProcessed: live.length,
    itemsSucceeded: live.length - findings.length,
    itemsFailed: findings.length,
    metadata: {
      aluntaSubsFetched: aluntaSubs.length,
      skippedInactive: rows.length - live.length,
      cancellationDrift,
      ...orphanSeats,
      stripeOnlyTimetrackRows,
      duplicates: findings.map((f) => ({
        subscriptionRowId: f.row.id,
        organizationId: f.row.organizationId,
        customerUuid: f.customerUuid,
        linkedSubUuid: f.linkedSubUuid,
        liveSubUuids: f.liveSubUuids,
      })),
    },
  };
});
