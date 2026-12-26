import { and, desc, eq, sql } from "drizzle-orm";
import type Stripe from "stripe";
import { FREE_TIER_SUBSCRIPTION_FIELDS } from "@/lib/billing/plan-limits";
import type { db as DbHandle } from "@/lib/db";
import { organizations, subscriptions } from "@/lib/db/schema";
import { subscriptionSettingsUrl } from "@/lib/org-link";
import { notStoreManaged } from "@/lib/store-billing/persist";
import { isStoreManaged } from "@/lib/store-billing/state";
import { claimStoreOverlap } from "./store-overlap";
import {
  invoiceSubscriptionRef,
  isTimewrenStripeEnabled,
  readMetadata,
  subscriptionFieldsFromStripe,
  TIMEWREN_STRIPE_BRAND,
  TIMEWREN_TRIAL_DAYS,
  type TimewrenMetadata,
} from "./timewren-stripe";
import {
  claimTrialEndingNotice,
  finishTrialEndingNotice,
  type TrialEndingClaim,
  type TrialEndingNotice,
  type TrialEndingResult,
} from "./trial-ending-notice";
import { queueTrialExpiredNotice } from "./trial-expired-queue";

type Db = typeof DbHandle;

/**
 * Stripe-webhooks for TimeWren Cloud (metadata brand=timewren). Kaldes fra
 * /api/webhooks/stripe før desktop-licensens handlere, som er uændrede.
 * Idempotens står route'en for (webhook_events). Abonnementet hentes altid
 * frisk fra Stripe, så events i forkert rækkefølge ikke kan skrive en ældre
 * tilstand.
 */

export interface TimewrenWebhookDeps {
  db: Db;
  /** Database clock before reading Stripe, at full PostgreSQL precision. */
  readSyncStartedAt(): Promise<string>;
  /** Only database work runs inside this transaction. */
  withSubscriptionLock<T>(
    subscriptionId: string,
    organizationId: string,
    fn: (db: Db) => Promise<T>,
  ): Promise<T>;
  /** Kø "din prøve er slut"-mailen i abonnementets transaktion (#1290). */
  queueTrialExpired(db: Db, sub: { id: string; userId: string }): Promise<void>;
  /** Sand, når det ikke er meldt de seneste 90 dage, at begge opkræver kontoen. */
  claimStoreOverlap(subscriptionRowId: string): Promise<boolean>;
  /** Besked til admin om samme. Uden persondata; kontoen findes via linket. */
  notifyStoreOverlap(userId: string): Promise<void>;
  retrieveSubscription(id: string): Promise<Stripe.Subscription>;
  /**
   * Opsiger abonnementet straks i Stripe (organisationen er slettet). Kaster
   * ved fejl, så webhooken svarer 500, og Stripe genleverer.
   */
  cancelSubscription(id: string): Promise<void>;
  /** Frisk faktura: mailen om fejlet betaling afgøres på dens egen status. */
  retrieveInvoice(id: string): Promise<Stripe.Invoice>;
  sendPaymentFailed(args: {
    to: string;
    userName: string;
    amountDue: string;
    billingPortalUrl: string;
    userId: string;
  }): Promise<unknown>;
  sendCancellation(args: {
    to: string;
    userName: string;
    endDate: Date | null;
    idempotencyKey: string;
    userId: string;
  }): Promise<unknown>;
  /** Beløbet (cent, EUR) Stripe trækker, når prøven slutter: næste fakturas amount_due. */
  previewNextInvoiceAmount(subscriptionId: string): Promise<number>;
  /** Tag prøvens varsel i email_delivery_logs, før det sendes. */
  claimTrialEnding(
    notice: TrialEndingNotice,
    now: Date,
  ): Promise<TrialEndingClaim>;
  /** Skriv udfaldet på det krav, claimTrialEnding gav. */
  finishTrialEnding(
    claim: { id: string; claimedAt: Date },
    result: TrialEndingResult,
  ): Promise<void>;
  sendTrialEnding(args: {
    to: string;
    userName: string;
    userId: string;
    organizationId: string;
    amountCents: number;
    trialEnd: Date;
    manageUrl: string;
    idempotencyKey: string;
  }): Promise<unknown>;
  /** Brandets app-URL (https://timewren.com) til links i mails. */
  appUrl: string;
  formatAmount(cents: number): string;
  now?: () => Date;
}

export function timewrenWebhookDatabase(db: Db) {
  return {
    db,
    readSyncStartedAt: async () => {
      const [row] = await db.execute<{ startedAt: string }>(
        sql`select (clock_timestamp() at time zone 'UTC')::text as "startedAt"`,
      );
      return row.startedAt;
    },
    withSubscriptionLock: <T>(
      subscriptionId: string,
      organizationId: string,
      fn: (db: Db) => Promise<T>,
    ) =>
      db.transaction(async (tx) => {
        // Different Stripe subscriptions can target the same organization's row.
        // Keep the older per-subscription key during overlapping deployments.
        for (const key of [
          `stripe-subscription:${subscriptionId}`,
          `timewren-subscription-org:${organizationId}`,
        ]) {
          const [row] = await tx.execute<{ locked: boolean }>(
            sql`select pg_try_advisory_xact_lock(hashtext(${key})) as locked`,
          );
          if (!row?.locked) {
            throw new Error("Concurrent TimeWren subscription sync");
          }
        }
        return fn(tx as unknown as Db);
      }),
    queueTrialExpired: (tx: Db, sub: { id: string; userId: string }) =>
      queueTrialExpiredNotice(tx, sub),
    claimStoreOverlap: (rowId) => claimStoreOverlap(db, rowId),
    claimTrialEnding: (notice, now) => claimTrialEndingNotice(db, notice, now),
    finishTrialEnding: (claim, result) =>
      finishTrialEndingNotice(db, claim, result),
  } satisfies Pick<
    TimewrenWebhookDeps,
    | "db"
    | "readSyncStartedAt"
    | "withSubscriptionLock"
    | "queueTrialExpired"
    | "claimStoreOverlap"
    | "claimTrialEnding"
    | "finishTrialEnding"
  >;
}

export type TimewrenWebhookResult =
  | { outcome: "applied"; subscriptionRowId: string }
  | { outcome: "ignored"; reason: string }
  | { outcome: "rejected"; reason: string };

export const TIMEWREN_WEBHOOK_EVENTS = [
  "checkout.session.completed",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "customer.subscription.trial_will_end",
  "invoice.paid",
  "invoice.payment_failed",
] as const;

function idOf(v: string | { id: string } | null | undefined): string | null {
  if (!v) return null;
  return typeof v === "string" ? v : v.id;
}

const LIVE = new Set(["active", "trialing", "past_due"]);
/** Køberens ene abonnementsrække er taget af en anden organisation. */
const PLAN_IN_OTHER_ORG = "plan-in-other-organization";
/** Statusser, hvor Stripe stadig kan trække kortet. */
const STRIPE_BILLABLE = new Set([
  "active",
  "trialing",
  "past_due",
  "unpaid",
  "incomplete",
  "paused",
]);

/** Trækker Stripe kortet igen? Et opsagt abonnement løber bare ud. */
function chargesAgain(sub: Stripe.Subscription): boolean {
  return (
    ["active", "trialing", "past_due", "unpaid"].includes(sub.status) &&
    !sub.cancel_at_period_end &&
    !sub.cancel_at
  );
}

export async function handleTimewrenStripeEvent(
  event: Stripe.Event,
  deps: TimewrenWebhookDeps,
): Promise<TimewrenWebhookResult> {
  if (!isTimewrenStripeEnabled()) {
    return { outcome: "ignored", reason: "timewren-billing-disabled" };
  }
  switch (event.type) {
    case "checkout.session.completed": {
      const session = event.data.object as Stripe.Checkout.Session;
      const subId = idOf(session.subscription);
      if (session.mode !== "subscription" || !subId) {
        return { outcome: "ignored", reason: "not-a-subscription-checkout" };
      }
      return syncSubscription(subId, readMetadata(session.metadata), deps);
    }
    case "customer.subscription.updated": {
      const sub = event.data.object;
      const previous = { ...sub, ...event.data.previous_attributes };
      // The event still records the transition if Stripe retries after the
      // local subscription commit. The fresh subscription must still agree.
      const scheduled =
        (sub.cancel_at_period_end || sub.cancel_at) &&
        !previous.cancel_at_period_end &&
        !previous.cancel_at;
      return syncSubscription(sub.id, readMetadata(sub.metadata), deps, {
        cancellationEventId: scheduled ? event.id : undefined,
      });
    }
    case "customer.subscription.created":
    case "customer.subscription.deleted": {
      const sub = event.data.object;
      return syncSubscription(sub.id, readMetadata(sub.metadata), deps);
    }
    case "customer.subscription.trial_will_end": {
      // Stripe sender det 3 dage før prøven slutter. Kortet blev registreret
      // ved Checkout, så kunden varsles om beløb og dato, før det trækkes.
      const sub = event.data.object;
      return syncSubscription(sub.id, readMetadata(sub.metadata), deps, {
        afterApply: (applied) => notifyTrialEnding(deps, applied),
      });
    }
    case "invoice.paid":
    case "invoice.payment_failed": {
      const invoice = event.data.object as Stripe.Invoice;
      const ref = invoiceSubscriptionRef(invoice);
      if (!ref.subscriptionId) {
        return { outcome: "ignored", reason: "invoice-without-subscription" };
      }
      const notify =
        event.type === "invoice.payment_failed" &&
        // Kun ved første forsøg; Stripes genforsøg giver ikke en ny mail.
        (invoice.attempt_count ?? 1) <= 1;
      return syncSubscription(
        ref.subscriptionId,
        readMetadata(ref.metadata),
        deps,
        {
          afterApply: notify
            ? async (applied) => {
                // Afgøres på denne fakturas aktuelle status, ikke
                // abonnementets: en nyere faktura kan have gjort abonnementet
                // past_due, og en åben faktura kan findes, mens abonnementet
                // stadig er active.
                const fresh = invoice.id
                  ? await deps.retrieveInvoice(invoice.id)
                  : invoice;
                if (fresh.status === "open") {
                  await notifyPaymentFailed(
                    deps,
                    applied,
                    fresh.amount_due ?? 0,
                  );
                }
              }
            : undefined,
        },
      );
    }
    default:
      return { outcome: "ignored", reason: `unhandled:${event.type}` };
  }
}

/** Et anvendt abonnement: hvad mails efter synkroniseringen skal bruge. */
interface AppliedSubscription {
  sub: Stripe.Subscription;
  organizationId: string;
  /** Checkout-aktøren fra Stripe-metadata; kun et ønske om modtager. */
  userId: string | null;
  subscriptionRowId: string;
}

async function syncSubscription(
  subscriptionId: string,
  eventMetadata: TimewrenMetadata,
  deps: TimewrenWebhookDeps,
  {
    cancellationEventId,
    afterApply,
  }: {
    cancellationEventId?: string;
    /** Kører efter låsen, kun når abonnementet blev anvendt. */
    afterApply?: (applied: AppliedSubscription) => Promise<void>;
  } = {},
): Promise<TimewrenWebhookResult> {
  const syncStartedAt = await deps.readSyncStartedAt();
  const sub = await deps.retrieveSubscription(subscriptionId);
  const fromSub = readMetadata(sub.metadata);
  const md: TimewrenMetadata = {
    brand: fromSub.brand ?? eventMetadata.brand,
    organizationId: fromSub.organizationId ?? eventMetadata.organizationId,
    userId: fromSub.userId ?? eventMetadata.userId,
  };

  if (md.brand !== TIMEWREN_STRIPE_BRAND) {
    return { outcome: "rejected", reason: "subscription-brand-mismatch" };
  }
  if (!md.organizationId) {
    return { outcome: "rejected", reason: "missing-organization" };
  }
  const organizationId = md.organizationId;
  const { result, cancellation, storeRow } = await deps.withSubscriptionLock(
    subscriptionId,
    organizationId,
    (db) =>
      applySubscription(
        db,
        organizationId,
        md.userId,
        sub,
        deps,
        syncStartedAt,
        cancellationEventId !== undefined,
      ),
  );
  // Kunden betaler to steder. Intet opsiges selv: hvilket abonnement der skal
  // leve, er kundens valg. Fejler databasen, genleverer Stripe eventet.
  if (
    storeRow &&
    chargesAgain(sub) &&
    (await deps.claimStoreOverlap(storeRow.id))
  ) {
    await deps.notifyStoreOverlap(storeRow.userId);
  }
  // Organisationen er slettet (fx et checkout fra en anden fane, der blev
  // betalt efter sletningen, eller en opsigelse, der fejlede ved sletningen):
  // abonnementet må ikke blive ved med at trække kortet. Uden for låsen, fordi
  // kun databasearbejde kører i transaktionen.
  if (
    result.outcome === "rejected" &&
    result.reason === "organization-deleted" &&
    STRIPE_BILLABLE.has(sub.status)
  ) {
    await deps.cancelSubscription(sub.id);
  }
  // To checkouts for hver sin organisation kan være åbne samtidig, og kun den
  // første får brugerens række (checkout afviser den anden, når rækken er
  // taget). Prøven opsiges, før kortet trækkes for en plan, der ikke kan gives.
  // Et betalt abonnement røres ikke: afvisningen alarmerer, og det afgøres i
  // hånden.
  if (
    result.outcome === "rejected" &&
    result.reason === PLAN_IN_OTHER_ORG &&
    sub.status === "trialing"
  ) {
    await deps.cancelSubscription(sub.id);
  }
  if (cancellation && cancellationEventId) {
    const { user, endDate } = cancellation;
    await deps.sendCancellation({
      to: user.email,
      userName: user.name || "",
      endDate,
      userId: user.id,
      idempotencyKey: `timewren-cancellation/${cancellationEventId}`,
    });
  }
  if (afterApply && result.outcome === "applied") {
    await afterApply({
      sub,
      organizationId,
      userId: md.userId,
      subscriptionRowId: result.subscriptionRowId,
    });
  }

  return result;
}

/**
 * Varsel før prøven konverterer. Afgøres på det friske abonnement: allerede
 * betalt, opsagt til prøvens slutning eller intet at trække giver ingen mail.
 * Fejl kastes, så Stripe genleverer eventet; prøvens række i
 * email_delivery_logs og Resends idempotensnøgle forhindrer en dobbelt mail.
 */
async function notifyTrialEnding(
  deps: TimewrenWebhookDeps,
  { sub, organizationId, userId }: AppliedSubscription,
) {
  const now = deps.now?.() ?? new Date();
  const trialEnd = sub.trial_end;
  if (sub.status !== "trialing" || !trialEnd) return;
  if (trialEnd * 1000 <= now.getTime()) return;
  if (sub.cancel_at_period_end) return;
  if (sub.cancel_at && sub.cancel_at <= trialEnd) return;

  // Én mail pr. prøve, også hvis Stripe sender eventet igen (fx når
  // prøvens slutdato flyttes ind i de sidste tre dage). Kravet i
  // email_delivery_logs nedenfor afgør det; opslaget i sent_emails dækker
  // varsler, der blev sendt, før kravet fandtes, og et udfald, der ikke blev
  // skrevet. Pr. organisation og fra prøvens start: samme ejer kan have
  // prøver i flere organisationer, og hver af dem skal varsles.
  const trialStartMs = sub.trial_start
    ? sub.trial_start * 1000
    : trialEnd * 1000 - TIMEWREN_TRIAL_DAYS * DAY_MS;
  const alreadySent = await deps.db.query.sentEmails.findFirst({
    where: (e, { and, eq, gte }) =>
      and(
        eq(e.organizationId, organizationId),
        eq(e.emailType, "trial_ending"),
        gte(e.sentAt, new Date(trialStartMs)),
      ),
    columns: { id: true },
  });
  if (alreadySent) return;

  const user = await billingRecipient(deps.db, organizationId, userId);
  if (!user) return;

  const amountCents = await deps.previewNextInvoiceAmount(sub.id);
  if (amountCents <= 0) return;

  const trialKey = `${sub.id}/${sub.trial_start ?? "trial"}`;
  const claim = await deps.claimTrialEnding(
    {
      trialKey,
      subscriptionId: sub.id,
      organizationId,
      userId: user.id,
      to: user.email,
    },
    now,
  );
  if (claim.outcome === "already_sent") return;
  if (claim.outcome === "in_progress") {
    // Udfaldet er ukendt: fejler den anden afsendelse, skal dette event
    // stadig kunne sende varslet, når Stripe genleverer det.
    throw new Error("TimeWren trial notice is already being sent");
  }

  let result: unknown;
  try {
    result = await deps.sendTrialEnding({
      to: user.email,
      userName: user.name || "",
      userId: user.id,
      organizationId,
      amountCents,
      trialEnd: new Date(trialEnd * 1000),
      manageUrl: subscriptionSettingsUrl(deps.appUrl, organizationId),
      // Prøvens identitet, ikke slutdatoen: dør handleren efter afsendelsen,
      // og overtager et senere event kravet, sender Resend ikke en ny mail,
      // selv om slutdatoen er flyttet imens. Resend husker nøglen i 24
      // timer; derefter hellere to varsler end intet, før kortet trækkes.
      idempotencyKey: `timewren-trial-will-end/${trialKey}`,
    });
  } catch (error) {
    await finishTrialEnding(deps, claim, { status: "failed" });
    throw error;
  }
  await finishTrialEnding(deps, claim, sendResult(result));
}

/** Testkonti og undertrykte adresser får ingen mail (se sendTrialEndingEmail). */
function sendResult(result: unknown): TrialEndingResult {
  const sent = result as
    | { skipped?: boolean; data?: { id?: string } | null }
    | undefined;
  if (!sent || sent.skipped) return { status: "skipped" };
  return { status: "sent", messageId: sent.data?.id };
}

/**
 * En fejl her må hverken skjule afsendelsens egen fejl eller få Stripe til at
 * genlevere et event, hvis mail er sendt. Kravet bliver stående og forældes.
 */
async function finishTrialEnding(
  deps: TimewrenWebhookDeps,
  claim: { id: string; claimedAt: Date },
  result: TrialEndingResult,
) {
  await deps
    .finishTrialEnding(claim, result)
    .catch(() =>
      console.error(
        "[Stripe Webhook] Failed to record TimeWren trial notice",
        claim.id,
      ),
    );
}

const DAY_MS = 24 * 60 * 60 * 1000;

async function applySubscription(
  db: Db,
  organizationId: string,
  userId: string | null,
  sub: Stripe.Subscription,
  deps: TimewrenWebhookDeps,
  syncStartedAt: string,
  notifyCancellation: boolean,
): Promise<{
  result: TimewrenWebhookResult;
  /** Rækken, når den faktureres af App Store/Google Play. */
  storeRow?: { id: string; userId: string };
  cancellation?: {
    user: NonNullable<Awaited<ReturnType<typeof findUser>>>;
    endDate: Date | null;
  };
}> {
  const now = deps.now?.() ?? new Date();
  const org = await db.query.organizations.findFirst({
    where: eq(organizations.id, organizationId),
    columns: { id: true, brand: true },
  });
  if (!org) {
    return { result: { outcome: "rejected", reason: "organization-deleted" } };
  }
  if (org.brand !== TIMEWREN_STRIPE_BRAND) {
    return {
      result: { outcome: "rejected", reason: "organization-brand-mismatch" },
    };
  }

  const columns = {
    id: true,
    userId: true,
    organizationId: true,
    status: true,
    pastDueSince: true,
    trialEndsAt: true,
    isTrial: true,
    stripeSubscriptionId: true,
    storeProvider: true,
    storeStatus: true,
    cancellationReason: true,
    cancellationFeedback: true,
    cancellationReasonAt: true,
  } as const;
  const extras = {
    changedDuringSync:
      sql<boolean>`${subscriptions.updatedAt} >= ${syncStartedAt}::timestamp`.as(
        "changed_during_sync",
      ),
  };
  const linked =
    (await db.query.subscriptions.findFirst({
      where: eq(subscriptions.stripeSubscriptionId, sub.id),
      columns,
      extras,
    })) ??
    (await db.query.subscriptions.findFirst({
      where: eq(subscriptions.organizationId, org.id),
      orderBy: desc(subscriptions.createdAt),
      columns,
      extras,
    }));
  const row =
    linked ??
    (userId
      ? await db.query.subscriptions.findFirst({
          where: eq(subscriptions.userId, userId),
          columns,
          extras,
        })
      : undefined);

  if (row && isStoreManaged(row))
    return {
      result: { outcome: "ignored", reason: "store-managed" },
      storeRow: row,
    };
  if (row?.organizationId && row.organizationId !== org.id) {
    return {
      result: {
        outcome: "rejected",
        reason: linked ? "row-organization-mismatch" : PLAN_IN_OTHER_ORG,
      },
    };
  }

  // Et gammelt abonnement, der slutter, efter at organisationen har fået et
  // nyt, må ikke sætte den nye række på Gratis.
  if (
    row?.stripeSubscriptionId &&
    row.stripeSubscriptionId !== sub.id &&
    LIVE.has(row.status) &&
    !LIVE.has(sub.status)
  ) {
    return {
      result: { outcome: "ignored", reason: "superseded-subscription" },
    };
  }

  // Another handler committed after this read started. Retry from Stripe
  // instead of letting an older response overwrite the newer local state.
  if (row?.changedDuringSync) {
    throw new Error("TimeWren subscription changed during Stripe read");
  }
  const fields = subscriptionFieldsFromStripe(sub, row ?? null, now);
  fields.updatedAt = sql`clock_timestamp() at time zone 'UTC'`;
  let rowId: string;
  if (row) {
    // RevenueCat låser med en anden nøgle: en butik kan have taget rækken,
    // siden den blev læst. UPDATE tjekker derfor igen (#1497).
    const updated = await db
      .update(subscriptions)
      .set({ ...fields, organizationId: org.id })
      .where(and(eq(subscriptions.id, row.id), notStoreManaged()))
      .returning({ id: subscriptions.id });
    if (updated.length === 0)
      return {
        result: { outcome: "ignored", reason: "store-managed" },
        storeRow: row,
      };
    rowId = row.id;
    // En opsagt Stripe-prøve slutter her, ikke i trial-expire: sæt samme
    // "din prøve er slut"-mail i kø (#1290). Cronen sender den.
    if (row.status === "trialing" && row.isTrial && fields.status === "free") {
      await deps.queueTrialExpired(db, { id: row.id, userId: row.userId });
    }
  } else {
    if (!userId) {
      return { result: { outcome: "rejected", reason: "missing-user" } };
    }
    const [inserted] = await db
      .insert(subscriptions)
      .values({
        userId,
        organizationId: org.id,
        billingCycle: "monthly",
        ...FREE_TIER_SUBSCRIPTION_FIELDS,
        trialEndsAt: now,
        promoMonthsFree: 0,
        ...fields,
      })
      .returning({ id: subscriptions.id });
    rowId = inserted.id;
  }

  const user =
    notifyCancellation && fields.cancelAtPeriodEnd === true
      ? await billingRecipient(db, org.id, userId ?? row?.userId)
      : null;
  return {
    result: { outcome: "applied", subscriptionRowId: rowId },
    cancellation: user
      ? { user, endDate: (fields.currentPeriodEnd as Date | null) ?? null }
      : undefined,
  };
}

/**
 * Hvem abonnementsmails går til: checkout-aktøren fra Stripe-metadata, kun
 * så længe vedkommende stadig er ejer eller admin i organisationen; ellers
 * ejeren, hvis mail også er Stripe-kundens (timewren-checkout.ts). En
 * tidligere admin får aldrig beløb og datoer for en organisation, som
 * vedkommende ikke længere er med i.
 */
async function billingRecipient(
  db: Db,
  organizationId: string,
  preferredUserId: string | null | undefined,
) {
  const admins = await db.query.members.findMany({
    where: (m, { and, eq, inArray }) =>
      and(
        eq(m.organizationId, organizationId),
        inArray(m.role, ["owner", "admin"]),
      ),
    columns: { userId: true, role: true },
  });
  const pick =
    admins.find((m) => preferredUserId && m.userId === preferredUserId) ??
    admins.find((m) => m.role === "owner");
  return findUser(db, pick?.userId);
}

async function findUser(db: Db, userId: string | null | undefined) {
  if (!userId) return null;
  return (
    (await db.query.users.findFirst({
      where: (u, { eq }) => eq(u.id, userId),
      columns: { id: true, email: true, name: true },
    })) ?? null
  );
}

async function notifyPaymentFailed(
  deps: TimewrenWebhookDeps,
  { organizationId, userId, subscriptionRowId }: AppliedSubscription,
  amountDue: number,
) {
  const user = await billingRecipient(deps.db, organizationId, userId);
  if (!user) return;
  await deps
    .sendPaymentFailed({
      to: user.email,
      userName: user.name || "",
      amountDue: deps.formatAmount(amountDue),
      billingPortalUrl: subscriptionSettingsUrl(deps.appUrl, organizationId),
      userId: user.id,
    })
    .catch(() =>
      console.error(
        "[Stripe Webhook] TimeWren payment-failed mail failed",
        subscriptionRowId,
      ),
    );
}
