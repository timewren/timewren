import { timingSafeEqual } from "node:crypto";
import { and, desc, eq, inArray, isNotNull } from "drizzle-orm";
import { accountBrand } from "@/lib/auth/account-brand";
import { BRAND_KEYS, type BrandKey } from "@/lib/brands/registry";
import { db } from "@/lib/db";
import { members, subscriptions, users } from "@/lib/db/schema";
import {
  applyStoreSnapshot,
  isStripeBilled,
  recordStoreEvent,
  storeEventSeen,
} from "@/lib/store-billing/persist";
import {
  lockPurchase,
  releasePurchase,
  resolveHeldPurchase,
} from "@/lib/store-billing/purchase-owner";
import {
  revenueConfig,
  revenueEvent,
  revenueSnapshot,
  revenueTransfer,
} from "@/lib/store-billing/revenuecat";
import {
  ensureOwnRow,
  isStoreBillingEnabled,
  purchaseEligibility,
} from "@/lib/store-billing/service";
import {
  comparePeriods,
  hasActiveWebSubscription,
  hasWebPeriod,
  isStoreManaged,
  periodToBeat,
  rowStatusForStoreState,
  storePeriodOf,
} from "@/lib/store-billing/state";
import { captureRouteError, captureUnexpectedError } from "@/lib/utils/sentry";

const ROUTE = "/api/webhooks/revenuecat";

/**
 * Hændelsestype og butik til fejlsporingen. Kun RevenueCats faste koder i
 * store bogstaver slipper igennem; resten af hændelsen (bruger-id, købs-id,
 * beløb) sendes aldrig.
 */
function eventContext(event: unknown) {
  const { type, store } = (event ?? {}) as { type?: unknown; store?: unknown };
  const code = (value: unknown) =>
    typeof value === "string" && /^[A-Z_]{1,40}$/.test(value)
      ? value
      : "unknown";
  return { eventType: code(type), store: code(store) };
}

/** En afvisning, der får RevenueCat til at prøve igen, skal også ses her. */
function reject(status: number, reason: string, event?: unknown) {
  captureRouteError(new Error(`RevenueCat webhook: ${reason}`), {
    route: ROUTE,
    type: "webhook",
    extra: event === undefined ? undefined : eventContext(event),
  });
  return new Response(null, { status });
}

/**
 * Udfald, der er normale for et levende køb. Alt andet betyder, at kunden har
 * betalt uden at få adgang, også en blokering, der først kommer til senere.
 */
const EXPECTED_OUTCOMES = new Set([
  "applied",
  "stale",
  "past_period",
  "unbound",
]);

/** Må aldrig ændre svaret: hændelsen er allerede behandlet og gemt. */
function alertPaidWithoutAccess(
  outcome: string,
  event: unknown,
  brand: BrandKey,
) {
  try {
    captureRouteError(
      new Error(
        `RevenueCat webhook: paid purchase without access (${outcome})`,
      ),
      {
        route: ROUTE,
        type: "webhook",
        extra: { outcome, ...eventContext(event), brand },
        fingerprint: ["revenuecat-paid-without-access", outcome],
      },
    );
  } catch {
    console.error(`[RevenueCat] Alarm not sent (${outcome})`);
  }
}

/**
 * RevenueCat har flyttet et køb til en anden konto. Det giver eller fjerner
 * aldrig adgang: hændelsen nævner ikke købet. Den gemmes med den gamle kontos
 * butiksrække, så forløbet kan følges.
 */
async function handleTransfer(event: unknown): Promise<Response> {
  const parsed = revenueTransfer.safeParse(event);
  if (!parsed.success) {
    const fields = parsed.error.issues.map((issue) => issue.path.join("."));
    return reject(400, `invalid event (${fields.join(", ")})`, event);
  }
  const e = parsed.data;
  if (
    e.environment === "SANDBOX" &&
    process.env.REVENUECAT_ALLOW_SANDBOX !== "1"
  )
    return new Response(null, { status: 204 });
  // Hændelsen nævner ikke altid butikken.
  const provider =
    e.store === "APP_STORE"
      ? "apple"
      : e.store === "PLAY_STORE"
        ? "google"
        : null;
  try {
    const from = await db.query.subscriptions.findFirst({
      where: and(
        inArray(subscriptions.userId, e.transferred_from ?? []),
        provider
          ? eq(subscriptions.storeProvider, provider)
          : isNotNull(subscriptions.storeProvider),
      ),
      orderBy: desc(subscriptions.storeLastEventAt),
      columns: { id: true },
    });
    await recordStoreEvent(db, {
      provider: provider ?? "revenuecat",
      eventId: `rc:${e.id}`,
      notificationType: "TRANSFER",
      subscriptionId: from?.id ?? null,
      outcome: "transfer_ignored",
    });
    return new Response(null, { status: 204 });
  } catch (error) {
    captureUnexpectedError(error, {
      route: ROUTE,
      type: "webhook",
      extra: eventContext(e),
    });
    return new Response(null, { status: 503 });
  }
}

export async function POST(request: Request) {
  const header = Buffer.from(request.headers.get("authorization") ?? "");
  const brand = BRAND_KEYS.find((key) => {
    const config = revenueConfig(key);
    if (!config) return false;
    const expected = Buffer.from(`Bearer ${config.secret}`);
    return (
      expected.length === header.length && timingSafeEqual(header, expected)
    );
  });
  if (!brand) return new Response(null, { status: 401 });
  const config = revenueConfig(brand);
  if (!config || !isStoreBillingEnabled())
    return reject(503, "store billing is disabled");
  const body = await request.json().catch(() => null);
  const ok = () => new Response(null, { status: 204 });
  if (
    [
      "TEST",
      "SUBSCRIBER_ALIAS",
      "PRODUCT_CHANGE",
      "VIRTUAL_CURRENCY_TRANSACTION",
      "INVOICE_ISSUANCE",
    ].includes(body?.event?.type)
  )
    return ok();
  if (body?.event?.type === "TRANSFER") return handleTransfer(body.event);
  const parsed = revenueEvent.safeParse(body?.event);
  if (!parsed.success) {
    // Kun feltnavnene, aldrig værdierne.
    const fields = parsed.error.issues.map((issue) => issue.path.join("."));
    return reject(400, `invalid event (${fields.join(", ")})`, body?.event);
  }
  const e = parsed.data;
  if (e.app_id !== (e.store === "APP_STORE" ? config.ios : config.android))
    return reject(403, "unknown app id", e);
  if (
    e.environment === "SANDBOX" &&
    process.env.REVENUECAT_ALLOW_SANDBOX !== "1"
  )
    return ok();
  try {
    const now = new Date();
    const snap = revenueSnapshot(e, brand, now.getTime());
    if (!snap?.originalTransactionId) return ok();
    const transactionId = snap.originalTransactionId;
    const periodStart = new Date(e.purchased_at_ms);
    const userId = e.app_user_id;
    const eventId = `rc:${e.id}`;
    // Udfaldet, eller undefined når hændelsen allerede er behandlet.
    const outcome = await db.transaction(async (tx) => {
      const client = tx as unknown as typeof db;
      const { own, holder } = await lockPurchase(client, userId, transactionId);
      if (await storeEventSeen(client, snap.provider, eventId)) return;
      const record = async (
        outcome: string,
        subscriptionId: string | null = null,
      ) => {
        await recordStoreEvent(client, {
          provider: snap.provider,
          eventId,
          notificationType: e.type,
          subscriptionId,
          outcome,
        });
        return outcome;
      };
      if (holder) {
        const outcome = await resolveHeldPurchase(
          client,
          holder,
          { ...snap, periodStart },
          e.type,
          brand,
          now,
        );
        if (outcome) return record(outcome, holder.id);
      }
      const user = await tx.query.users.findFirst({
        where: eq(users.id, userId),
        columns: { id: true },
      });
      if (!user || (await accountBrand(client, userId)) !== brand)
        return record("unknown_account");
      // A replacement in Play can start a new order chain. Never carry the
      // previous token over to it or let a late expiry cancel the new chain.
      const playReplacement =
        own?.storeProvider === "google" &&
        snap.provider === "google" &&
        e.type === "INITIAL_PURCHASE" &&
        snap.storeState === "active" &&
        own.storeEnvironment === snap.environment &&
        // Legacy rows (RTDN) have no order id and often no period start.
        (own.currentPeriodStart
          ? periodStart > own.currentPeriodStart
          : !own.storeOriginalTransactionId);
      const same =
        !holder &&
        own?.storeProvider === snap.provider &&
        (own.storeOriginalTransactionId === transactionId ||
          (snap.provider === "google" &&
            !own.storeOriginalTransactionId &&
            !!own.storePurchaseToken &&
            !playReplacement));
      const live = rowStatusForStoreState(snap.storeState) === "active";
      // Webplanen røres ikke, men er en periode af kontoens eget køb slut, skal
      // det huskes: planen kan være opsagt, når købsbeskeden kommer.
      if (
        own &&
        (live || !same) &&
        hasActiveWebSubscription(own, await isStripeBilled(client, own))
      )
        return record("web_subscription", own.id);
      const held = own && periodToBeat(own, live);
      // Tidsstempler ordner kun hændelser om samme periode: et udløb kan være
      // meldt senere end det nye køb, og et andet køb har sin egen rækkefølge.
      if (
        same &&
        own?.storeLastEventAt &&
        own.storeLastEventAt >= snap.eventAt &&
        !(held && comparePeriods(periodStart, held) > 0)
      )
        return record("stale", own.id);
      if (own && isStoreManaged(own) && !same && !playReplacement)
        return record("different_purchase", own.id);
      if (!same && !live) return record("unbound");
      if (same && own && own.storeEnvironment !== snap.environment)
        return record("other_environment", own.id);
      if (same && held && comparePeriods(periodStart, held) < 0)
        return record("past_period", own.id);
      let orgId = own?.organizationId;
      if (!same) {
        if (!orgId) {
          const memberships = await tx.query.members.findMany({
            where: eq(members.userId, userId),
            columns: { organizationId: true },
            limit: 2,
          });
          if (memberships.length > 1) return record("ambiguous_org");
          orgId = memberships[0]?.organizationId;
        }
        const { block } = await purchaseEligibility(client, orgId, userId);
        if (block) return record(block.reason);
      }
      if (holder) {
        await releasePurchase(client, holder, now);
        // Flytter samme periode med, følger butikkens seneste besked også med:
        // tidspunktet, så en forsinket, ældre besked ikke afslutter den, og det,
        // den sagde om opsigelse, betalingsfrist og periodens slutning.
        const holderPeriod = storePeriodOf(holder);
        if (
          holderPeriod &&
          comparePeriods(periodStart, holderPeriod) === 0 &&
          holder.storeLastEventAt &&
          holder.storeLastEventAt > snap.eventAt
        ) {
          snap.eventAt = holder.storeLastEventAt;
          snap.autoRenew = !holder.cancelAtPeriodEnd;
          snap.periodEnd = holder.currentPeriodEnd ?? snap.periodEnd;
          if (holder.storeStatus === "grace_period")
            snap.storeState = "grace_period";
        }
      }
      const row = own ?? (await ensureOwnRow(client, userId, orgId, now));
      if (same && row.storePurchaseToken)
        snap.purchaseToken = row.storePurchaseToken;
      // En periode, der er slut, må ikke overskrive en webplan.
      const storeColumnsOnly = hasWebPeriod(row) && !live;
      const result = await applyStoreSnapshot(client, row, snap, {
        organizationId: orgId,
        requireNoActiveWeb: !storeColumnsOnly,
        storeColumnsOnly,
        // Rækkefølgen er afgjort ovenfor, mens rækken er låst.
        force: true,
        now,
      });
      // Den tidligere konto må ikke miste købet, uden at kontoen her fik det:
      // rul tilbage, og lad RevenueCat prøve igen.
      if (holder && !result.applied)
        throw new Error("RevenueCat webhook: released purchase not applied");
      return record(result.outcome, row.id);
    });
    if (
      outcome &&
      !EXPECTED_OUTCOMES.has(outcome) &&
      rowStatusForStoreState(snap.storeState) === "active"
    )
      alertPaidWithoutAccess(outcome, e, brand);
    return ok();
  } catch (error) {
    // 503 får RevenueCat til at sende hændelsen igen.
    captureUnexpectedError(error, {
      route: ROUTE,
      type: "webhook",
      extra: eventContext(e),
    });
    return new Response(null, { status: 503 });
  }
}
