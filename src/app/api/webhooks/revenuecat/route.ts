import { timingSafeEqual } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { accountBrand } from "@/lib/auth/account-brand";
import { BRAND_KEYS } from "@/lib/brands/registry";
import { db } from "@/lib/db";
import { members, subscriptions, users } from "@/lib/db/schema";
import {
  applyStoreSnapshot,
  recordStoreEvent,
  storeEventSeen,
} from "@/lib/store-billing/persist";
import {
  revenueConfig,
  revenueEvent,
  revenueSnapshot,
} from "@/lib/store-billing/revenuecat";
import {
  ensureOwnRow,
  isStoreBillingEnabled,
  purchaseEligibility,
} from "@/lib/store-billing/service";
import {
  hasActiveWebSubscription,
  isStoreManaged,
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
      "TRANSFER",
      "SUBSCRIBER_ALIAS",
      "PRODUCT_CHANGE",
      "VIRTUAL_CURRENCY_TRANSACTION",
      "INVOICE_ISSUANCE",
    ].includes(body?.event?.type)
  )
    return ok();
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
    if (!snap) return ok();
    const userId = e.app_user_id;
    const eventId = `rc:${e.id}`;
    await db.transaction(async (tx) => {
      const client = tx as unknown as typeof db;
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${`rc:${userId}`}))`,
      );
      if (await storeEventSeen(client, snap.provider, eventId)) return;
      const record = (outcome: string, subscriptionId: string | null = null) =>
        recordStoreEvent(client, {
          provider: snap.provider,
          eventId,
          notificationType: e.type,
          subscriptionId,
          outcome,
        });
      const user = await tx.query.users.findFirst({
        where: eq(users.id, userId),
        columns: { id: true },
      });
      if (!user || (await accountBrand(client, userId)) !== brand)
        return record("unknown_account");
      const [own] = await tx
        .select()
        .from(subscriptions)
        .where(eq(subscriptions.userId, userId))
        .for("update");
      if (own && hasActiveWebSubscription(own))
        return record("web_subscription", own.id);
      if (own?.storeLastEventAt && own.storeLastEventAt >= snap.eventAt)
        return record("stale", own.id);
      const same =
        own?.storeProvider === snap.provider &&
        (own.storeOriginalTransactionId === snap.originalTransactionId ||
          (snap.provider === "google" &&
            !own.storeOriginalTransactionId &&
            !!own.storePurchaseToken));
      // A replacement in Play can start a new order chain. Never carry the
      // previous token over to it or let a late expiry cancel the new chain.
      const playReplacement =
        own?.storeProvider === "google" &&
        snap.provider === "google" &&
        e.type === "INITIAL_PURCHASE" &&
        snap.storeState === "active" &&
        own.storeEnvironment === snap.environment &&
        own.currentPeriodStart &&
        snap.periodStart &&
        snap.periodStart > own.currentPeriodStart;
      if (own && isStoreManaged(own) && !same && !playReplacement)
        return record("different_purchase", own.id);
      if (
        !same &&
        snap.storeState !== "active" &&
        snap.storeState !== "grace_period"
      )
        return record("unbound");
      if (
        same &&
        own &&
        (own.storeEnvironment !== snap.environment ||
          (own.currentPeriodStart &&
            snap.periodStart &&
            own.currentPeriodStart > snap.periodStart))
      )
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
      const row = own ?? (await ensureOwnRow(client, userId, orgId, now));
      if (same && row.storePurchaseToken)
        snap.purchaseToken = row.storePurchaseToken;
      const result = await applyStoreSnapshot(client, row, snap, {
        organizationId: orgId,
        requireNoActiveWeb: true,
        now,
      });
      await record(result.outcome, row.id);
    });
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
